'use strict';
// A small picture of one change, worked out locally from the hunk and its analysis. No network, no model.
// passes, readNumber, outcome, caption, bands and bandOf also run inside the sidebar page (sidebar.js pageScript
// stringifies them), so each must stand alone: no module constants, only each other.

function passes(op, x, bound) {
  return op === '>=' ? x >= bound : op === '>' ? x > bound : op === '<=' ? x <= bound : op === '<' ? x < bound : false;
}

// An explicit decimal only: blank, "-", "499." and "1e3" are still being typed or not numbers, never zero.
function readNumber(text) {
  const t = String(text).trim();
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function outcome(block, x) {
  const before = passes(block.before.op, x, block.before.bound), after = passes(block.after.op, x, block.after.bound);
  return { before, after, changed: before !== after };
}

// Says only what the comparison does. What the guarded body does with it (it may throw, or be negated) is not known here.
function caption(block, x) {
  const o = outcome(block, x);
  if (o.changed) return o.after ? `${x} passes this check now.` : `${x} no longer passes this check.`;
  return `${x} ${o.after ? 'passes' : 'fails'} both checks.`;
}

// The three ranges the two bounds cut the number line into. >= and < include the lower end of a range; > and <= the upper.
function bands(block) {
  const a = block.before.bound, b = block.after.bound, lo = Math.min(a, b), hi = Math.max(a, b), op = block.after.op;
  const labels = op === '>=' || op === '<' ? [`< ${lo}`, `${lo} to < ${hi}`, `≥ ${hi}`] : [`≤ ${lo}`, `> ${lo} to ≤ ${hi}`, `> ${hi}`];
  return [lo - 1, (lo + hi) / 2, hi + 1].map((x, i) => ({ label: labels[i], before: passes(block.before.op, x, a), after: passes(block.after.op, x, b) }));
}

function bandOf(block, x) {
  const a = block.before.bound, b = block.after.bound, lo = Math.min(a, b), hi = Math.max(a, b), op = block.after.op, low = op === '>=' || op === '<';
  return (low ? x < lo : x <= lo) ? 0 : (low ? x < hi : x <= hi) ? 1 : 2;
}

// ---- host side only below ----

const OPS = new Set(['<', '<=', '>', '>=']);
const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const NUM = '-?\\d+(?:\\.\\d+)?';
const PATH = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;
// What may sit around a comparison without changing what it means: `!amount >= 5` or `500 * k` must not pass.
const BEFORE_OK = /(?:^|[(\[{,;?:]|=>|&&|\|\||(?<![=!<>])=|\b(?:if|elif|while|return|and|or|not|when|unless|guard|else))\s*$/;
const AFTER_OK = /^(?:$|[)\]},;?:{]|&&|\|\||\b(?:and|or|then|do)\b|\/\/|#|\/\*|--)/;
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rows = text => text === '' ? [] : text.replace(/\n$/, '').split('\n').map(l => l.replace(/\r$/, ''));
const countLines = text => rows(text).filter(l => l.trim()).length;

// Does this line literally hold `field op bound` (either operand order) as a standalone comparison?
function hasCompare(line, field, op, bound) {
  const f = esc(field), cmp = '(<=|>=|<|>)';
  const hit = (re, flip) => [...line.matchAll(new RegExp(re, 'g'))].some(m => {
    const opm = flip ? FLIP[m[2]] : m[2], lit = flip ? m[1] : m[3];
    return opm === op && Number(lit) === bound && BEFORE_OK.test(line.slice(0, m.index)) && AFTER_OK.test(line.slice(m.index + m[0].length).trimStart());
  });
  return hit(`(?<![\\w$.])(${f})\\s*${cmp}\\s*(${NUM})`, false) || hit(`(?<![\\w$.])(${NUM})\\s*${cmp}\\s*(${f})`, true);
}

function threshold(hunk, analysis) {
  const f = analysis.findings.find(x => x.type === 'threshold');
  if (!f || !OPS.has(f.op) || !PATH.test(f.operand)) return null;
  const a = readNumber(f.before), b = readNumber(f.after);
  if (a === null || b === null || a === b) return null;
  if (!hasCompare(f.beforeLine, f.operand, f.op, a) || !hasCompare(f.afterLine, f.operand, f.op, b)) return null;
  const lo = Math.min(a, b), hi = Math.max(a, b), op = f.op;
  const input = [Math.round((lo + hi) / 2), lo, hi, (lo + hi) / 2].find(x => passes(op, x, a) !== passes(op, x, b));
  const raw = !Number.isInteger(a) || !Number.isInteger(b) ? [b, a] : op === '>=' || op === '<' ? [b - 1, b, a] : [b, b + 1, a];
  // The exact lines: the new one is where the analysis found it, the old one is the matching line nearest to it.
  const old = rows(hunk.oldText).map((l, i) => [l.trim() === f.beforeLine ? i : -1]).flat().filter(i => i >= 0).sort((x, y) => Math.abs(x - f.at) - Math.abs(y - f.at))[0];
  return {
    type: 'threshold', field: f.operand, input, presets: [...new Set(raw)], before: { op, bound: a }, after: { op, bound: b },
    lines: { before: hunk.oldStart + (old === undefined ? 0 : old) + 1, after: hunk.newStart + f.at + 1 },
  };
}

// The block to draw for one change: a numeric threshold when the numbers can be trusted, otherwise a plain comparison.
function describeChange({ kind, hunk, analysis }) {
  const t = threshold(hunk, analysis);
  if (t) return t;
  return {
    type: 'compare',
    lines: { before: kind === 'created' || hunk.oldEnd <= hunk.oldStart ? null : hunk.oldStart + 1, after: kind === 'deleted' || hunk.newEnd <= hunk.newStart ? null : hunk.newStart + 1 },
  };
}

// ---- T5: closed catalog validator, filterQueue recipe, typed frame diff, import/export ----

const LIMITS = {
  maxArtifactBytes: 256 * 1024,
  maxDepth: 12,
  maxId: 64,
  maxLabel: 120,
  maxProse: 600,
  maxQuestion: 2000,
  maxStops: 24,
  maxBlocksPerStop: 4,
  maxFrames: 60,
  maxStructures: 8,
  maxEntries: 64,
  maxQueueItems: 24,
  maxRouteNodes: 32,
  maxRouteEdges: 64,
  maxCases: 24,
};

const BLOCK_TYPES = new Set(['compare', 'threshold', 'route', 'record', 'trace', 'cases']);
const STRUCT_KINDS = new Set(['scalar', 'array', 'queue', 'stack', 'record', 'map', 'tree', 'graph']);
const EDGE_KINDS = new Set(['call', 'return', 'branch', 'sequence', 'uncertain', 'import']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isShortStr = (v, max = LIMITS.maxId) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isBoundStr = (v, max = LIMITS.maxProse) => typeof v === 'string' && v.length <= max;
const isFiniteNum = v => typeof v === 'number' && Number.isFinite(v);

function inspectJsonSafety(val, depth = 0) {
  if (depth > LIMITS.maxDepth) return `JSON nesting exceeds ${LIMITS.maxDepth} levels`;
  if (typeof val === 'number' && !Number.isFinite(val)) return 'Non-finite number rejected';
  if (Array.isArray(val)) {
    for (const item of val) { const e = inspectJsonSafety(item, depth + 1); if (e) return e; }
  } else if (isObj(val)) {
    for (const k of Object.keys(val)) {
      if (UNSAFE_KEYS.has(k)) return `Unsafe object key "${k}" rejected`;
      const e = inspectJsonSafety(val[k], depth + 1);
      if (e) return e;
    }
  }
  return null;
}

function checkAllowedKeys(obj, allowed, ctx) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) return `${ctx}: unexpected key "${k}"`;
  }
  return null;
}

function validateRefs(refs, { detached, allowedRefs }, ctx) {
  if (!Array.isArray(refs)) return `${ctx}.refs must be an array`;
  if (detached && refs.length > 0) return `${ctx}.refs must be empty for a detached example`;
  for (const r of refs) {
    if (!isShortStr(r)) return `${ctx}.refs contains invalid reference id`;
    if (allowedRefs && !allowedRefs.has(r)) return `${ctx}.refs references unauthorized id "${r}"`;
  }
  return null;
}

function validateBindingPair(pair, ledger, allowedRefs, stopSpan, ctx) {
  if (!isObj(pair)) return `${ctx} must be an object`;
  const badKey = checkAllowedKeys(pair, new Set(['ref', 'line']), ctx);
  if (badKey) return badKey;
  if (!isShortStr(pair.ref) || !Number.isInteger(pair.line) || pair.line < 1) return `${ctx} requires ref and 1-based integer line`;
  if (allowedRefs && !allowedRefs.has(pair.ref)) return `${ctx}.ref "${pair.ref}" is not authorized`;
  if (ledger) {
    const entry = typeof ledger.get === 'function' ? ledger.get(pair.ref) : ledger[pair.ref];
    if (!entry) return `${ctx}.ref "${pair.ref}" not found in ledger`;
    if (entry.kind !== 'source') return `${ctx}.ref "${pair.ref}" must be source evidence`;
    if (entry.startLine != null && entry.endLine != null && (pair.line < entry.startLine || pair.line > entry.endLine)) {
      return `${ctx}.line ${pair.line} outside evidence "${pair.ref}" range ${entry.startLine}-${entry.endLine}`;
    }
  }
  if (stopSpan && (pair.line < stopSpan.startLine || pair.line > stopSpan.endLine)) {
    return `${ctx}.line ${pair.line} outside stop range ${stopSpan.startLine}-${stopSpan.endLine}`;
  }
  return null;
}

function validateGraphOrTree(st, ctx) {
  const v = st.value;
  if (!isObj(v) || !Array.isArray(v.nodes) || !Array.isArray(v.edges)) return `${ctx} requires value.{nodes,edges}`;
  if (v.nodes.length > LIMITS.maxEntries || v.edges.length > LIMITS.maxRouteEdges) return `${ctx} exceeds node/edge limits`;
  const nodeIds = new Set();
  for (const n of v.nodes) {
    if (!isObj(n) || !isShortStr(n.id) || !ID_RE.test(n.id) || !isBoundStr(n.label, LIMITS.maxLabel)) return `${ctx} node requires valid id and label`;
    if (nodeIds.has(n.id)) return `${ctx} duplicate node id "${n.id}"`;
    nodeIds.add(n.id);
  }
  const parents = new Map();
  const adj = new Map([...nodeIds].map(id => [id, []]));
  for (const e of v.edges) {
    if (!isObj(e) || !nodeIds.has(e.from) || !nodeIds.has(e.to)) return `${ctx} edge references unknown node`;
    if (st.kind === 'tree' && e.from === e.to) return `${ctx} tree cannot contain self-cycle on "${e.from}"`;
    adj.get(e.from).push(e.to);
    if (st.kind === 'tree') {
      parents.set(e.to, (parents.get(e.to) || 0) + 1);
      if (parents.get(e.to) > 1) return `${ctx} tree node "${e.to}" has multiple parents`;
    }
  }
  if (st.kind === 'tree' && v.nodes.length > 0) {
    if (!isShortStr(v.root) || !nodeIds.has(v.root)) return `${ctx} tree requires valid root node id`;
    if ((parents.get(v.root) || 0) > 0) return `${ctx} tree root "${v.root}" cannot have a parent`;
    // Verify connectivity and acyclicity from root.
    const seen = new Set();
    const stack = [v.root];
    const visiting = new Set();
    const dfs = u => {
      if (visiting.has(u)) return false;
      if (seen.has(u)) return false;
      visiting.add(u);
      seen.add(u);
      for (const nxt of adj.get(u) || []) if (!dfs(nxt)) return false;
      visiting.delete(u);
      return true;
    };
    if (!dfs(v.root) || seen.size !== nodeIds.size) return `${ctx} tree must be connected and acyclic`;
  } else if (st.kind === 'graph' && v.root !== undefined && !nodeIds.has(v.root)) {
    return `${ctx} graph root "${v.root}" not in nodes`;
  }
  return null;
}

function validateStructure(st, ctx) {
  if (!isObj(st)) return `${ctx} must be an object`;
  const badKey = checkAllowedKeys(st, new Set(['id', 'kind', 'label', 'value', 'active', 'itemIds']), ctx);
  if (badKey) return badKey;
  if (!isShortStr(st.id) || !ID_RE.test(st.id)) return `${ctx}.id invalid`;
  if (!STRUCT_KINDS.has(st.kind)) return `${ctx}.kind "${st.kind}" unsupported`;
  if (!isBoundStr(st.label, LIMITS.maxLabel)) return `${ctx}.label invalid`;

  if (st.kind === 'scalar') {
    if (!(st.value === null || ['string', 'number', 'boolean'].includes(typeof st.value))) return `${ctx} scalar must be primitive`;
  } else if (st.kind === 'array' || st.kind === 'queue' || st.kind === 'stack') {
    if (!Array.isArray(st.value) || st.value.length > LIMITS.maxEntries) return `${ctx} list exceeds limit`;
    if (st.itemIds !== undefined) {
      if (!Array.isArray(st.itemIds) || st.itemIds.length !== st.value.length) return `${ctx}.itemIds must match list length`;
      const seen = new Set();
      for (const iid of st.itemIds) {
        if (!isShortStr(iid)) return `${ctx}.itemIds contains invalid id`;
        if (seen.has(iid)) return `${ctx}.itemIds contains duplicate "${iid}"`;
        seen.add(iid);
      }
    }
    if (st.active !== undefined && st.active !== null) {
      const okIdx = Number.isInteger(st.active) && st.active >= 0 && st.active < st.value.length;
      const okId = Array.isArray(st.itemIds) && st.itemIds.includes(st.active);
      if (!okIdx && !okId) return `${ctx}.active references missing element`;
    }
  } else if (st.kind === 'record') {
    if (!isObj(st.value) || Object.keys(st.value).length > LIMITS.maxEntries) return `${ctx} record exceeds limit`;
    if (st.active !== undefined && st.active !== null && !Object.prototype.hasOwnProperty.call(st.value, st.active)) {
      return `${ctx}.active key "${st.active}" not in record`;
    }
  } else if (st.kind === 'map') {
    if (!Array.isArray(st.value) || st.value.length > LIMITS.maxEntries) return `${ctx} map must be array of [key, value] pairs`;
    const keys = new Set();
    for (const pair of st.value) {
      if (!Array.isArray(pair) || pair.length !== 2) return `${ctx} map entry must be [key, value]`;
      const k = String(pair[0]);
      if (keys.has(k)) return `${ctx} duplicate map key "${k}"`;
      keys.add(k);
    }
    if (st.active !== undefined && st.active !== null && !keys.has(String(st.active))) return `${ctx}.active key not in map`;
  } else if (st.kind === 'tree' || st.kind === 'graph') {
    return validateGraphOrTree(st, ctx);
  }
  return null;
}

function validatePrediction(pred, ctx) {
  if (!isObj(pred)) return `${ctx} must be an object`;
  const badKey = checkAllowedKeys(pred, new Set(['question', 'choices', 'correctId', 'explanation']), ctx);
  if (badKey) return badKey;
  if (!isShortStr(pred.question, LIMITS.maxProse)) return `${ctx}.question required`;
  if (!Array.isArray(pred.choices) || pred.choices.length < 2 || pred.choices.length > 4) return `${ctx}.choices must have 2-4 entries`;
  const ids = new Set();
  for (const ch of pred.choices) {
    if (!isObj(ch) || !isShortStr(ch.id) || !isShortStr(ch.label, LIMITS.maxLabel)) return `${ctx}.choices entry invalid`;
    if (ids.has(ch.id)) return `${ctx}.choices duplicate id "${ch.id}"`;
    ids.add(ch.id);
  }
  if (!ids.has(pred.correctId)) return `${ctx}.correctId must match a choice id`;
  if (!isBoundStr(pred.explanation, LIMITS.maxProse)) return `${ctx}.explanation invalid`;
  return null;
}

function validateFilterQueueRecipe(block, opts, ctx) {
  const rec = block.recipe;
  const badKey = checkAllowedKeys(rec, new Set(['name', 'flag', 'value', 'bindings', 'predictItemId']), `${ctx}.recipe`);
  if (badKey) return badKey;
  if (rec.name !== 'filterQueue') return `${ctx}.recipe.name "${rec.name}" unsupported`;
  if (!isShortStr(rec.flag, 64) || !isShortStr(rec.value, 64)) return `${ctx}.recipe requires flag and value keys`;
  if (!isObj(block.inputs) || !Array.isArray(block.inputs.items)) return `${ctx}.inputs.items must be an array`;
  if (block.inputs.items.length > LIMITS.maxQueueItems) return `${ctx}.inputs.items exceeds max ${LIMITS.maxQueueItems}`;
  const seenIds = new Set();
  for (const it of block.inputs.items) {
    if (!isObj(it)) return `${ctx}.inputs.items entry must be an object`;
    const idVal = it[rec.value];
    const flagVal = it[rec.flag];
    if (!isShortStr(idVal)) return `${ctx}.inputs.items entry missing valid "${rec.value}" string`;
    if (seenIds.has(idVal)) return `${ctx}.inputs.items duplicate item id "${idVal}"`;
    seenIds.add(idVal);
    if (typeof flagVal !== 'boolean') return `${ctx}.inputs.items entry "${idVal}" requires boolean "${rec.flag}"`;
  }
  if (rec.predictItemId !== undefined && !seenIds.has(rec.predictItemId)) {
    return `${ctx}.recipe.predictItemId "${rec.predictItemId}" not in inputs.items`;
  }
  if (opts.detached) {
    if (rec.bindings !== undefined) return `${ctx}.recipe.bindings not allowed in detached example`;
  } else if (block.refs.length > 0 || rec.bindings !== undefined) {
    if (!isObj(rec.bindings)) return `${ctx}.recipe.bindings required for source-bound filterQueue`;
    const bKey = checkAllowedKeys(rec.bindings, new Set(['guard', 'append', 'result']), `${ctx}.recipe.bindings`);
    if (bKey) return bKey;
    for (const reqKey of ['guard', 'append']) {
      if (!rec.bindings[reqKey]) return `${ctx}.recipe.bindings.${reqKey} required`;
      const err = validateBindingPair(rec.bindings[reqKey], opts.ledger, opts.allowedRefs, opts.stopSpan, `${ctx}.recipe.bindings.${reqKey}`);
      if (err) return err;
    }
    if (rec.bindings.result !== undefined) {
      const err = validateBindingPair(rec.bindings.result, opts.ledger, opts.allowedRefs, opts.stopSpan, `${ctx}.recipe.bindings.result`);
      if (err) return err;
    }
  }
  return null;
}

function expandFilterQueue(block, { ledger } = {}) {
  const rec = block.recipe;
  const items = block.inputs.items;
  const flagKey = rec.flag, valKey = rec.value;
  const bindings = rec.bindings || null;
  const loc = kind => {
    if (!bindings) return { line: null, ref: null };
    const b = bindings[kind] || (kind === 'result' ? bindings.guard : null);
    return b ? { line: b.line, ref: b.ref } : { line: null, ref: null };
  };
  const frames = [];
  const queue = [];
  const queueItemIds = [];
  const allItemIds = items.map(it => it[valKey]);
  const makeStructures = (activeItem, activeQueueId, extra) => [
    { id: 'input', kind: 'array', label: 'Input', value: items.map(it => ({ [valKey]: it[valKey], [flagKey]: it[flagKey] })), itemIds: [...allItemIds], active: activeItem || null },
    { id: 'queue', kind: 'queue', label: 'Queue', value: [...queue], itemIds: [...queueItemIds], active: activeQueueId || null },
    { id: 'count', kind: 'scalar', label: 'Count', value: queue.length, ...(extra || {}) },
  ];

  for (const it of items) {
    const id = it[valKey];
    const passesFlag = it[flagKey] === true;
    const guardLoc = loc('guard');
    const isPred = rec.predictItemId === id;
    const gFrame = {
      id: `guard:${id}`,
      op: 'guard',
      itemId: id,
      passes: passesFlag,
      line: guardLoc.line,
      ref: guardLoc.ref,
      activeItem: id,
      note: passesFlag
        ? `${id} passes the check. The count is still ${queue.length}.`
        : `${id} was already read. The guard skips it, so ${queue.length ? `only ${queue.join(', ')} remains` : 'the queue stays empty'}.`,
      structures: makeStructures(id, null),
    };
    if (isPred) {
      gFrame.prediction = {
        question: `Will ${id} join the queue?`,
        choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }],
        correctId: passesFlag ? 'yes' : 'no',
        explanation: passesFlag
          ? `${id} passes the check and moves to the append next.`
          : `${id} was already read, so it skips the append.`,
      };
    }
    frames.push(gFrame);

    if (passesFlag) {
      queue.push(id);
      queueItemIds.push(id);
      const appLoc = loc('append');
      frames.push({
        id: `append:${id}`,
        op: 'append',
        itemId: id,
        line: appLoc.line,
        ref: appLoc.ref,
        activeItem: id,
        note: queue.length === 1 ? `Append ${id}. Count 0 → 1.` : `${id} joins the back. Count ${queue.length - 1} → ${queue.length}.`,
        structures: makeStructures(id, id),
      });
    }
  }

  const finalLoc = queue.length > 0 ? loc('append') : (bindings && bindings.result ? loc('result') : loc('guard'));
  const skipped = items.filter(it => !it[flagKey]).map(it => it[valKey]);
  frames.push({
    id: 'inspect:final',
    op: 'inspect',
    itemId: allItemIds.length ? allItemIds[allItemIds.length - 1] : null,
    line: finalLoc.line,
    ref: finalLoc.ref,
    activeItem: null,
    note: queue.length === 0
      ? 'No items reach the next step.'
      : skipped.length
        ? `${queue.length} item${queue.length === 1 ? '' : 's'} reach the next step. ${skipped.join(', ')} skipped.`
        : `All ${queue.length} item${queue.length === 1 ? '' : 's'} reach the next step in order.`,
    structures: makeStructures(null, null),
  });

  return {
    id: block.id,
    type: 'trace',
    label: block.label,
    refs: [...block.refs],
    origin: bindings ? 'bound-recipe' : 'calculated',
    inputs: { items: items.map(it => ({ ...it })) },
    recipe: { name: rec.name, flag: flagKey, value: valKey, ...(bindings ? { bindings } : {}), ...(rec.predictItemId ? { predictItemId: rec.predictItemId } : {}) },
    frames,
    output: { queue: [...queue], count: queue.length },
  };
}

