'use strict';
// Deterministic, local-only explanations of pending changes: before/after behavior,
// related changes, risk prompts, guided order, overview counts and a markdown summary.
// Pure functions over hunks and text. No network, no processes, no file access, no
// dynamic code execution, no caches. Unrecognized patterns return structure only.

const crypto = require('crypto');
const { scanSymbols } = require('./symbols');
const { categorize, formatFeedbackPrompt, SEVERITY_ORDER } = require('./summary');

const CMP = new Set(['<', '<=', '>', '>=', '==', '===', '!=', '!==']);
const FLIP = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const STOP = new Set(['&&', '||', '??', ',', '?', ':', '=', '=>', ';', '{', '}', '!', 'if', 'while', 'return', 'and', 'or', 'not', 'elif', 'unless', '&', '|', ...CMP]);
const NUM = /^-?\d+(?:\.\d+)?$/;
const LIT = /^(?:true|false|True|False|null|None|nil|undefined|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`$]*`)$/;
const TOK = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`|\d+(?:\.\d+)?|[A-Za-z_$][\w$]*|===|!==|==|!=|<=|>=|=>|&&|\|\||\?\?|[^\s\w]/g;
const STR = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const COMMENT = /^\s*(?:\/\/|#|\*|\/\*|--)/;
const EXIT = /\b(return|throw|raise|continue|break)\b/;
const EXIT_PHRASE = { return: 'return early', throw: 'raise an error', raise: 'raise an error', continue: 'skip to the next iteration', break: 'leave the loop' };
const EXIT_NOW = { return: 'returns early', throw: 'raises an error', raise: 'raises an error', continue: 'skips to the next iteration', break: 'leaves the loop' };
const ERR = /^\s*(?:\}\s*)?(?:try|catch|finally|except|rescue|ensure)\b|\.(?:catch|finally)\s*\(|^\s*(?:throw|raise)\b/;
const ASSERT = /\bassert\w*\s*[.(]|^\s*assert\s|\bexpect\s*\(|\.should\b|\.(?:toBe|toEqual|toStrictEqual|toMatch|toThrow|toContain|toHaveLength|toHaveBeenCalled|toBeTruthy|toBeFalsy)\w*\s*\(|\bself\.assert\w+\(/;
const TEST_DECL = /^\s*(?:(?:test|it|describe|context|specify)(?:\.(?:only|skip|each|todo|concurrent))*\s*[(`]|(?:async\s+)?def\s+test_|func\s+Test|@Test\b|#\[test\])/;
const VALID = /\b(?:validat|assert|required|sanitiz|verif|isvalid)\w*/i;
const DECL_KINDS = new Set(['fn', 'method', 'class', 'type', 'sql']);
const NOT_METHOD = new Set(['it', 'test', 'describe', 'context', 'specify', 'beforeEach', 'afterEach', 'before', 'after', 'setTimeout', 'setInterval', 'catch']);
const CONFIG_LIKE = /\.(?:json|jsonc|ya?ml|toml|ini|cfg|conf|properties)$|(?:^|\/)\.env(?:\.[\w.]+)?$/i;
const DEP_BASE = /^(?:package\.json|requirements[^/]*\.txt|pyproject\.toml|Cargo\.toml|go\.mod|Gemfile)$/i;
const VERSIONISH = /^(?:[\^~<>=*]|\d|latest$|workspace:|file:|git|github:|npm:|link:)/;
const KEYWORDS = new Set(('if else for while do switch case break continue return function class const let var new this super import export from default try catch finally throw throws ' +
  'async await yield typeof instanceof in of delete void null undefined true false static public private protected interface type enum extends implements def self None True ' +
  'False elif except raise pass lambda with as is not and or print int string bool boolean float double long char byte struct fn pub mut impl trait use mod match loop unless ' +
  'end then func package defer chan range select map nil require module exports console').split(' '));
