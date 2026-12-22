'use strict';
// Draws the threshold picture inside the sidebar page. sidebar.js pageScript stringifies this function next to the
// helpers from blocks.js, so it uses only its arguments and those helpers (passes, readNumber, outcome, caption, bands, bandOf).
// h = { el, btn, busy }: the page's element and button makers, and whether the page is in the middle of a redraw.
// st = { draft, value, committed, touched } is the reader's experiment; it lives in the page, keyed by change.
// Typing, presets and Reset repaint the nodes in place: nothing here redraws the page or sends a message.
function renderThreshold(h, block, st, key) {
  const el = h.el, field = block.field, shape = ok => ok ? '✓' : '✕';
  const sym = o => `${o.op === '>=' ? '≥' : o.op === '<=' ? '≤' : o.op} ${o.bound}`;
  const top = el('div', 'vis');

  const cap = el('div', 'vcap');
  cap.setAttribute('role', 'status'); cap.setAttribute('tabindex', '-1'); cap.dataset.key = 'local|caption'; cap.dataset.exp = key;

  const tag = el('span', 'tag');
  // The name gets its own full-width line: in the grid a long one would squeeze the two sides to nothing.
  const label = el('div'); label.append(el('span', 'mono', field), ' ', tag);
  const valB = el('div', 'mono'), valA = el('div', 'mono'), resB = el('div'), resA = el('div');
  const grid = el('div', 'vgrid');
  grid.append(
    el('div'), el('div', 'dim small', 'Before'), el('div', 'dim small', 'After'),
    el('div', 'dim', 'Check'), el('div', 'mono', sym(block.before)), el('div', 'mono', sym(block.after)),
    el('div', 'dim', 'Value'), valB, valA,
    el('div', 'dim', 'Result'), resB, resA,
  );

  const list = bands(block), cells = [], marks = [], rows = [];
  const strip = el('div', 'vstrip'), under = el('div', 'vstrip');
  strip.setAttribute('role', 'group'); strip.setAttribute('aria-label', `Where ${field} falls: before and after the change`);
  list.forEach(b => {
    const same = b.before === b.after, cell = el('div', same ? 'vband' : 'vband chg');
    cell.append(el('div', 'mono', b.label), el('div', 'small', same ? `${shape(b.after)} both` : `${shape(b.before)} → ${shape(b.after)}`));
    const mark = el('div', 'vmark mono');
    strip.append(cell); under.append(mark); cells.push(cell); marks.push(mark);
  });

  const note = el('div', 'small dim vnote'); note.id = 'ar-amount-note';
  const presets = block.presets.map(p => h.btn(`Try ${p}`, 'line small', `local|preset|${p}`, `Try ${field} = ${p}`, () => set(p), false));
  const bar = el('div', 'vpre'); bar.append(...presets);

  const lbl = el('label', 'small', 'Try your own value'); lbl.setAttribute('for', 'ar-amount');
  const inp = el('input', 'amt'); inp.id = 'ar-amount'; inp.type = 'text'; inp.value = st.draft; inp.dataset.key = 'local|amount'; inp.dataset.exp = key;
  inp.setAttribute('inputmode', 'decimal'); inp.setAttribute('autocomplete', 'off'); inp.setAttribute('aria-describedby', 'ar-amount-note');
  const reset = h.btn('Reset', 'line small', 'local|reset', `Back to the example ${block.input}`, () => { st.value = st.committed = block.input; st.draft = String(block.input); st.touched = false; paint(); });
  const entry = el('div', 'vin'); entry.append(lbl, inp, reset);

  const table = el('table', 'vtab'), head = el('tr');
  for (const t of ['Range', 'Before', 'After', 'Value']) head.append(el('th', '', t));
  table.append(head);
  list.forEach(b => {
    const tr = el('tr'), at = el('td');
    tr.append(el('td', 'mono', `${field} ${b.label}`), el('td', '', `${shape(b.before)} ${b.before ? 'passes' : 'fails'}`), el('td', '', `${shape(b.after)} ${b.after ? 'passes' : 'fails'}`), at);
    table.append(tr); rows.push(at);
  });

  function paint() {
    const x = st.value, o = outcome(block, x), at = bandOf(block, x);
    cap.textContent = caption(block, x);
    tag.textContent = st.touched ? 'Your value' : 'Example';
    valB.textContent = valA.textContent = String(x);
    resB.textContent = `${shape(o.before)} ${o.before ? 'passes' : 'fails'}`; resA.textContent = `${shape(o.after)} ${o.after ? 'passes' : 'fails'}`;
    marks.forEach((m, i) => { m.textContent = i === at ? `▲ ${x}` : ''; cells[i].setAttribute('aria-current', String(i === at)); });
    rows.forEach((r, i) => { r.textContent = i === at ? `Current value ${x}` : ''; });
    presets.forEach((b, i) => b.setAttribute('aria-pressed', String(block.presets[i] === x)));
    note.textContent = readNumber(st.draft) === null ? `Editing, still showing ${x}` : '';
    if (inp.value !== st.draft) inp.value = st.draft;
  }
  // Enter or leaving the field keeps what is shown; an unfinished entry falls back to it.
  function commit() {
    const n = readNumber(st.draft);
    if (n === null) st.draft = String(st.value); else st.value = n;
    st.committed = st.value; paint();
  }
  function set(n) { st.value = st.committed = n; st.draft = String(n); st.touched = true; paint(); }

  inp.oninput = () => {
    st.draft = inp.value;
    const n = readNumber(st.draft);
    if (n !== null) { st.value = n; st.touched = true; }
    paint();
  };
  // A redraw that removes the focused field may fire blur: that is not the reader leaving it.
  inp.onblur = () => { if (!h.busy()) commit(); };
  inp.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); st.value = st.committed; st.draft = String(st.committed); paint(); }
  };

  top.append(cap, label, grid, strip, under, bar, entry, note);
  paint();
  return { top, table, caption: cap, input: inp };
}