function validateBlock(block, opts = {}) {
  if (!isObj(block)) return { ok: false, error: 'Block must be an object' };
  const safeErr = inspectJsonSafety(block);
  if (safeErr) return { ok: false, error: safeErr };
  if (!isShortStr(block.id) || !ID_RE.test(block.id)) return { ok: false, error: 'Block id must be 1-64 safe chars' };
  if (!BLOCK_TYPES.has(block.type)) return { ok: false, error: `Unsupported block type "${block.type}"` };
  if (!isShortStr(block.label, LIMITS.maxLabel)) return { ok: false, error: 'Block label must be 1-120 chars' };
  const refErr = validateRefs(block.refs, opts, block.id);
  if (refErr) return { ok: false, error: refErr };

  switch (block.type) {
    case 'compare': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'beforeRef', 'afterRef', 'focusField']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (!block.beforeRef && !block.afterRef && !opts.detached) return { ok: false, error: `${block.id}: compare needs beforeRef or afterRef` };
      return { ok: true, block };
    }
    case 'threshold': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'field', 'input', 'before', 'after']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (!isShortStr(block.field, 64) || !PATH.test(block.field)) return { ok: false, error: `${block.id}.field invalid` };
      if (!isFiniteNum(block.input)) return { ok: false, error: `${block.id}.input must be a finite number` };
      for (const side of ['before', 'after']) {
        const s = block[side];
        if (!isObj(s) || !OPS.has(s.op) || !isFiniteNum(s.bound)) return { ok: false, error: `${block.id}.${side} requires valid op and finite bound` };
      }
      if (!opts.detached && block.refs.length === 0) return { ok: false, error: `${block.id} requires source refs` };
      return { ok: true, block };
    }
    case 'record': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'fields']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (!Array.isArray(block.fields) || block.fields.length > LIMITS.maxEntries) return { ok: false, error: `${block.id}.fields invalid` };
      const keys = new Set();
      for (const f of block.fields) {
        if (!isObj(f) || !isShortStr(f.key, 64)) return { ok: false, error: `${block.id}.fields entry requires key` };
        if (keys.has(f.key)) return { ok: false, error: `${block.id}: duplicate field "${f.key}"` };
        keys.add(f.key);
        if (f.status === 'added' && 'before' in f) return { ok: false, error: `${block.id}.${f.key}: added field must omit before` };
        if (f.status === 'removed' && 'after' in f) return { ok: false, error: `${block.id}.${f.key}: removed field must omit after` };
        if (f.ref !== undefined && opts.allowedRefs && !opts.allowedRefs.has(f.ref)) return { ok: false, error: `${block.id}.${f.key}: unauthorized ref` };
      }
      return { ok: true, block };
    }
    case 'route': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'nodes', 'edges']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (!Array.isArray(block.nodes) || block.nodes.length > LIMITS.maxRouteNodes) return { ok: false, error: `${block.id}.nodes exceeds limit` };
      if (!Array.isArray(block.edges) || block.edges.length > LIMITS.maxRouteEdges) return { ok: false, error: `${block.id}.edges exceeds limit` };
      const ids = new Set();
      for (const n of block.nodes) {
        if (!isObj(n) || !isShortStr(n.id) || !isShortStr(n.label, LIMITS.maxLabel)) return { ok: false, error: `${block.id}.nodes entry invalid` };
        if (ids.has(n.id)) return { ok: false, error: `${block.id}: duplicate node "${n.id}"` };
        ids.add(n.id);
        if (n.ref !== undefined && opts.allowedRefs && !opts.allowedRefs.has(n.ref)) return { ok: false, error: `${block.id}: unauthorized node ref` };
      }
      for (const e of block.edges) {
        if (!isObj(e) || !ids.has(e.from) || !ids.has(e.to)) return { ok: false, error: `${block.id}.edges endpoint unknown` };
        if (!EDGE_KINDS.has(e.kind)) return { ok: false, error: `${block.id}.edges kind "${e.kind}" invalid` };
        const eRef = validateRefs(e.refs || [], opts, `${block.id}.edge`);
        if (eRef) return { ok: false, error: eRef };
      }
      return { ok: true, block };
    }
    case 'cases': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'columns', 'rows']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (!Array.isArray(block.columns) || !block.columns.length || block.columns.length > 8) return { ok: false, error: `${block.id}.columns invalid` };
      if (!Array.isArray(block.rows) || block.rows.length > LIMITS.maxCases) return { ok: false, error: `${block.id}.rows exceeds limit` };
      for (const r of block.rows) {
        if (!isObj(r) || !('input' in r) || !('before' in r) || !('after' in r)) return { ok: false, error: `${block.id}.rows entry requires input, before, after` };
        if (r.explanation !== undefined && !isBoundStr(r.explanation, LIMITS.maxProse)) return { ok: false, error: `${block.id}.rows explanation too long` };
        const rErr = validateRefs(r.refs || [], opts, `${block.id}.row`);
        if (rErr) return { ok: false, error: rErr };
      }
      return { ok: true, block };
    }
    case 'trace': {
      const kErr = checkAllowedKeys(block, new Set(['id', 'type', 'label', 'refs', 'inputs', 'frames', 'output', 'recipe']), block.id);
      if (kErr) return { ok: false, error: kErr };
      if (block.recipe !== undefined) {
        if (!isObj(block.recipe)) return { ok: false, error: `${block.id}.recipe must be an object` };
        const rErr = validateFilterQueueRecipe(block, opts, block.id);
        if (rErr) return { ok: false, error: rErr };
        const expanded = expandFilterQueue(block, opts);
        if (block.frames !== undefined) {
          // If both recipe and frames were supplied, reject any disagreement.
          if (!Array.isArray(block.frames) || block.frames.length !== expanded.frames.length) {
            return { ok: false, error: `${block.id}: supplied frames disagree with recipe output` };
          }
          for (let i = 0; i < expanded.frames.length; i++) {
            if (block.frames[i].id !== expanded.frames[i].id) return { ok: false, error: `${block.id}: frame ${i + 1} disagrees with recipe` };
          }
        }
        if (block.output !== undefined && JSON.stringify(block.output) !== JSON.stringify(expanded.output)) {
          return { ok: false, error: `${block.id}: supplied output disagrees with recipe` };
        }
        return { ok: true, block: expanded };
      }
      if (!isObj(block.inputs)) return { ok: false, error: `${block.id}.inputs must be an object` };
      if (!Array.isArray(block.frames) || block.frames.length === 0 || block.frames.length > LIMITS.maxFrames) {
        return { ok: false, error: `${block.id}.frames must have 1-${LIMITS.maxFrames} entries` };
      }
      const fids = new Set();
      for (let i = 0; i < block.frames.length; i++) {
        const fr = block.frames[i];
        if (!isObj(fr) || !isShortStr(fr.id) || !ID_RE.test(fr.id)) return { ok: false, error: `Frame ${i + 1} requires valid id` };
        if (fids.has(fr.id)) return { ok: false, error: `Duplicate frame id "${fr.id}"` };
        fids.add(fr.id);
        if (fr.line !== undefined && fr.line !== null && (!Number.isInteger(fr.line) || fr.line < 1)) return { ok: false, error: `Frame ${i + 1} line invalid` };
        if (fr.ref !== undefined && fr.ref !== null && opts.allowedRefs && !opts.allowedRefs.has(fr.ref)) return { ok: false, error: `Frame ${i + 1} unauthorized ref` };
        if (!Array.isArray(fr.structures) || fr.structures.length > LIMITS.maxStructures) return { ok: false, error: `Frame ${i + 1} structures exceed limit` };
        const sids = new Set();
        for (const st of fr.structures) {
          const sErr = validateStructure(st, `Frame ${i + 1}`);
          if (sErr) return { ok: false, error: sErr };
          if (sids.has(st.id)) return { ok: false, error: `Frame ${i + 1} duplicate structure id "${st.id}"` };
          sids.add(st.id);
        }
        if (fr.prediction !== undefined) {
          const pErr = validatePrediction(fr.prediction, `Frame ${i + 1}.prediction`);
          if (pErr) return { ok: false, error: pErr };
        }
      }
      return { ok: true, block: { ...block, origin: block.origin || 'replay' } };
    }
    default:
      return { ok: false, error: 'Unsupported block type' };
  }
}