const RANK = { definition: 0, reference: 1, test: 2, import: 3, config: 4, filename: 5 };
const IMPORTS = [/\brequire\(\s*['"]([^'"]+)['"]/g, /\bfrom\s+['"]([^'"]+)['"]/g, /\bimport\s+['"]([^'"]+)['"]/g,
  /^\s*from\s+([\w.]+)\s+import\b/gm, /^\s*import\s+([\w.]+)/gm, /^\s*#include\s+["<]([^">]+)[">]/gm];

const lines = text => text === '' ? [] : text.replace(/\n$/, '').split('\n').map(l => l.replace(/\r$/, ''));
const tokens = text => [...text.matchAll(TOK)].map(m => ({ t: m[0], i: m.index, e: m.index + m[0].length }));
const unq = s => s.replace(/^(["'`])(.*)\1$/s, '$2');
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const uniq = a => [...new Set(a)];
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const lastPart = s => s.split('.').pop();

function compare(op, x, y) {
  if (op === '<') return x < y;
  if (op === '<=') return x <= y;
  if (op === '>') return x > y;
  if (op === '>=') return x >= y;
  if (op === '==' || op === '===') return x === y;
  return x !== y;
}

// Text of the operand that ends before (dir -1) or starts after (dir 1) token k.
function operand(toks, text, k, dir) {
  const opens = dir < 0 ? ')]' : '([', closes = dir < 0 ? '([' : ')]';
  let depth = 0, first = null, last = null;
  for (let j = k + dir; j >= 0 && j < toks.length; j += dir) {
    const t = toks[j].t;
    if (opens.includes(t)) depth++;
    else if (closes.includes(t)) { if (!depth) break; depth--; }
    else if (!depth && STOP.has(t)) break;
    if (first === null) first = j;
    last = j;
  }
  if (first === null) return '';
  return text.slice(toks[Math.min(first, last)].i, toks[Math.max(first, last)].e);
}

function dice(a, b) {
  if (!a.length || !b.length) return 0;
  const c = new Map();
  for (const t of a) c.set(t, (c.get(t) || 0) + 1);
  let common = 0;
  for (const t of b) { const k = c.get(t) || 0; if (k > 0) { common++; c.set(t, k - 1); } }
  return 2 * common / (a.length + b.length);
}

// Remove lines that appear unchanged on both sides (multiset).
function dropCommon(rem, add) {
  const inAdd = new Map(), gone = new Map();
  for (const l of add) inAdd.set(l.text.trim(), (inAdd.get(l.text.trim()) || 0) + 1);
  const r = rem.filter(l => {
    const k = l.text.trim(), c = inAdd.get(k) || 0;
    if (c > 0) { inAdd.set(k, c - 1); gone.set(k, (gone.get(k) || 0) + 1); return false; }
    return true;
  });
  const a = add.filter(l => {
    const k = l.text.trim(), c = gone.get(k) || 0;
    if (c > 0) { gone.set(k, c - 1); return false; }
    return true;
  });
  return [r, a];
}

// Greedy one-to-one pairing of removed and added lines that look alike token-wise.
function pairUp(rem, add) {
  if (rem.length * add.length > 40000) return [];
  const rt = rem.map(l => tokens(l.text).map(t => t.t)), at = add.map(l => tokens(l.text).map(t => t.t));
  const cand = [];
  rem.forEach((_, a) => add.forEach((__, b) => {
    const d = dice(rt[a], at[b]);
    if (d >= 0.5) cand.push({ a, b, d, gap: Math.abs(a - b) });
  }));
  cand.sort((x, y) => y.d - x.d || x.gap - y.gap);
  const usedA = new Set(), usedB = new Set(), out = [];
  for (const c of cand) {
    if (usedA.has(c.a) || usedB.has(c.b)) continue;
    usedA.add(c.a); usedB.add(c.b);
    out.push([rem[c.a], add[c.b]]);
  }
  return out.sort((x, y) => x[1].i - y[1].i);
}

// Declaration on a single line, or null. Filters call-like lines the method pattern misreads.
function declOf(text) {
  const [d] = scanSymbols(text);
  if (!d || !DECL_KINDS.has(d.kind)) return null;
  if (d.kind === 'method' && (/\bfunction\b|=>/.test(text) || NOT_METHOD.has(d.name))) return null;
  return d;
}

function paramList(text, name) {
  const m = new RegExp(`${esc(name)}\\s*\\(([^)]*)\\)`).exec(text) || /=\s*(?:async\s*)?\(([^)]*)\)\s*=>/.exec(text);
  return m ? m[1].split(',').map(p => p.trim()).filter(Boolean) : null;
}

// Condition text of an if/elif/unless/guard line, or null.
function condOf(text) {
  const m = /^\s*(?:\}\s*)?(?:else\s+)?(if|elif|unless|guard)\b\s*/.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  if (rest[0] === '(') {
    let depth = 0;
    for (let k = 0; k < rest.length; k++) {
      if (rest[k] === '(') depth++;
      else if (rest[k] === ')' && --depth === 0) return rest.slice(1, k).trim();
    }
  }
  const c = rest.split(/:(?=\s|$)/)[0].replace(/\s*(?:\{|\bthen\b|\belse\b\s*\{?)\s*$/, '').trim();
  return c || null;
}

function thresholdFinding(n, nt, k, op, vOld, vNew, right) {
  const x = operand(nt, n.text, k, right ? -1 : 1);
  const f = (xv, v) => right ? compare(op, xv, v) : compare(op, v, xv);
  const lo = Math.min(vOld, vNew), hi = Math.max(vOld, vNew);
  const ex = [Math.round((lo + hi) / 2), lo, hi, (lo + hi) / 2].find(e => f(e, vOld) !== f(e, vNew));
  const eff = right ? op : FLIP[op] || op;
  const near = eff[0] === '>' ? `What happens just below ${vNew}?` : eff[0] === '<' ? `What happens just above ${vNew}?` : `What happens for values near ${vNew}?`;
  return {
    type: 'threshold', operand: x, op: eff, before: String(vOld), after: String(vNew),
    what: `Threshold for \`${x}\` (${eff}) changed from ${vOld} to ${vNew}.`,
    behavior: ex === undefined ? null : `For ${x} = ${ex}, this condition previously evaluated to ${f(ex, vOld)}. It now evaluates to ${f(ex, vNew)}.`,
    checks: [`Should ${vNew} qualify?`, near, `Do callers or tests still assume ${vOld}?`],
  };
}

const STRICT = {
  '==>===': 'Values of different types, such as "1" and 1, previously compared equal. They no longer do.',
  '===>==': 'Values of different types, such as "1" and 1, previously compared unequal. They now compare equal.',
  '!=>!==': 'Values of different types, such as "1" and 1, previously compared equal, so this condition was false for them. It is now true.',
  '!==>!=': 'Values of different types, such as "1" and 1, previously compared unequal, so this condition was true for them. It is now false.',
};

function operatorFinding(n, nt, p, a, b) {
  const L = operand(nt, n.text, p, -1), R = operand(nt, n.text, p, 1);
  let f, ex, label;
  if (NUM.test(R)) { const v = Number(R); f = (x, op) => compare(op, x, v); ex = [v, v - 1, v + 1].find(e => f(e, a) !== f(e, b)); label = L; }
  else if (NUM.test(L)) { const v = Number(L); f = (x, op) => compare(op, v, x); ex = [v, v - 1, v + 1].find(e => f(e, a) !== f(e, b)); label = R; }
  const boundary = NUM.test(R) ? Number(R) : NUM.test(L) ? Number(L) : null;
  let behavior = ex === undefined ? null : `For ${label} = ${ex}, this condition previously evaluated to ${f(ex, a)}. It now evaluates to ${f(ex, b)}.`;
  if (!behavior) {
    const cases = [[0, 0, 'both sides are equal'], [1, 0, 'the left side is greater'], [0, 1, 'the right side is greater']];
    const c = cases.find(([x, y]) => compare(a, x, y) !== compare(b, x, y));
    if (c) behavior = `When ${c[2]}, this condition previously evaluated to ${compare(a, c[0], c[1])}. It now evaluates to ${compare(b, c[0], c[1])}.`;
    else behavior = STRICT[`${a}>${b}`] || null;
  }
  return {
    type: 'operator', op: b, before: a, after: b,
    what: `Comparison \`${L} ${a} ${R}\` now uses ${b} instead of ${a}.`,
    behavior,
    checks: boundary !== null ? [`Should ${boundary} be included?`, `Is ${b} intended instead of ${a}?`] : ['What happens when both sides are equal?', `Is ${b} intended instead of ${a}?`],
  };
}

function paramsFinding(o, n, name) {
  const po = paramList(o.text, name), pn = paramList(n.text, name);
  if (!po || !pn || po.join(',') === pn.join(',')) return null;
  const key = p => p.split(/[=:]/)[0].trim();
  const ko = po.map(key), kn = pn.map(key);
  const added = kn.filter(k => !ko.includes(k)), removed = ko.filter(k => !kn.includes(k));
  const changed = kn.filter(k => ko.includes(k) && po[ko.indexOf(k)] !== pn[kn.indexOf(k)]);
  const parts = [...added.map(k => `added \`${k}\``), ...removed.map(k => `removed \`${k}\``), ...changed.map(k => `changed \`${po[ko.indexOf(k)]}\` to \`${pn[kn.indexOf(k)]}\``)];
  if (!parts.length) parts.push('reordered');
  return {
    type: 'params', name, added, removed, changed, before: `${name}(${po.join(', ')})`, after: `${name}(${pn.join(', ')})`,
    what: `Parameters of \`${name}()\` changed: ${parts.join('; ')}.`,
    behavior: `${name}() now takes (${pn.join(', ')}) instead of (${po.join(', ')}).`,
    checks: [`Do all callers of ${name}() pass the new parameters?`, ...added.map(k => `Is \`${k}\` optional or required for existing callers?`)],
  };
}

// Finding for one removed/added line pair, or null when nothing specific is recognized.
function pairFinding(o, n) {
  const ot = tokens(o.text), nt = tokens(n.text);
  const m = Math.min(ot.length, nt.length);
  let p = 0, s = 0;
  while (p < m && ot[p].t === nt[p].t) p++;
  while (s < m - p && ot[ot.length - 1 - s].t === nt[nt.length - 1 - s].t) s++;
  const om = ot.slice(p, ot.length - s), nm = nt.slice(p, nt.length - s);
  const where = { side: 'new', at: n.i, beforeLine: o.text.trim(), afterLine: n.text.trim() };
  const pin = f => f && Object.assign(f, where);
  if (om.length === 1 && nm.length === 1) {
    const a = om[0].t, b = nm[0].t, prev = p > 0 ? nt[p - 1].t : '', next = s > 0 ? nt[nt.length - s].t : '';
    if (NUM.test(a) && NUM.test(b)) {
      let k = p - 1, sign = 1;
      if (k > 0 && nt[k].t === '-' && CMP.has(nt[k - 1].t)) { k--; sign = -1; }
      if (k >= 0 && CMP.has(nt[k].t)) return pin(thresholdFinding(n, nt, k, nt[k].t, sign * a, sign * b, true));
      if (CMP.has(next)) return pin(thresholdFinding(n, nt, nt.length - s, next, Number(a), Number(b), false));
    }
    if (CMP.has(a) && CMP.has(b)) return pin(operatorFinding(n, nt, p, a, b));
    if (LIT.test(a) && LIT.test(b) && (prev === '=' || prev === ':')) {
      let k = p - 2;
      if (prev === '=' && k >= 2 && nt[k - 1].t === ':') k -= 2;
      const name = k >= 0 ? unq(nt[k].t) : '';
      const sub = name ? `\`${name}\`` : 'this value';
      return pin({
        type: 'default', key: name, before: a, after: b,
        what: `${sub[0] === '`' ? sub : 'A value'} changed from ${a} to ${b}.`,
        behavior: `${sub[0] === '`' ? sub : 'The value'} is now ${b} (previously ${a}).`,
        checks: [`What reads ${name ? `\`${name}\`` : 'this value'}, and did it rely on ${a}?`, `Is ${b} right everywhere it is used?`],
      });
    }
  }
  const od = declOf(o.text), nd = declOf(n.text);
  if (od && nd && od.name === nd.name) return pin(paramsFinding(o, n, od.name));
  if (ot[0] && nt[0] && ot[0].t === 'return' && nt[0].t === 'return') {
    const e = t => t.trim().replace(/^return\b\s*/, '').replace(/;$/, '') || '(nothing)';
    // One field of a returned object: name the field instead of repeating the whole object twice.
    const field = p > 1 && /^(:|=)$/.test(nt[p - 1].t) && /^[\w$]+$/.test(nt[p - 2].t) ? nt[p - 2].t : '';
    const part = (line, ts) => line.slice(ts[0].i, ts.at(-1).i + ts.at(-1).t.length);
    if (field && om.length && nm.length) return pin({
      type: 'return', before: e(o.text), after: e(n.text),
      what: `The returned \`${field}\` changed from \`${part(o.text, om)}\` to \`${part(n.text, nm)}\`.`,
      behavior: `This path now returns \`${e(n.text)}\` where it previously returned \`${e(o.text)}\`.`,
      checks: ['Do all callers handle the new return value?', 'Is the previous return value still needed by any caller or test?'],
    });
    return pin({
      type: 'return', before: e(o.text), after: e(n.text),
      what: `Return value changed from \`${e(o.text)}\` to \`${e(n.text)}\`.`,
      behavior: `This path now returns \`${e(n.text)}\` where it previously returned \`${e(o.text)}\`.`,
      checks: ['Do all callers handle the new return value?', 'Is the previous return value still needed by any caller or test?'],
    });
  }
  return null;
}

function guardFindings(ls, all, added) {
  const out = [], consumed = new Set();
  for (const l of ls) {
    const cond = condOf(l.text);
    if (!cond || COMMENT.test(l.text)) continue;
    const rest = l.text.slice(l.text.indexOf(cond) + cond.length);
    const same = EXIT.exec(rest), nextLine = /^\s*(return|throw|raise|continue|break)\b/.exec(all[l.i + 1] || '');
    const exit = same ? same[1] : nextLine ? nextLine[1] : null;
    if (!same && nextLine) consumed.add(l.i + 1);
    const way = exit ? EXIT_PHRASE[exit] : '';
    out.push(added ? {
      type: 'guard-added', cond, exit, side: 'new', at: l.i, after: l.text.trim(),
      what: exit ? `Adds an early-exit check on \`${cond}\`.` : `Adds a condition: \`${cond}\`.`,
      behavior: exit ? `When ${cond} is true, this code now ${EXIT_NOW[exit]}.` : `The code under \`${cond}\` now runs only when that condition is true.`,
      checks: [`Which inputs now take this path (${cond})?`, 'Is there a test for the case where it is true and where it is false?'],
    } : {
      type: 'guard-removed', cond, exit, side: 'old', at: l.i, before: l.text.trim(),
      what: exit ? `Removes the check on \`${cond}\`.` : `Removes a condition: \`${cond}\`.`,
      behavior: exit ? `Cases where ${cond} is true no longer ${way} here and continue into the code below.` : `\`${cond}\` is no longer checked here.`,
      checks: [`Is \`${cond}\` still enforced elsewhere?`, `What happens now for inputs where ${cond} was true?`],
    });
  }
  return { out, consumed };
}

function errorFinding(ls, added) {
  if (!ls.length) return null;
  const all = ls.map(l => l.text).join('\n');
  const handles = /\b(?:catch|except|rescue)\b/.test(all), raises = /^\s*(?:throw|raise)\b/m.test(all);
  const first = ls[0].text.trim();
  const kinds = uniq(ls.map(l => (/\b(try|catch|finally|except|rescue|ensure|throw|raise)\b/.exec(l.text) || [, 'catch'])[1])).join('/');
  const behavior = added
    ? handles ? 'Errors raised by the wrapped code are now handled here instead of propagating to the caller.' : raises ? 'This path can now raise an error where it previously did not.' : 'Cleanup or handling logic now wraps the code nearby.'
    : handles ? 'Errors from the previously wrapped code are no longer handled here and may propagate to the caller.' : raises ? 'This path no longer raises an error here.' : 'Cleanup or handling logic no longer wraps the code nearby.';
  return {
    type: added ? 'error-handling-added' : 'error-handling-removed', side: added ? 'new' : 'old', at: ls[0].i, [added ? 'after' : 'before']: first,
    what: `${added ? 'Adds' : 'Removes'} error handling (${kinds}).`, behavior,
    checks: added ? ['What happens to the error once it is caught or raised here?', 'Is there a test that triggers this error path?'] : ['What happens now if the code this covered fails?', 'Is the error handled by a caller instead?'],
  };
}

// key -> { v, i } for lines the parser recognizes.
function keyed(ls, parse) {
  const m = new Map();
  for (const l of ls) { const kv = parse(l.text); if (kv) m.set(kv[0], { v: kv[1], i: l.i }); }
  return m;
}

function keyedChanges(om, nm) {
  const out = [];
  for (const [k, n] of nm) {
    const o = om.get(k);
    if (!o) out.push({ key: k, change: 'added', after: n.v, side: 'new', at: n.i });
    else if (o.v !== n.v) out.push({ key: k, change: 'modified', before: o.v, after: n.v, side: 'new', at: n.i });
  }
  for (const [k, o] of om) if (!nm.has(k)) out.push({ key: k, change: 'removed', before: o.v, side: 'old', at: o.i });
  return out;
}

const KV = /^\s*(?:-\s+)?["']?([\w.\-@/]+)["']?\s*[:=]\s*(.+?)\s*,?\s*$/;
function configKV(text) {
  if (COMMENT.test(text) || /^\s*[;[]/.test(text)) return null;
  const m = KV.exec(text);
  if (!m) return null;
  const v = m[2].replace(/\s+#.*$/, '');
  if (/^[{[|>]$/.test(v)) return null;
  return [m[1], unq(v)];
}

// [name, version] for a dependency line in a known manifest, or null.
function depOf(path, text) {
  const base = path.split('/').pop();
  let m;
  if (/^package\.json$/i.test(base)) {
    m = /^\s*"(@?[\w.\-/]+)"\s*:\s*"([^"]*)"\s*,?\s*$/.exec(text);
    return m && m[1] !== 'version' && VERSIONISH.test(m[2]) ? [m[1], m[2]] : null;
  }
  if (/^requirements/i.test(base)) {
    if (COMMENT.test(text) || /^\s*-/.test(text)) return null;
    m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*((?:[<>=!~]=?|===)[^#;]*)?/.exec(text);
    return m ? [m[1], (m[2] || '').trim()] : null;
  }
  if (/^go\.mod$/i.test(base)) {
    m = /^\s*(?:require\s+)?(\S+\.\S+)\s+(v\d\S*)/.exec(text);
    return m ? [m[1], m[2]] : null;
  }
  if (/^Gemfile$/i.test(base)) {
    m = /^\s*gem\s+['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/.exec(text);
    return m ? [m[1], m[2] || ''] : null;
  }
  if (/^pyproject\.toml$/i.test(base)) {
    m = /^\s*"([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([<>=!~][^"]*)?"\s*,?\s*$/.exec(text);
    if (m) return [m[1], (m[2] || '').trim()];
  }
  m = /^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]*)"|\{[^}]*\bversion\s*=\s*"([^"]*)")/.exec(text);
  const v = m && (m[2] !== undefined ? m[2] : m[3]);
  return m && !/^(?:version|edition|name|rust-version|license)$/.test(m[1]) && VERSIONISH.test(v) ? [m[1], v] : null;
}

function testNameOf(text) {
  const q = /(["'`])((?:(?!\1).)*)\1/.exec(text), d = /(?:def|func)\s+(\w+)/.exec(text);
  return q ? q[2] : d ? d[1] : text.trim().slice(0, 40);
}

function fileSummary(kind, hunk, declared) {
  const n = lines(kind === 'deleted' ? hunk.oldText : hunk.newText).length;
  const names = (kind === 'deleted' ? declared.removed : declared.added).slice(0, 5).join(', ');
  return kind === 'deleted'
    ? `File deleted (${plural(n, 'line')})${names ? `; removed declarations: ${names}` : ''}`
    : `New file with ${plural(n, 'line')}${names ? `; declares ${names}` : ''}`;
}

function titleOf(symbol, hunk, kind, cat) {
  const del = hunk.newStart === hunk.newEnd || kind === 'deleted';
  const a = del ? hunk.oldStart + 1 : hunk.newStart + 1, b = del ? hunk.oldEnd : hunk.newEnd;
  const range = b > a ? `Lines ${a}–${b}` : `Line ${a}`;
  if (!symbol) return range;
  const call = cat !== 'docs' && /^[A-Za-z_$][\w$.]*$/.test(symbol) && (symbol.includes('.') || !/^[A-Z]/.test(symbol));
  return `${call ? `${symbol}()` : symbol} · ${range}`;
}

// Explain one hunk: structural summary plus specific findings when patterns are clearly recognized.
function analyzeChange({ path, kind, hunk, symbol }) {
  const cat = categorize(path), isTest = cat === 'test';
  const oldL = lines(hunk.oldText), newL = lines(hunk.newText);
  const live = ls => ls.map((text, i) => ({ text, i })).filter(l => l.text.trim());
  const [rem, add] = dropCommon(live(oldL), live(newL));
  const pairs = cat === 'docs' ? [] : pairUp(rem, add);
  const paired = new Set(pairs.flat());
  const loneRem = rem.filter(l => !paired.has(l)), loneAdd = add.filter(l => !paired.has(l));
  const findings = [];
  const declared = { added: [], removed: [] }, declaredKinds = {};
  let conditions = 0;

  const dep = DEP_BASE.test(path.split('/').pop());
  const cfg = !dep && (CONFIG_LIKE.test(path) || (cat === 'config' && !/\.(?:[cm]?[jt]sx?|py)$/.test(path)));
  const generic = cat !== 'docs' && !dep && !cfg;

  if (cat !== 'docs') {
    // Declarations present on only one side.
    const decls = side => { const m = new Map(); for (const l of side) { const d = declOf(l.text); if (d && !(isTest && /^test/i.test(d.name))) m.set(d.name, { ...d, at: l.i }); } return m; };
    const od = decls(rem), nd = decls(add);
    for (const [name, d] of nd) if (!od.has(name)) { declared.added.push(name); declaredKinds[name] = d.kind; }
    for (const [name, d] of od) if (!nd.has(name)) { declared.removed.push(name); declaredKinds[name] = d.kind; }
  }

  if (generic) {
    for (const [o, n] of pairs) { const f = pairFinding(o, n); if (f) findings.push(f); }
    for (const name of declared.added) findings.push({ type: 'function-added', name, side: 'new', at: add.find(l => (declOf(l.text) || {}).name === name).i, what: `Adds ${declaredKinds[name] === 'fn' || declaredKinds[name] === 'method' ? 'function' : declaredKinds[name]} \`${name}\`.`, behavior: `\`${name}\` becomes available here; this hunk does not show who calls it.`, checks: [`Is \`${name}\` called or exported anywhere?`, `Does \`${name}\` have a test?`] });
    for (const name of declared.removed) findings.push({ type: 'function-removed', name, side: 'old', at: rem.find(l => (declOf(l.text) || {}).name === name).i, what: `Removes ${declaredKinds[name] === 'fn' || declaredKinds[name] === 'method' ? 'function' : declaredKinds[name]} \`${name}\`.`, behavior: `\`${name}\` no longer exists here; any remaining callers would fail.`, checks: [`Search for remaining references to \`${name}\`.`, 'Was its behavior moved elsewhere?'] });

    const ga = guardFindings(loneAdd, newL, true), gr = guardFindings(loneRem, oldL, false);
    findings.push(...ga.out, ...gr.out);
    conditions = loneAdd.filter(l => condOf(l.text)).length + loneRem.filter(l => condOf(l.text)).length + pairs.filter(([, n]) => condOf(n.text)).length;
    const isErr = l => !COMMENT.test(l.text) && ERR.test(l.text);
    const errAdd = [...loneAdd.filter(l => !ga.consumed.has(l.i)), ...pairs.filter(([o, n]) => isErr(n) && !isErr(o)).map(p => p[1])].filter(isErr);
    const errRem = [...loneRem.filter(l => !gr.consumed.has(l.i)), ...pairs.filter(([o, n]) => isErr(o) && !isErr(n)).map(p => p[0])].filter(isErr);
    for (const f of [errorFinding(errAdd, true), errorFinding(errRem, false)]) if (f) findings.push(f);
  }

  if (cfg || dep) {
    const parse = dep ? t => depOf(path, t) : configKV;
    for (const c of keyedChanges(keyed(rem, parse), keyed(add, parse))) {
      const { key, change, before, after } = c;
      const was = before !== undefined ? ` (was ${before})` : '';
      findings.push(dep ? {
        ...c, type: 'dependency', name: key,
        what: change === 'modified' ? `Dependency \`${key}\` changed from ${before || 'any version'} to ${after || 'any version'}.` : change === 'added' ? `Adds dependency \`${key}\`${after ? ` ${after}` : ''}.` : `Removes dependency \`${key}\`${was}.`,
        behavior: change === 'modified' ? `The declared version of ${key} is now ${after || 'unpinned'} (was ${before || 'unpinned'}).` : change === 'added' ? `${key} becomes a declared dependency.` : `${key} is no longer a declared dependency.`,
        checks: change === 'modified' ? [`What changed between ${before || 'the old version'} and ${after || 'the new version'}?`, 'Does the lockfile match this change?'] : change === 'added' ? [`Is ${key} needed, maintained and trusted?`, 'Does the lockfile match this change?'] : [`Is ${key} still imported anywhere?`],
      } : {
        ...c, type: 'config',
        what: change === 'modified' ? `Config \`${key}\` changed from ${before} to ${after}.` : change === 'added' ? `Config \`${key}\` added with value ${after}.` : `Config \`${key}\` removed${was}.`,
        behavior: change === 'modified' ? `Anything reading \`${key}\` now gets ${after} instead of ${before}.` : change === 'added' ? `\`${key}\` is now set to ${after}.` : `\`${key}\` is no longer set here, so readers fall back to their own default.`,
        checks: [`Where is \`${key}\` read?`, change === 'removed' ? `What default applies without \`${key}\`?` : `Is ${after} valid in every environment that uses this file?`],
      });
    }
  }

  if (isTest) {
    const isA = l => ASSERT.test(l.text) && !COMMENT.test(l.text);
    let added = loneAdd.filter(isA).length, removed = loneRem.filter(isA).length, modified = 0;
    let firstRem = loneRem.find(isA), firstAdd = loneAdd.find(isA);
    for (const [o, n] of pairs) {
      if (isA(o) && isA(n)) { modified++; firstAdd = firstAdd || n; }
      else if (isA(o)) { removed++; firstRem = firstRem || o; }
      else if (isA(n)) { added++; firstAdd = firstAdd || n; }
    }
    if (added || removed || modified) {
      const bits = [added && `${added} added`, removed && `${removed} removed`, modified && `${modified} modified`].filter(Boolean).join(', ');
      findings.push({
        type: 'test-assertions', added, removed, modified, side: firstRem ? 'old' : 'new', at: firstRem ? firstRem.i : firstAdd.i,
        before: firstRem ? firstRem.text.trim() : undefined, after: firstAdd ? firstAdd.text.trim() : undefined,
        what: `Assertions: ${bits}.`,
        behavior: added > removed ? 'The test now verifies more conditions than before.' : added < removed ? 'The test now verifies fewer conditions than before.' : modified ? 'Existing assertions now check different expected values or inputs.' : null,
        checks: [removed && 'Is the removed assertion covered by another test?', added && 'Do the new assertions check meaningful outcomes?', modified && 'Do the changed expectations match the intended behavior, not just the new output?'].filter(Boolean),
      });
    }
    for (const l of loneAdd.filter(l => TEST_DECL.test(l.text))) findings.push({ type: 'test-added', name: testNameOf(l.text), side: 'new', at: l.i, after: l.text.trim(), what: `Adds test \`${testNameOf(l.text)}\`.`, behavior: null, checks: ['Would this test fail without the change it covers?', 'Does it assert something meaningful?'] });
    for (const l of loneRem.filter(l => TEST_DECL.test(l.text))) findings.push({ type: 'test-removed', name: testNameOf(l.text), side: 'old', at: l.i, before: l.text.trim(), what: `Removes test \`${testNameOf(l.text)}\`.`, behavior: null, checks: ['Is the behavior this test covered still tested elsewhere?'] });
  }

  const change = kind === 'created' || hunk.oldText === '' ? 'added' : kind === 'deleted' || hunk.newText === '' ? 'removed' : 'modified';
  const before = oldL.filter(l => l.trim()).slice(0, 12), after = newL.filter(l => l.trim()).slice(0, 12);
  const sym = symbol ? ` in \`${symbol}\`` : '';
  const generic3 = change === 'added' ? ['Read the added lines in context', 'Check what calls or depends on this code']
    : change === 'removed' ? ['Check nothing else still depends on the removed lines', 'Confirm the removal is intended']
    : ['Compare the removed and added lines side by side', 'Read the added lines in context', 'Check callers of the surrounding code'];
  const fileLevel = kind === 'created' || kind === 'deleted';
  const what = fileLevel ? fileSummary(kind, hunk, declared)
    : findings.length ? findings[0].what + (findings.length > 1 ? ` (+${findings.length - 1} more)` : '')
    : change === 'added' ? `Adds ${plural(newL.length, 'line')}${sym}.`
    : change === 'removed' ? `Removes ${plural(oldL.length, 'line')}${sym}.`
    : `Replaces ${plural(oldL.length, 'line')} with ${plural(newL.length, 'line')}${sym}.`;
  const hit = findings.find(f => f.behavior);

  return {
    change, title: titleOf(symbol, hunk, kind, cat), what, before, after, findings,
    behavior: hit ? hit.behavior : null,
    checks: findings.length ? uniq(findings.flatMap(f => f.checks)).slice(0, 5) : generic3,
    declared, declaredKinds, conditions,
    references: [...identifiers([...oldL, ...newL])],
    structural: findings.length === 0,
  };
}

// Identifiers (3+ chars, no keywords) on the given lines, with strings and comments removed.
function identifiers(ls) {
  const out = new Set();
  for (const text of ls) {
    if (COMMENT.test(text) && !/^\s*#include/.test(text)) continue;
    const code = text.replace(STR, '""').replace(/\/\*.*?\*\/|\/\/.*$|(?:^|\s)#.*$/g, '');
    for (const m of code.matchAll(/[A-Za-z_$][\w$]*/g)) if (m[0].length >= 3 && !KEYWORDS.has(m[0])) out.add(m[0]);
  }
  return out;
}

// Stable ids for hunks of one file: content hash scoped by root and path, plus occurrence index.
function changeIds(root, path, hunks) {
  const seen = new Map();
  return hunks.map(h => {
    const base = crypto.createHash('sha1').update(`${root}\0${path}\0${h.oldText}\0${h.newText}`).digest('hex').slice(0, 16);
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return `${base}:${n}`;
  });
}

const fileBase = path => path.split('/').pop().replace(/\.[^.]*$/, '').toLowerCase();
const sourceBase = path => {
  const b = path.split('/').pop().replace(/\.[^.]*$/, '');
  return (categorize(path) === 'test' ? b.replace(/(?:\.test|\.spec|_test|_spec|Test)$/, '').replace(/^test_/, '') : b).toLowerCase();
};

function importBases(ls) {
  const out = new Set();
  const text = ls.join('\n');
  for (const re of IMPORTS) for (const m of text.matchAll(re)) {
    let b = m[1].replace(/\\/g, '/').split('/').pop().replace(/\.(?:[cm]?[jt]sx?|py|rb|go|rs|hpp|h|cc|cpp|c|json)$/, '');
    if (/^\w+(?:\.\w+)+$/.test(b)) b = lastPart(b);
    b = b.toLowerCase();
    if (b && !['index', 'main', 'mod', '__init__'].includes(b)) out.add(b);
  }
  return out;
}

const post = (map, key, entry) => { const list = map.get(key); if (list) list.push(entry); else map.set(key, [entry]); };
const pathSymbol = e => JSON.stringify([e.path, e.symbol]);
// Where to look up the changes of one root; ord is the input order.
const rootIndex = () => ({ size: 0, own: new Map(), refs: new Map(), imports: new Map(), base: new Map(), configKeys: new Map(), src: new Map(), symbol: new Map() });
function addEntry(root, e) {
  e.ord = root.size++;
  for (const name of ['own', 'refs', 'imports', 'configKeys']) for (const key of e[name]) post(root[name], key, e);
  post(root.base, e.base, e);
  post(root.src, e.src, e);
  if (e.symbol) post(root.symbol, pathSymbol(e), e);
}

// Index of declared symbols, referenced identifiers, imports, config keys and test names per change.
function buildIndex(changes) {
  const byId = new Map(), byRoot = new Map();
  for (const c of changes) {
    const a = c.analysis || analyzeChange(c);
    const changed = [...lines(c.hunk.oldText), ...lines(c.hunk.newText)];
    const own = new Set([...a.declared.added, ...a.declared.removed]);
    if (c.symbol) { own.add(c.symbol); own.add(lastPart(c.symbol)); c.symbol.split('.').forEach(s => own.add(s)); }
    for (const s of [...own]) if (s.length < 3 || KEYWORDS.has(s)) own.delete(s);
    const e = {
      ...c, test: categorize(c.path) === 'test', own, symbol: c.symbol || '',
      refs: new Set((a.references || [...identifiers(changed)]).filter(s => !own.has(s))),
      imports: importBases(changed),
      configKeys: new Set(a.findings.filter(f => f.type === 'config').map(f => f.key)),
      testNames: new Set(a.findings.filter(f => /^test-(added|removed)$/.test(f.type)).map(f => f.name)),
      base: fileBase(c.path), src: sourceBase(c.path),
    };
    byId.set(c.id, e);
    if (!byRoot.has(c.root)) byRoot.set(c.root, rootIndex());
    addEntry(byRoot.get(c.root), e);
  }
  return { byId, byRoot };
}

// Every change that could pass one of the tests in relatedChanges, in input order.
function candidates(root, me) {
  const found = new Set();
  const take = (map, key) => { for (const o of map.get(key) || []) found.add(o); };
  for (const s of me.refs) { take(root.own, s); take(root.configKeys, s); }
  for (const s of me.own) take(root.refs, s);
  for (const s of me.imports) take(root.base, s);
  for (const k of me.configKeys) take(root.refs, k);
  take(root.imports, me.base);
  for (const o of root.src.get(me.src) || []) if (o.test !== me.test) found.add(o);
  if (me.symbol) take(root.symbol, pathSymbol(me));
  found.delete(me);
  return [...found].sort((x, y) => x.ord - y.ord);
}

// Other changes in the same root that define, use, test, import or configure what this change touches.
function relatedChanges(index, id) {
  const me = index.byId.get(id);
  const items = new Map();
  // uses: this change uses the other one, rather than the other way round.
  const put = (o, relation, symbol, exact, uses) => {
    const cur = items.get(o.id);
    if (!cur || RANK[relation] < RANK[cur.relation]) items.set(o.id, { id: o.id, root: o.root, path: o.path, line: o.hunk.newStart, relation, symbol, exact, uses, test: o.test });
  };
  for (const o of candidates(index.byRoot.get(me.root), me)) {
    const def = [...me.refs].find(s => o.own.has(s));
    if (def) put(o, 'definition', def, true, true);
    const ref = [...o.refs].find(s => me.own.has(s));
    if (ref) put(o, o.test && !me.test ? 'test' : 'reference', ref, true, false);
    if (me.symbol && me.symbol === o.symbol && me.path === o.path) put(o, 'reference', me.symbol, true, false);
    if (me.imports.has(o.base) || o.imports.has(me.base)) put(o, 'import', '', false, me.imports.has(o.base));
    const mine = [...me.configKeys].find(k => o.refs.has(k)), key = mine || [...o.configKeys].find(k => me.refs.has(k));
    if (key) put(o, 'config', key, false, !mine);
    if (me.test !== o.test && me.src === o.src) put(o, 'filename', '', false, me.test);
  }
  const out = [...items.values()].sort((x, y) => RANK[x.relation] - RANK[y.relation] || x.path.localeCompare(y.path) || x.line - y.line);
  return { items: out.slice(0, 12), testsInDiff: out.some(i => i.test) }; // true only when a related change is in a test file
}

const RISK = {
  validation: ['Removed validation', 'Removing this check means inputs that used to be rejected here may now reach the code below.'],
  default: ['Changed value', 'A fixed value changed, so code that reads it now gets a different one.'],
  boundary: ['Boundary condition changed', 'The edge of this condition moved, so inputs near the boundary may take a different path than before.'],
  errors: ['Removed error handling', 'Removing this error handling means failures in the code it covered may now propagate or go unnoticed.'],
  signature: ['Changed function signature', 'The parameter list changed, so existing callers may pass arguments that no longer line up.'],
  tests: ['Deleted tests', 'Removing a test reduces coverage of the behavior it checked.'],
  assertions: ['Removed assertions', 'Fewer assertions means the test verifies less than before.'],
};

// Review prompts for one hunk: conservative, phrased as questions to check, never as confirmed defects.
function riskFindings({ path, kind, hunk, hunkIndex, analysis }) {
  const a = analysis || analyzeChange({ path, kind, hunk, symbol: '' });
  const isTest = categorize(path) === 'test';
  const oldL = lines(hunk.oldText), newL = lines(hunk.newText);
  const out = [], used = new Set();
  const push = (category, f, verify, side = f.side, at = f.at) => {
    const trigger = (side === 'old' ? oldL[at] : newL[at]).trim();
    used.add(`${side}:${at}`);
    out.push({ level: 'caution', category, label: RISK[category][0], line: side === 'old' ? hunk.newStart : hunk.newStart + at, trigger, why: RISK[category][1], verify, hunkIndex, path });
  };
  if (kind === 'deleted' && isTest) {
    const at = oldL.findIndex(l => l.trim());
    if (at >= 0) push('tests', {}, 'Is the behavior this test file covered still tested elsewhere?', 'old', at);
    return out;
  }
  for (const f of a.findings) {
    if (f.type === 'threshold' || f.type === 'operator') push('boundary', f, f.checks.slice(0, 2).join(' '));
    else if (f.type === 'default') push('default', f, f.checks.join(' '));
    else if (f.type === 'params') push('signature', f, f.checks[0]);
    else if (f.type === 'guard-removed' && (f.exit || VALID.test(f.before))) push('validation', f, `Is \`${f.cond}\` still enforced elsewhere, for example by the caller?`);
    else if (f.type === 'error-handling-removed') push('errors', f, f.checks.join(' '));
    else if (f.type === 'test-removed') push('tests', f, `Is the behavior \`${f.name}\` covered still tested elsewhere?`);
    else if (f.type === 'test-assertions' && f.removed > f.added) push('assertions', f, 'Which behavior did the removed assertion check, and is it still verified elsewhere?');
  }
  if (!isTest) {
    const newSet = new Set(newL.map(l => l.trim()));
    oldL.forEach((text, at) => {
      if (used.has(`old:${at}`) || !text.trim() || newSet.has(text.trim()) || COMMENT.test(text) || !VALID.test(text)) return;
      push('validation', { side: 'old', at }, 'Is this validation still performed elsewhere, for example by the caller?');
    });
  }
  return out;
}

// Group identical label + why across hunks; severity is the highest among the items.
function groupFindings(findings) {
  const groups = new Map();
  for (const f of findings) {
    const key = `${f.label}\0${f.why}`;
    if (!groups.has(key)) groups.set(key, { key, label: f.label, level: f.level, why: f.why, verify: f.verify, items: [] });
    const g = groups.get(key);
    if (SEVERITY_ORDER[f.level] > SEVERITY_ORDER[g.level]) g.level = f.level;
    g.items.push(f);
  }
  return [...groups.values()];
}

// Review order: undeferred by severity then file then hunk, deferred last in file/hunk order.
function guidedOrder(changes) {
  const sev = c => SEVERITY_ORDER[c.riskLevel] || 0;
  const byPos = (a, b) => a.fileIndex - b.fileIndex || a.hunkIndex - b.hunkIndex;
  const live = changes.filter(c => !c.deferred).sort((a, b) => sev(b) - sev(a) || byPos(a, b));
  const later = changes.filter(c => c.deferred).sort(byPos);
  return [...live, ...later].map(c => c.id);
}

// Counts and change ids behind the overview chips.
function overview(changes) {
  const o = {
    functionsModified: { count: 0, ids: [] }, functionsAdded: { count: 0, ids: [] }, functionsRemoved: { count: 0, ids: [] },
    conditions: { count: 0, ids: [] }, configChanges: { count: 0, ids: [] }, dependencyChanges: { count: 0, ids: [] },
    testFiles: { count: 0, paths: [] }, deletedCode: { count: 0, ids: [] },
    risks: { high: { count: 0, ids: [] }, medium: { count: 0, ids: [] }, low: { count: 0, ids: [] } },
  };
  const fns = { functionsModified: new Set(), functionsAdded: new Set(), functionsRemoved: new Set() };
  const inBucket = new Map(), testPaths = new Set(); // bucket -> ids already listed
  const add = (bucket, id) => {
    let s = inBucket.get(bucket);
    if (!s) inBucket.set(bucket, s = new Set());
    if (!s.has(id)) { s.add(id); bucket.ids.push(id); }
  };
  const bump = (bucket, c, n = 1) => { bucket.count += n; add(bucket, c.id); };
  const isFn = (a, name) => ['fn', 'method', 'class'].includes(a.declaredKinds[name]);
  for (const c of changes) {
    const a = c.analysis || analyzeChange(c);
    for (const [key, names] of [['functionsAdded', a.declared.added], ['functionsRemoved', a.declared.removed]]) {
      for (const name of names) if (isFn(a, name)) { fns[key].add(`${c.path}\0${name}`); add(o[key], c.id); }
    }
    const declaresSym = [...a.declared.added, ...a.declared.removed].some(n => n === c.symbol || n === lastPart(c.symbol));
    if (c.kind === 'modified' && c.symbol && categorize(c.path) !== 'docs' && !declaresSym) { fns.functionsModified.add(`${c.path}\0${c.symbol}`); o.functionsModified.ids.push(c.id); }
    if (a.conditions) bump(o.conditions, c, a.conditions);
    const nCfg = a.findings.filter(f => f.type === 'config').length, nDep = a.findings.filter(f => f.type === 'dependency').length;
    if (nCfg) bump(o.configChanges, c, nCfg);
    if (nDep) bump(o.dependencyChanges, c, nDep);
    if (c.kind === 'deleted' || (c.hunk.newText === '' && c.hunk.oldText !== '')) bump(o.deletedCode, c);
    if (categorize(c.path) === 'test' && !testPaths.has(c.path)) { testPaths.add(c.path); o.testFiles.paths.push(c.path); }
    const tier = { critical: 'high', caution: 'medium', hygiene: 'low' }[c.riskLevel];
    if (tier) bump(o.risks[tier], c);
  }
  for (const k of Object.keys(fns)) o[k].count = fns[k].size;
  o.testFiles.count = o.testFiles.paths.length;
  return o;
}

// Markdown review summary. Open checks are suggestions, never test results.
function reviewMarkdown(r) {
  const out = ['# Review summary', '',
    `- Files reviewed: ${r.filesReviewed}`, `- Accepted: ${r.accepted}`, `- Rejected: ${r.rejected}`,
    `- Flagged areas inspected: ${r.flaggedInspected}`,
    `- Test files changed: ${r.testFilesChanged.length ? r.testFilesChanged.join(', ') : 'none'}`,
    '', '## Feedback for the agent', ''];
  out.push(r.notes.length ? formatFeedbackPrompt(r.notes) : 'No feedback notes.');
  out.push('', '## Suggested checks still open', '', '_These are suggested review checks, not test results. Nothing was run or verified automatically._', '');
  if (r.openChecks.length) for (const c of r.openChecks) out.push(`- [ ] \`${c.path}:${c.line + 1}\` ${c.text}`);
  else out.push('- None open.');
  return out.join('\n') + '\n';
}

module.exports = { changeIds, titleOf, analyzeChange, buildIndex, relatedChanges, riskFindings, groupFindings, guidedOrder, overview, reviewMarkdown };