// Render a typed trace projection (scalar, array, queue, stack, record, map, tree, graph) + equivalent table view.
// Uses only h.el/h.btn and text nodes (zero innerHTML, safe against HTML-like strings).
function renderTrace(h, proj, onAction) {
  const el = h.el;
  const wrap = el('div', 'vis');
  const head = el('div', 'row');
  head.append(el('span', 'grow small dim', proj.label || 'Trace'), el('span', 'tag', proj.isTrial ? 'TRIAL' : (proj.origin === 'calculated' ? 'CALCULATED' : 'REPLAY')));
  wrap.append(head);

  const pos = el('div', 'small mono dim', proj.positionLabel + (proj.line != null ? ` · line ${proj.line}` : ''));
  const cap = el('div', 'vcap');
  cap.setAttribute('role', 'status'); cap.setAttribute('aria-live', 'polite'); cap.setAttribute('tabindex', '-1');
  cap.textContent = proj.caption || '';
  wrap.append(pos, cap);

  if (proj.hidden && proj.question) {
    const qbar = el('div', 'bar');
    for (const ch of proj.question.choices) {
      qbar.append(h.btn(ch.label, 'line small', `wt|choice|${ch.id}`, ch.label, () => onAction('reveal', { choiceId: ch.id })));
    }
    qbar.append(h.btn('Show answer', 'main small', 'wt|reveal', 'Show answer without choosing', () => onAction('reveal', {})));
    wrap.append(qbar);
  }

  const fmtVal = v => {
    if (v === null) return 'null';
    if (v === undefined) return '(absent)';
    if (typeof v === 'string') return v === '' ? '""' : v;
    if (typeof v === 'boolean' || typeof v === 'number') return String(v);
    try { return JSON.stringify(v); } catch { return String(v); }
  };

  if (proj.paired && proj.paired.diverges) {
    const dv = el('div', 'ex-status stale');
    const orig = proj.paired.originalFrame;
    dv.append(el('div', 'small', orig.skipped ? 'Original: Skipped' : `Original: ${orig.note || ''}`));
    if (proj.paired.originalOutput !== undefined) {
      dv.append(el('div', 'small mono', `Original output: ${fmtVal(proj.paired.originalOutput)}`));
    }
    wrap.append(dv);
  }

  const body = el('div', 'vtrace');
  const table = el('table', 'vtab');
  const th = el('tr');
  for (const t of ['Structure', 'Kind', 'Value', 'Change']) th.append(el('th', '', t));
  table.append(th);

  for (const st of proj.structures || []) {
    const d = (proj.diff && proj.diff[st.id]) || {};
    const row = el('div', 'vstruct');
    const title = el('div', 'small dim', `${st.label} (${st.kind})`);
    row.append(title);
    let valSummary = '';

    if (st.kind === 'scalar') {
      valSummary = fmtVal(st.value);
      const txt = d.changed ? `${fmtVal(d.from)} → ${valSummary}` : valSummary;
      row.append(el('div', d.changed ? 'mono vband chg' : 'mono', txt));
    } else if (st.kind === 'array' || st.kind === 'queue' || st.kind === 'stack') {
      const box = el('div', 'bar');
      if (st.kind === 'queue') box.append(el('span', 'small dim', 'front →'));
      if (st.value.length === 0) box.append(el('span', 'small dim', 'empty'));
      const list = st.kind === 'stack' ? [...st.value].reverse() : st.value;
      list.forEach((item, i) => {
        const origIdx = st.kind === 'stack' ? st.value.length - 1 - i : i;
        const iid = st.itemIds ? st.itemIds[origIdx] : null;
        const isAct = st.active === origIdx || (iid && st.active === iid);
        const isPin = iid && proj.pinnedItemId === iid;
        const txt = typeof item === 'object' && item !== null ? fmtVal(item) : fmtVal(item);
        const chip = el('span', `tag${isAct || isPin ? ' chg' : ''}`, st.kind === 'array' ? `[${origIdx}] ${txt}` : txt);
        box.append(chip);
      });
      if (st.kind === 'queue') box.append(el('span', 'small dim', '← back'));
      if (d.origin === 'Origin unknown') box.append(el('span', 'small dim', 'Origin unknown'));
      row.append(box);
      valSummary = st.value.map(fmtVal).join(', ') || 'empty';
    } else if (st.kind === 'record') {
      const keys = Object.keys(st.value);
      const list = el('div', 'small mono');
      for (const k of keys) {
        const changed = d.changedKeys && d.changedKeys.includes(k);
        list.append(el('div', changed ? 'vband chg' : '', `${k}: ${fmtVal(st.value[k])}${st.active === k ? ' ◀' : ''}`));
      }
      row.append(list);
      valSummary = keys.map(k => `${k}=${fmtVal(st.value[k])}`).join(', ');
    } else if (st.kind === 'map') {
      const list = el('div', 'small mono');
      for (const [k, v] of st.value) list.append(el('div', '', `${fmtVal(k)} ⇒ ${fmtVal(v)}`));
      row.append(list);
      valSummary = st.value.map(([k, v]) => `${fmtVal(k)}:${fmtVal(v)}`).join(', ');
    } else if (st.kind === 'tree' || st.kind === 'graph') {
      const list = el('div', 'small mono');
      const nodeMap = {};
      for (const n of st.value.nodes) nodeMap[n.id] = n.label;
      for (const e of st.value.edges) list.append(el('div', '', `${nodeMap[e.from] || e.from} → ${nodeMap[e.to] || e.to}`));
      if (!st.value.edges.length) for (const n of st.value.nodes) list.append(el('div', '', n.label));
      row.append(list);
      valSummary = `${st.value.nodes.length} nodes, ${st.value.edges.length} edges`;
    }
    body.append(row);

    const tr = el('tr');
    const chgLabel = d.origin === 'Origin unknown' ? 'Origin unknown' : (d.changed ? 'changed' : 'same');
    tr.append(el('td', '', st.label), el('td', 'dim', st.kind), el('td', 'mono', valSummary), el('td', 'dim', chgLabel));
    table.append(tr);
  }

  wrap.append(proj.viewMode === 'table' ? table : body);

  if (proj.output !== undefined) {
    wrap.append(el('div', 'ex-status mono small', `Output: ${fmtVal(proj.output)}`));
  }

  const ctrl = el('div', 'bar');
  const prevB = h.btn('‹ Frame', 'line small', 'wt|prevFrame', 'Previous frame', () => onAction('prev', {}));
  prevB.disabled = !proj.canPrev;
  const playB = h.btn(proj.playing ? 'Pause' : 'Play', 'line small', 'wt|playToggle', proj.playing ? 'Pause playback' : 'Play frames', () => onAction(proj.playing ? 'pause' : 'play', {}));
  const nextB = h.btn(proj.hidden ? 'Reveal' : 'Frame ›', 'line small', 'wt|nextFrame', proj.hidden ? 'Reveal answer' : 'Next frame', () => onAction('next', {}));
  nextB.disabled = !proj.canNext;
  const tabB = h.btn(proj.viewMode === 'table' ? 'Visual view' : 'Table view', 'line small', 'wt|viewMode', 'Toggle table view', () => onAction('viewMode', { mode: proj.viewMode === 'table' ? 'visual' : 'table' }));
  ctrl.append(prevB, playB, nextB, tabB);
  if (proj.canReset) ctrl.append(h.btn('Reset', 'line small', 'wt|reset', 'Reset to original example', () => onAction('reset', {})));
  wrap.append(ctrl);

  return { top: wrap, table, caption: cap };
}