// Check raw UTF-8 byte size BEFORE JSON.parse, then validate a detached version-1 example JSON.
function validateExampleImport(rawText) {
  if (typeof rawText !== 'string') return { ok: false, error: 'Example input must be text' };
  if (Buffer.byteLength(rawText, 'utf8') > LIMITS.maxArtifactBytes) {
    return { ok: false, error: `Import exceeds ${LIMITS.maxArtifactBytes} byte limit` };
  }
  let parsed;
  try { parsed = JSON.parse(rawText); } catch (e) { return { ok: false, error: `Invalid JSON: ${e.message}` }; }
  const safeErr = inspectJsonSafety(parsed);
  if (safeErr) return { ok: false, error: safeErr };
  if (!isObj(parsed)) return { ok: false, error: 'Import must be a JSON object' };
  const kErr = checkAllowedKeys(parsed, new Set(['version', 'kind', 'block']), 'import');
  if (kErr) return { ok: false, error: kErr };
  if (parsed.version !== 1) return { ok: false, error: `Unsupported version "${parsed.version}"` };
  if (parsed.kind !== 'example') return { ok: false, error: `Expected kind "example", got "${parsed.kind}"` };
  if (!isObj(parsed.block)) return { ok: false, error: 'Missing block' };
  if (!new Set(['trace', 'threshold', 'record', 'cases']).has(parsed.block.type)) {
    return { ok: false, error: `Detached import does not support block type "${parsed.block.type}"` };
  }
  const res = validateBlock(parsed.block, { detached: true });
  if (!res.ok) return res;
  return {
    ok: true,
    preview: {
      type: res.block.type,
      label: res.block.label,
      origin: res.block.origin || 'imported',
      frameCount: res.block.frames ? res.block.frames.length : 0,
      hasBindings: false,
    },
    block: res.block,
  };
}

// Compute cell-level diffs between consecutive full frames, tracking stable itemIds separately from position.
function computeFrameDiff(prevFrame, curFrame) {
  const out = {};
  if (!curFrame) return out;
  const prevById = new Map(((prevFrame && prevFrame.structures) || []).map(s => [s.id, s]));
  for (const st of curFrame.structures || []) {
    const prev = prevById.get(st.id);
    if (!prev) { out[st.id] = { kind: st.kind, added: [], removed: [], moved: [], changed: true, origin: 'input' }; continue; }
    if (st.kind === 'scalar') {
      out[st.id] = { kind: 'scalar', changed: !Object.is(prev.value, st.value), from: prev.value, to: st.value };
    } else if (st.kind === 'array' || st.kind === 'queue' || st.kind === 'stack') {
      const hasIds = Array.isArray(st.itemIds) && Array.isArray(prev.itemIds);
      if (hasIds) {
        const prevPos = new Map(prev.itemIds.map((id, i) => [id, i]));
        const curPos = new Map(st.itemIds.map((id, i) => [id, i]));
        const added = st.itemIds.filter(id => !prevPos.has(id));
        const removed = prev.itemIds.filter(id => !curPos.has(id));
        const moved = st.itemIds.filter(id => prevPos.has(id) && prevPos.get(id) !== curPos.get(id)).map(id => ({ id, from: prevPos.get(id), to: curPos.get(id) }));
        const changed = added.length > 0 || removed.length > 0 || moved.length > 0 || JSON.stringify(prev.value) !== JSON.stringify(st.value);
        out[st.id] = { kind: st.kind, hasIds: true, added, removed, moved, changed, origin: 'tracked' };
      } else {
        const changed = JSON.stringify(prev.value) !== JSON.stringify(st.value);
        // Without stable IDs, removing duplicates like [5,5] -> [5] has unknown item origin.
        out[st.id] = { kind: st.kind, hasIds: false, changed, origin: changed ? 'Origin unknown' : 'unchanged' };
      }
    } else if (st.kind === 'record') {
      const keys = new Set([...Object.keys(prev.value), ...Object.keys(st.value)]);
      const changedKeys = [];
      for (const k of keys) {
        const pHas = Object.prototype.hasOwnProperty.call(prev.value, k);
        const cHas = Object.prototype.hasOwnProperty.call(st.value, k);
        if (pHas !== cHas || !Object.is(prev.value[k], st.value[k])) changedKeys.push(k);
      }
      out[st.id] = { kind: 'record', changed: changedKeys.length > 0, changedKeys };
    } else {
      out[st.id] = { kind: st.kind, changed: JSON.stringify(prev.value) !== JSON.stringify(st.value) };
    }
  }
  return out;
}