function renderRoute(h, block, onSelect) {
  const el = h.el, wrap = el('div', 'vis');
  wrap.append(el('div', 'small dim', block.label));
  const byId = {};
  for (const n of block.nodes || []) byId[n.id] = n;
  for (const n of block.nodes || []) {
    wrap.append(h.btn(n.label, 'line small', `wt|node|${n.id}`, `Inspect ${n.label}`, () => onSelect && onSelect(n)));
  }
  for (const e of block.edges || []) {
    const a = byId[e.from] ? byId[e.from].label : e.from;
    const b = byId[e.to] ? byId[e.to].label : e.to;
    wrap.append(el('div', 'small mono dim', `${a} ${e.kind === 'uncertain' || e.kind === 'import' ? '╌►' : '─►'} ${b} (${e.label || e.kind})`));
  }
  return { top: wrap };
}

function renderRecord(h, block) {
  const el = h.el, wrap = el('div', 'vis'), table = el('table', 'vtab');
  wrap.append(el('div', 'small dim', block.label));
  const head = el('tr');
  for (const t of ['Field', 'Before', 'After']) head.append(el('th', '', t));
  table.append(head);
  const fmt = (obj, k) => (k in obj ? (obj[k] === null ? 'null' : JSON.stringify(obj[k])) : '— (absent)');
  for (const f of block.fields || []) {
    const tr = el('tr');
    tr.append(el('td', 'mono', f.key), el('td', 'mono', fmt(f, 'before')), el('td', 'mono', fmt(f, 'after')));
    table.append(tr);
  }
  wrap.append(table);
  return { top: wrap, table };
}

function renderCases(h, block, onSelect) {
  const el = h.el, wrap = el('div', 'vis'), table = el('table', 'vtab');
  wrap.append(el('div', 'small dim', `${block.label} · Illustrative`));
  const head = el('tr');
  for (const c of block.columns || []) head.append(el('th', '', c));
  table.append(head);
  (block.rows || []).forEach((r, i) => {
    const tr = el('tr');
    tr.append(el('td', 'mono', JSON.stringify(r.input)), el('td', '', String(r.before)), el('td', '', String(r.after)), el('td', 'small', r.explanation || ''));
    if (onSelect) tr.onclick = () => onSelect(r, i);
    table.append(tr);
  });
  wrap.append(table);
  return { top: wrap, table };
}

module.exports = { renderThreshold, renderTrace, renderRoute, renderRecord, renderCases };