// Pair two filterQueue/event traces by item ID and operation (never by frame index alone!).
function alignTracesByEvent(origTrace, changedTrace) {
  const rows = [];
  const origById = new Map(origTrace.frames.map(f => [f.id, f]));
  const changedById = new Map(changedTrace.frames.map(f => [f.id, f]));
  const seen = new Set();
  const order = [];
  for (const f of changedTrace.frames) {
    if (!seen.has(f.id)) { seen.add(f.id); order.push(f.id); }
  }
  for (const f of origTrace.frames) {
    if (seen.has(f.id)) continue;
    // Place original-only events right before the next shared event or final inspect.
    const pos = order.indexOf('inspect:final');
    if (pos >= 0) order.splice(pos, 0, f.id); else order.push(f.id);
    seen.add(f.id);
  }
  let firstDivergenceIndex = -1;
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const orig = origById.get(id) || null;
    const changed = changedById.get(id) || null;
    const diverges = !orig || !changed || orig.passes !== changed.passes || JSON.stringify(orig.structures) !== JSON.stringify(changed.structures);
    if (diverges && firstDivergenceIndex < 0) firstDivergenceIndex = i;
    rows.push({ id, orig, changed, diverges });
  }
  return { rows, firstDivergenceIndex: firstDivergenceIndex < 0 ? 0 : firstDivergenceIndex };
}

// Strip bindings, refs, paths and author notes when copying a standalone example JSON.
function copyExampleJson(block) {
  if (!block || !isObj(block)) return null;
  const clean = { id: `ex-${block.type}`, type: block.type, label: block.label, refs: [] };
  if (block.type === 'trace' && block.recipe && block.recipe.name === 'filterQueue') {
    clean.inputs = JSON.parse(JSON.stringify(block.inputs));
    clean.recipe = { name: 'filterQueue', flag: block.recipe.flag, value: block.recipe.value };
  } else if (block.type === 'threshold') {
    clean.field = block.field; clean.input = block.input;
    clean.before = { op: block.before.op, bound: block.before.bound };
    clean.after = { op: block.after.op, bound: block.after.bound };
  } else if (block.type === 'trace') {
    clean.inputs = JSON.parse(JSON.stringify(block.inputs));
    clean.frames = block.frames.map(f => ({ id: f.id, note: f.note, structures: JSON.parse(JSON.stringify(f.structures)) }));
    if (block.output !== undefined) clean.output = JSON.parse(JSON.stringify(block.output));
  } else if (block.type === 'record') {
    clean.fields = block.fields.map(({ ref, ...rest }) => ({ ...rest }));
  } else if (block.type === 'cases') {
    clean.columns = [...block.columns];
    clean.rows = block.rows.map(({ refs, ...rest }) => ({ ...rest }));
  }
  return JSON.stringify({ version: 1, kind: 'example', block: clean }, null, 2);
}

module.exports = {
  passes, readNumber, outcome, caption, bands, bandOf, describeChange, countLines,
  LIMITS, BLOCK_TYPES, STRUCT_KINDS,
  inspectJsonSafety, validateBlock, validateExampleImport,
  expandFilterQueue, computeFrameDiff, alignTracesByEvent, copyExampleJson,
};
