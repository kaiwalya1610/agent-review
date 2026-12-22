'use strict';
// A multi-part explanation and a diagram for one change, read from the lines alone. No AI, no network.
// Statements are read by a small structure reader (braces or indentation); anything it cannot read cleanly is left out.
const { readDiagram } = require('./diagram-data');
const { categorize } = require('../summary');

const norm = s => String(s ?? '').replace(/\s+/g, ' ').replace(/;$/, '').trim();
const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const code = (s, n = 56) => '`' + clip(norm(s), n).replace(/`/g, "'") + '`';
const base = p => String(p || '').split('/').pop();
const lineList = t => (t ? t.replace(/\r/g, '').replace(/\n$/, '').split('\n') : []);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const BRACE_FILE = /\.(?:[cm]?[jt]sx?|go|java|c|cc|cpp|h|hpp|cs|kt|swift|php|rs|scala|dart|vue|svelte)$/i;
const GLOBALS = new Set(['console', 'Math', 'JSON', 'Object', 'Array', 'Promise', 'Number', 'String', 'Date', 'process', 'this', 'self']);

// Same-length copies of the text. `code` has comments blanked; `skel` also has string contents blanked,
// so braces and keywords inside strings and comments never count. Strings never contain a newline in either copy.
function mask(text, py) {
  let code = '', skel = '', i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (py ? c === '#' : c === '/' && (d === '/' || d === '*')) {
      let end = d === '*' ? text.indexOf('*/', i + 2) : text.indexOf('\n', i);
      end = end < 0 ? n : d === '*' ? end + 2 : end;
      const blank = text.slice(i, end).replace(/[^\n]/g, ' ').replace(/\n/g, ' ');
      code += blank; skel += blank; i = end;
    } else if (c === '"' || c === "'" || (c === '`' && !py)) {
      const q = py && text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < n && !text.startsWith(q, j) && (q.length === 3 || c === '`' || text[j] !== '\n')) j += text[j] === '\\' ? 2 : 1;
      if (j < n && text.startsWith(q, j)) {
        j += q.length;
        code += text.slice(i, j).replace(/\n/g, ' ');
        skel += q + '_'.repeat(j - i - 2 * q.length) + q;
        i = j;
      } else { code += c; skel += c; i++; }
    } else { code += c; skel += c; i++; }
  }
  return { code, skel };
}

const matchClose = (s, i, open, close) => {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return j;
  }
  return -1;
};

const CONTROL = /^(else\s+if|elif|if|unless|else|foreach|for|while|until|try|catch|except|rescue|finally|ensure|switch|match|with|do)\b\s*/;
const KIND = { 'else if': 'elif', elif: 'elif', if: 'if', unless: 'if', else: 'else', foreach: 'for', for: 'for', while: 'while', until: 'while', try: 'try', catch: 'catch', except: 'catch', rescue: 'catch', finally: 'finally', ensure: 'finally', switch: 'bad', match: 'bad', with: 'block', do: 'bad' };

// { k, head, rest } for a line that starts with a control keyword, else null. `rest` is a body written on the same line.
function control(t, k, py) {
  const m = CONTROL.exec(k);
  if (!m) return null;
  const kind = KIND[m[1].replace(/\s+/g, ' ')];
  let head = t.slice(m[0].length), rest = '';
  const paren = !py && k[m[0].length] === '(';
  if (paren) {
    const j = matchClose(k.slice(m[0].length), 0, '(', ')');
    if (j < 0) return { k: 'bad', head: '', rest: '' };
    rest = head.slice(j + 1).trim();
    head = head.slice(1, j);
  } else if (kind === 'else' || kind === 'try' || kind === 'finally') { rest = head; head = ''; }
  let init = '';
  if ((kind === 'if' || kind === 'elif') && !paren) {
    const semi = k.slice(m[0].length).lastIndexOf(';'); // Go: `if err := run(); err != nil`
    init = semi >= 0 ? norm(head.slice(0, semi)) : '';
    head = head.slice(semi + 1);
  }
  head = kind === 'block' ? '' : head.replace(/\s+/g, ' ').trim(); // `for (;;)` must keep its semicolons
  if (m[1] === 'unless' || m[1] === 'until') head = `not (${head})`;
  return init && kind === 'elif' ? { k: 'bad', head: '', rest: '' } : { k: kind, head, rest, init };
}

const FN_HEAD = /\b(?:function|func|fn|def|class|interface|enum|struct|namespace|impl|trait|module)\b|\)\s*(?::\s*[\w<>\[\]|,. ?]+|throws\s+[\w., ]+)?$/;
const isBlockHeader = h => h === '' || (CONTROL.test(h + ' ') && !/=\s*$/.test(h))
  || (FN_HEAD.test(h) && !/^return\b/.test(h) && !/=\s*(?:async\s+)?function\b/.test(h) && !/=>\s*$/.test(h));

const ASSIGN = /^((?:[A-Za-z_][\w<>,[\].?*&]*\s+){0,3}?)([A-Za-z_$][\w$.]*(?:\[[^\]]*\])?(?:\s*,\s*[A-Za-z_$][\w$.]*)*)\s*(:=|[-+*/%|&^]=|=)(?!=)\s*(.+)$/;
const NOT_TYPE = /^(?:return|throw|raise|await|yield|else|in|not|and|or|del|print|assert)$/;

function simple(t) {
  t = norm(t);
  let m;
  if ((m = /^return\b\s*(.*)$/.exec(t))) {
    const aw = /^await\s+(.*)$/.exec(m[1]);
    return aw ? { k: 'return', text: aw[1], awaited: true } : { k: 'return', text: m[1] };
  }
  if ((m = /^(throw|raise)\b\s*(.*)$/.exec(t))) return { k: 'throw', text: m[2], word: m[1] };
  if (/^(?:break|continue)\b/.test(t)) return { k: 'jump', text: t };
  if ((m = ASSIGN.exec(t)) && !m[1].trim().split(/\s+/).some(w => NOT_TYPE.test(w))) {
    if (ARROW.test(m[4]) && /^[A-Za-z_$][\w$]*$/.test(m[2])) return { k: 'fn', kind: 'fn', name: m[2], body: [] };
    const aw = /^await\s+(.*)$/.exec(m[4]);
    return aw ? { k: 'await', text: aw[1], into: m[2] } : { k: 'assign', target: m[2], op: m[3], text: m[4] };
  }
  if ((m = /^await\s+(.*)$/.exec(t))) return { k: 'await', text: m[1] };
  if (/^(?:new\s+)?[A-Za-z_$][\w$.?]*\s*\(/.test(t) && !CONTROL.test(t)) return { k: 'call', text: t };
  return { k: 'other', text: t };
}

// Flat token list: { t:'open', k, head, braceless } | { t:'close' } | { t:'stmt', node }
function braceTokens({ code, skel }) {
  const toks = [], n = skel.length;
  let start = 0, pd = 0, bad = false;
  const cut = (a, b) => {
    const s = skel.slice(a, b), l = s.length - s.trimStart().length, r = s.trimEnd().length;
    return { t: code.slice(a + l, a + r), k: skel.slice(a + l, a + r) };
  };
  const flush = end => {
    const { t, k } = cut(start, end);
    if (!t) return;
    const c = control(t, k, false);
    if (!c) return toks.push({ t: 'stmt', node: simple(t) });
    if (c.rest) toks.push({ t: 'open', ...c }, { t: 'stmt', node: simple(c.rest) }, { t: 'close' });
    else toks.push({ t: 'open', ...c, braceless: true });
  };
  const continues = i => {
    const cur = cut(start, i).k;
    if (/(?:[,=+\-*/%&|?:(]|=>)$/.test(cur)) return true;
    let j = i + 1;
    while (j < n && /\s/.test(skel[j])) j++;
    return j < n && /[.?:,=+\-*/%&|{\])]/.test(skel[j]) && !(skel[j] === '/' && skel[j + 1] === '/');
  };
  for (let i = 0; i < n; i++) {
    const c = skel[i];
    if (c === '(' || c === '[') pd++;
    else if (c === ')' || c === ']') pd = Math.max(0, pd - 1);
    else if (pd === 0) {
      if (c === ';' && !/^(?:if|for|else\s+if|switch)\b(?!\s*\()/.test(cut(start, i).k)) { flush(i); start = i + 1; } // a Go header may hold `;`
      else if (c === '}') { flush(i); toks.push({ t: 'close' }); start = i + 1; }
      else if (c === '{') {
        const h = cut(start, i);
        if (isBlockHeader(h.k)) {
          const ctl = control(h.t, h.k, false);
          toks.push({ t: 'open', ...(ctl || { k: 'block', head: h.t }) });
          start = i + 1;
        } else {
          const j = matchClose(skel, i, '{', '}');
          if (j < 0) { bad = true; break; }
          i = j;
        }
      } else if (c === '\n' && !continues(i)) { flush(i); start = i + 1; }
    }
  }
  if (!bad) flush(n);
  return bad ? null : toks;
}

const PY_HEAD = /^(?:async\s+)?(?:if|elif|else|for|while|try|except|finally|with|def|class|match|case)\b/;
function pyTokens({ code, skel }) {
  const toks = [], stack = [], L = code.split('\n'), S = skel.split('\n');
  const depth = s => { let d = 0; for (const c of s) d += '([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0; return d; };
  let base = -1;
  for (let i = 0; i < L.length; i++) {
    let t = L[i], k = S[i];
    if (!k.trim()) continue;
    while ((depth(k) > 0 || /\\\s*$/.test(k)) && i + 1 < L.length) { i++; t += ' ' + L[i].trim(); k += ' ' + S[i].trim(); }
    const ind = k.length - k.trimStart().length + 3 * (k.slice(0, k.length - k.trimStart().length).match(/\t/g) || []).length;
    if (base < 0) base = ind;
    if (ind < base) return null;
    while (stack.length && ind <= stack[stack.length - 1]) { stack.pop(); toks.push({ t: 'close' }); }
    t = t.trim().replace(/^async\s+(?=for|with|def)/, '');
    k = k.trim().replace(/^async\s+(?=for|with|def)/, '');
    if (!PY_HEAD.test(k)) { toks.push({ t: 'stmt', node: simple(t) }); continue; }
    let colon = -1, d = 0;
    for (let j = 0; j < k.length; j++) {
      if ('([{'.includes(k[j])) d++;
      else if (')]}'.includes(k[j])) d--;
      else if (k[j] === ':' && d === 0) { colon = j; break; }
    }
    if (colon < 0) return null;
    const pre = t.slice(0, colon), pk = k.slice(0, colon), post = t.slice(colon + 1).trim();
    const c = /^(?:def|class)\b/.test(pk) ? { k: 'block', head: pk } : /^case\b/.test(pk) ? { k: 'bad', head: '' } : control(pre, pk, true);
    if (!c) return null;
    toks.push({ t: 'open', ...c });
    if (post) toks.push({ t: 'stmt', node: simple(post) }, { t: 'close' });
    else stack.push(ind);
  }
  while (stack.length) { stack.pop(); toks.push({ t: 'close' }); }
  return toks;
}

// Tree of nodes: simple statements plus if / loop / try. Null when the structure is not clean.
function treeOf(toks) {
  let i = 0, bad = false;
  const seq = inBlock => {
    const out = [];
    while (i < toks.length) {
      if (toks[i].t === 'close') { if (inBlock) return out; bad = true; i++; continue; }
      const n = item();
      if (n && n.k === 'seq') out.push(...n.body); else if (n) out.push(n);
    }
    return out;
  };
  const bodyOf = open => {
    if (open.braceless) { const n = i < toks.length ? item() : (bad = true, null); return n ? (n.k === 'seq' ? n.body : [n]) : []; }
    const body = seq(true);
    if (toks[i]?.t === 'close') i++; else bad = true;
    return body;
  };
  const item = () => {
    const t = toks[i++];
    if (t.t === 'stmt') return t.node;
    if (t.k === 'block') return t.head ? { k: 'fn', ...defOf(t.head), body: bodyOf(t) } : { k: 'seq', body: bodyOf(t) };
    if (t.k === 'if') {
      const node = { k: 'if', branches: [{ cond: t.head, body: bodyOf(t) }], other: null };
      const first = t.init ? simple(t.init) : null;
      while (toks[i]?.t === 'open' && (toks[i].k === 'elif' || toks[i].k === 'else')) {
        const u = toks[i++], body = bodyOf(u);
        if (u.k === 'elif') node.branches.push({ cond: u.head, body }); else { node.other = body; break; }
      }
      return first ? { k: 'seq', body: [first, node] } : node;
    }
    if (t.k === 'for' || t.k === 'while') return { k: 'loop', mode: loopOf(t), body: bodyOf(t) };
    if (t.k === 'try') {
      const node = { k: 'try', body: bodyOf(t), handler: null, fin: null };
      while (toks[i]?.t === 'open' && (toks[i].k === 'catch' || toks[i].k === 'finally')) {
        const u = toks[i++], body = bodyOf(u);
        if (u.k === 'catch') node.handler = { name: (/([A-Za-z_$][\w$]*)\s*$/.exec(u.head) || [])[1] || '', body }; else node.fin = body;
      }
      return node;
    }
    bad = true; // a stray else/catch or a switch: the shape is not clear
    return null;
  };
  const nodes = seq(false);
  return bad || !nodes.length ? null : nodes;
}

// A function, method or class header: what it is called and whether it is a class-like container.
function defOf(h) {
  let m = /\btype\s+([\w$]+)\s+(?:struct|interface)\b/.exec(h) || /\b(?:class|interface|enum|struct|namespace|impl|trait|module)\s+([\w$.]+)/.exec(h);
  if (m) return { kind: 'class', name: m[1] };
  m = /\b(?:function|def|func|fn)\b\s*\*?\s*(?:\([^)]*\)\s*)?([\w$]+)/.exec(h) || /([\w$]+)\s*(?:<[^>]*>)?\(/.exec(h);
  return { kind: 'fn', name: m ? m[1] : '' };
}

const ARROW = /^(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::\s*[\w<>\[\]|., ]+)?=>|^(?:async\s+)?function\b/;

function loopOf(t) {
  const h = t.head;
  let m;
  if (t.k === 'while') return /^(?:true|1|True)$/.test(h) ? { mode: 'forever' } : { mode: 'while', cond: h };
  if (!h) return { mode: 'forever' };
  const parts = h.split(';');
  if (parts.length === 3) {
    if (!parts[1].trim()) return { mode: 'forever' };
    // "up to n times" only when it is exactly right: from 0, strictly below n, one step at a time
    const v = (/^\s*(?:(?:let|var|const|int|long|size_t|auto)\s+)?([\w$]+)\s*(?::=|=)\s*0\s*$/.exec(parts[0]) || [])[1];
    if (v && (m = /^\s*([\w$]+)\s*<(?!=)\s*(.+?)\s*$/.exec(parts[1])) && m[1] === v && new RegExp(`^\\s*(?:${v}\\s*\\+\\+|\\+\\+\\s*${v}|${v}\\s*\\+=\\s*1)\\s*$`).test(parts[2])) return { mode: 'count', v, n: m[2] };
    return { mode: 'while', cond: parts[1].trim() };
  }
  if ((m = /^(?:(?:const|let|var|final)\s+)?(\[[^\]]*\]|\{[^}]*\}|[\w$]+(?:\s*,\s*[\w$]+)*)\s+(?:of|in)\s+(.+)$/.exec(h)) || (m = /^(?:[\w$]+\s*,\s*)?([\w$]+)\s*:=\s*range\s+(.+)$/.exec(h)) || (m = /^(?:[\w<>[\]]+\s+)?([\w$]+)\s*:\s*(.+)$/.exec(h))) return { mode: 'each', v: m[1], xs: m[2] };
  return { mode: 'while', cond: h };
}

function parse(text, path) {
  const py = /\.py$/i.test(path || '');
  if (!py && !BRACE_FILE.test(path || '')) return null;
  const src = text.replace(/\r/g, '');
  if (!src.trim() || src.length > 40000 || src.split('\n').some(l => l.length > 400)) return null;
  const m = mask(src, py);
  const toks = py ? pyTokens(m) : braceTokens(m);
  return toks && treeOf(toks);
}

// ---- words ----

const human = s => norm(s).replace(/\?\./g, '.').replace(/!==?/g, '≠').replace(/===?/g, '=').replace(/>=/g, '≥').replace(/<=/g, '≤')
  .replace(/&&/g, ' and ').replace(/\|\|/g, ' or ').replace(/!(?=[\w$(])/g, 'not ').replace(/^\((.*)\)$/, '$1').replace(/\s+/g, ' ').trim();

const sqlOf = text => {
  for (const m of text.slice(0, 2000).matchAll(/(["'`])((?:\\.|(?!\1)[^\\])*)\1/g)) if (/^\s*(?:select|insert|update|delete|with|create|alter|drop)\b/i.test(m[2])) return norm(m[2]);
  return '';
};
const calleeOf = text => (/^(?:new\s+)?([\w$.?]+)\s*\(/.exec(norm(text)) || [])[1] || '';

const SIMPLE = new Set(['await', 'call', 'assign', 'return', 'throw', 'jump', 'other']);

function predOf(n) {
  const into = n.into ? `, storing the result in ${code(n.into)}` : '';
  const sql = n.k === 'await' || n.k === 'call' ? sqlOf(n.text) : '';
  const sqlWith = () => `${code(calleeOf(n.text) + '(…)', 40)} with the SQL ${code(sql, 60)}`;
  if (n.k === 'await') return `awaits ${sql ? sqlWith() : code(n.text)}${into}`;
  if (n.k === 'call') return `calls ${sql ? sqlWith() : code(n.text)}`;
  if (n.k === 'assign') {
    if (n.op === '+=') return `adds ${code(n.text)} to ${code(n.target)}`;
    if (n.op === '-=') return `subtracts ${code(n.text)} from ${code(n.target)}`;
    return n.op === '=' || n.op === ':=' ? `sets ${code(n.target)} to ${code(n.text)}` : `updates ${code(n.target)} with ${code(n.op + ' ' + n.text)}`;
  }
  if (n.k === 'return') return n.awaited ? `awaits ${code(n.text)} and returns the result` : n.text ? `returns ${code(n.text)}` : 'returns nothing';
  if (n.k === 'throw') return `${n.word === 'raise' ? 'raises' : 'throws'} ${code(n.text)}`;
  if (n.k === 'jump') return /^continue/.test(n.text) ? 'skips to the next iteration' : 'leaves the loop';
  if (n.k === 'if') return `checks ${code(n.branches[0].cond)}`;
  if (n.k === 'loop') return 'loops';
  if (n.k === 'try') return 'tries a block of code';
  return '';
}

const list = (a, glue = ' and ') => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + glue + a[a.length - 1];
const preds = body => {
  const p = body.map(predOf).filter(Boolean);
  return p.length ? list(p.slice(0, 3)) : 'runs the lines under it';
};
const ends = body => body.length > 0 && ['return', 'throw'].includes(body[body.length - 1].k);

// Up to three sentences saying, in order, what the lines do.
function narrate(nodes, opening = 'It') {
  const out = [], many = nodes.filter(n => n.k === 'fn').length > 1;
  let run = [], guard = false, each = false, loopMode = null;
  const lead = () => {
    const l = each ? 'Each time it' : guard ? 'Otherwise it' : out.length ? 'Then it' : opening;
    each = false; guard = false;
    return l;
  };
  const flush = () => { if (run.length) out.push(`${lead()} ${list(run, ', then ')}.`); run = []; };
  const walk = seq => {
    for (const n of seq) {
      if (out.length >= 3) return;
      if (SIMPLE.has(n.k)) { const p = predOf(n); if (p) run.push(p); if (run.length === 3) flush(); continue; }
      flush();
      if (n.k === 'fn') {
        // A definition does not run: say what it does when called.
        const name = n.name ? code(n.name) : 'a function';
        if (n.kind === 'class') {
          const ms = n.body.filter(b => b.k === 'fn' && b.name).map(b => code(b.name)).slice(0, 3);
          out.push(`Defines class ${name}${ms.length ? ` with ${list(ms)}` : ''}.`);
        } else {
          const sub = n.body.length ? narrate(n.body, 'When called, it') : [];
          if (many) out.push(`Defines ${name}.${sub[0] ? ' ' + sub[0] : ''}`); else out.push(`Defines ${name}.`, ...sub.slice(0, 2));
        }
      } else if (n.k === 'if') {
        let s = `If ${code(n.branches[0].cond)}, it ${preds(n.branches[0].body)}`;
        for (const b of n.branches.slice(1)) s += `; if ${code(b.cond)}, it ${preds(b.body)}`;
        if (n.other) s += `; otherwise it ${preds(n.other)}`;
        out.push(s + '.');
        guard = !n.other && n.branches.every(b => ends(b.body));
        const rest = n.branches.flatMap(b => b.body).concat(n.other || []);
        if (rest.some(r => !SIMPLE.has(r.k))) out.push('It has more checks inside.');
      } else if (n.k === 'loop') {
        const m = n.mode, hasTry = n.body.some(b => b.k === 'try');
        out.push(m.mode === 'count' ? `${lead()} ${hasTry ? 'tries' : 'repeats'} up to ${code(m.n)} times.`
          : m.mode === 'each' ? `${lead()} goes through each ${code(m.v)} in ${code(m.xs)}.`
          : m.mode === 'forever' ? `${lead()} repeats until something inside stops it.` : `${lead()} repeats while ${code(m.cond)}.`);
        const saved = loopMode;
        loopMode = m; each = true;
        walk(n.body); flush();
        each = false; loopMode = saved;
      } else if (n.k === 'try') {
        walk(n.body); flush();
        if (n.handler) {
          const h = n.handler.body, one = h.length === 1 && h[0].k === 'if' && !h[0].other && h[0].branches.length === 1 && ends(h[0].branches[0].body) ? h[0] : null;
          const lastTry = one && loopMode?.mode === 'count' && new RegExp(`\\b${loopMode.v.replace(/\$/g, '\\$')}\\b`).test(one.branches[0].cond) && one.branches[0].cond.includes(loopMode.n.split(/\s/)[0]);
          const t = one && one.branches[0].body[0];
          const again = t && t.k === 'throw' && t.text === n.handler.name;
          if (!h.length) out.push('If that fails, it ignores the error.');
          else if (lastTry) out.push(`If the last try fails, it ${again ? 'throws the error again' : preds(one.branches[0].body)}.`);
          else if (one) out.push(`If that fails and ${code(one.branches[0].cond)}, it ${preds(one.branches[0].body)}.`);
          else out.push(`If that fails, it ${preds(h)}.`);
        }
        if (n.fin) { out.push(`Finally it ${preds(n.fin)}.`); }
      }
    }
  };
  walk(nodes);
  flush();
  return out.slice(0, 3);
}

// ---- old versus new ----

function units(nodes, out = [], d = 0) {
  for (const n of nodes) {
    if (n.k === 'if') { n.branches.forEach(b => { out.push({ k: 'if', text: b.cond, d }); units(b.body, out, d + 1); }); if (n.other) units(n.other, out, d + 1); }
    else if (n.k === 'loop') { out.push({ k: 'loop', text: n.mode.cond || n.mode.n || n.mode.xs || 'forever', d }); units(n.body, out, d + 1); }
    else if (n.k === 'fn') { out.push({ k: 'fn', text: n.name || 'a function', d }); units(n.body, out, d + 1); }
    else if (n.k === 'try') { out.push({ k: 'try', text: '', d }); units(n.body, out, d + 1); if (n.handler) units(n.handler.body, out, d + 1); if (n.fin) units(n.fin, out, d + 1); }
    else if (n.k !== 'other') out.push({ k: n.k, text: n.k === 'assign' ? `${n.target} ${n.op} ${n.text}` : n.text, target: n.target, value: n.text, d });
  }
  return out;
}

const KIND_WORD = { if: 'a check on', return: 'a return of', throw: 'a throw of', await: 'an await of', call: 'a call to', assign: 'the assignment', loop: 'a loop over', jump: '' };

function sqlDiff(o, n) {
  const so = sqlOf(o), sn = sqlOf(n);
  if (!so || !sn) return '';
  const ph = /\$\d+|\?|%s|:\w+/.exec(so), interp = /\$\{[^}]+\}/.exec(sn);
  if (ph && interp && !/\$\d+|%s/.test(sn)) return `The old call kept the SQL text fixed and passed the value separately for ${code(ph[0])}. The new lines put ${code(interp[0])} inside the SQL text itself.`;
  const ph2 = /\$\d+|\?|%s|:\w+/.exec(sn), interp2 = /\$\{[^}]+\}/.exec(so);
  if (ph2 && interp2 && !/\$\{/.test(sn)) return `The old SQL text had ${code(interp2[0])} inside it. The new lines pass the value separately for ${code(ph2[0])}.`;
  return '';
}

// Units present on one side only, matching duplicates one for one.
const without = (xs, ys) => {
  const left = new Map();
  for (const u of ys) { const k = u.k + '|' + norm(u.text); left.set(k, (left.get(k) || 0) + 1); }
  return xs.filter(u => { const k = u.k + '|' + norm(u.text), c = left.get(k) || 0; if (c > 0) left.set(k, c - 1); return !c; });
};

function differences(oldNodes, newNodes) {
  const a = units(oldNodes), b = units(newNodes), rem = without(a, b), add = without(b, a);
  const same = a.length === b.length && a.every((u, i) => u.k === b[i].k && u.d === b[i].d && norm(u.text) === norm(b[i].text));
  if (same && a.length) return ['The same statements appear before and after, in the same order and nesting; only how they are written changes.'];
  const out = [], used = new Set();
  for (const u of add.filter(u => u.k === 'fn' && a.length)) { used.add(u); out.push(`The new lines add a definition of ${code(u.text)}.`); }
  for (const u of rem.filter(u => u.k === 'fn' && b.length)) { used.add(u); out.push(`The new lines no longer define ${code(u.text)}.`); }
  for (const k of ['if', 'return', 'throw', 'await', 'call', 'assign', 'loop']) {
    const r = rem.filter(u => u.k === k), x = add.filter(u => u.k === k);
    for (let i = 0; i < Math.min(r.length, x.length); i++) {
      used.add(r[i]); used.add(x[i]);
      const [p, q] = [r[i], x[i]];
      out.push(k === 'if' ? `The check ${code(p.text)} is now ${code(q.text)}.`
        : k === 'return' ? `A return changes from ${code(p.text || 'nothing')} to ${code(q.text || 'nothing')}.`
        : k === 'assign' && p.target === q.target ? `${code(q.target)} is now set to ${code(q.value)} instead of ${code(p.value)}.`
        : `${{ await: 'An await', throw: 'A throw', loop: 'A loop', assign: 'An assignment', call: 'A call' }[k]} changes from ${code(p.text)} to ${code(q.text)}.`);
    }
  }
  if (a.length && b.length) {
    for (const u of add.filter(u => !used.has(u) && KIND_WORD[u.k])) out.push(`The new lines add ${KIND_WORD[u.k]} ${code(u.text)}.`);
    for (const u of rem.filter(u => !used.has(u) && KIND_WORD[u.k])) out.push(`The new lines no longer have ${KIND_WORD[u.k]} ${code(u.text)}.`);
  }
  return out;
}

// ---- diagrams ----

const stepLabel = n => n.k === 'await' ? `Await ${n.text}` : n.k === 'call' ? `Call ${n.text}` : `Set ${n.target} ${n.op === ':=' ? '=' : n.op} ${n.text}`;
const loopLabel = m => m.mode === 'forever' ? 'Repeat until stopped?' : m.mode === 'count' ? `Repeat up to ${human(m.n)} times?` : m.mode === 'each' ? `Another ${m.v} in ${human(m.xs)}?` : `While ${human(m.cond)}?`;

// Flow from the tree. `level` drops the least interesting statements until the picture fits.
function flowOf(nodes, level) {
  const ns = [], es = [];
  let bad = false;
  const link = (from, to) => from.forEach(p => { if (p.id && !es.some(e => e.from === p.id && e.to === to && e.label === (p.label || ''))) es.push({ from: p.id, to, label: p.label || '' }); });
  const add = (label, kind, from) => { const id = 'n' + ns.length; ns.push({ id, label: label.endsWith('?') ? clip(human(label.slice(0, -1)), 43) + '?' : clip(human(label) || '…', 44), kind }); link(from, id); return id; };
  const keep = n => n.k === 'await' || (level < 2 && n.k === 'call') || (level < 1 && n.k === 'assign');
  const run = (seq, from, tryAt) => {
    for (const n of seq) {
      if (!from.length || ns.length > 12) break; // too big to draw anyway
      if (n.k === 'jump') { bad = true; break; }
      if (n.k === 'return' || n.k === 'throw') {
        if (n.awaited) from = [{ id: add(ns.length === tryAt ? `Try ${n.text}` : `Await ${n.text}`, 'step', from) }];
        from = (add(n.awaited ? 'Return the result' : `${n.k === 'return' ? 'Return' : n.word === 'raise' ? 'Raise' : 'Throw'} ${n.text}`.trim(), 'end', from), []);
      } else if (n.k === 'if') {
        let prev = null;
        const outs = [];
        n.branches.forEach((b, i) => {
          const d = add(b.cond + '?', 'decision', prev ? [{ id: prev, label: 'no' }] : from);
          prev = d;
          outs.push(...run(b.body, [{ id: d, label: 'yes' }]));
        });
        outs.push(...(n.other ? run(n.other, [{ id: prev, label: 'no' }]) : [{ id: prev, label: 'no' }]));
        from = outs;
      } else if (n.k === 'loop') {
        const d = add(loopLabel(n.mode), 'decision', from);
        const outs = run(n.body, [{ id: d, label: 'yes' }]);
        outs.forEach(o => link([{ id: o.id, label: o.label || 'next' }], d));
        from = [{ id: d, label: 'done' }];
      } else if (n.k === 'try') {
        const first = ns.length, body = run(n.body, from, first);
        let outs = body;
        if (n.handler && ns[first]) outs = body.concat(run(n.handler.body, [{ id: ns[first].id, label: 'error' }]));
        if (n.fin) outs = run(n.fin, outs.length ? outs : from);
        from = outs;
      } else if (keep(n)) from = [{ id: add(ns.length === tryAt && ['await', 'call'].includes(n.k) ? `Try ${n.text}` : stepLabel(n), 'step', from) }];
    }
    return from;
  };
  run(nodes, [{ id: null }]);
  return bad ? null : { nodes: ns, edges: es };
}

// What to draw: loose lines, or the body of the one function the hunk defines. Mixed hunks have no single flow.
function subjectOf(tree) {
  const fns = tree.filter(n => n.k === 'fn');
  if (!fns.length) return { nodes: tree, title: 'How the new lines run' };
  const f = fns[0];
  if (fns.length === 1 && tree.length === 1 && f.kind === 'fn' && f.body.length) return { nodes: f.body, title: `What ${f.name || 'it'} does when called`, who: f.name };
  return null;
}

function flowDiagram(nodes, title) {
  for (let level = 0; level < 3; level++) {
    const f = flowOf(nodes, level);
    if (f && f.nodes.length >= 3 && f.nodes.length <= 9 && f.edges.length <= 16) return readDiagram({ type: 'flow', title, ...f });
    if (f && f.nodes.length < 3) return null;
  }
  return null;
}

// Straight-line calls on other objects read best as a sequence; SQL is shown as a trip to the database.
function sequenceDiagram(nodes, symbol) {
  const all = units(nodes).filter(u => ['await', 'call', 'assign', 'return'].includes(u.k));
  const calls = [];
  for (const u of all) {
    const m = /^(?:await\s+)?(?:new\s+)?(?:this\.)?([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/.exec(norm(u.k === 'assign' ? u.text : u.text));
    if (m && !GLOBALS.has(m[1])) calls.push({ recv: m[1], method: m[2], sql: sqlOf(u.text), text: norm(u.text) });
  }
  const caller = clip((symbol || '').split('.').pop() || 'This code', 24);
  const sql = calls.filter(c => c.sql);
  if (sql.length) {
    const recvs = [...new Set(sql.map(c => c.recv))].slice(0, 3);
    const messages = [];
    for (const c of sql.filter(c => recvs.includes(c.recv)).slice(0, 4)) {
      messages.push({ from: caller, to: c.recv, text: `${c.method} ${c.sql.replace(/\$\{([^}]*)\}/g, '‹$1›')}` }, { from: c.recv, to: caller, text: 'rows', reply: true });
    }
    return readDiagram({ type: 'sequence', title: 'Trip to the database', actors: [caller, ...recvs], messages });
  }
  const recvs = [...new Set(calls.map(c => c.recv))];
  if (recvs.length < 2 || recvs.length > 4 || nodes.some(n => !SIMPLE.has(n.k))) return null;
  return readDiagram({ type: 'sequence', title: 'Who gets called', actors: [caller, ...recvs], messages: calls.slice(0, 8).map(c => ({ from: caller, to: c.recv, text: `${c.method}(${clip(norm((/\((.*)\)/.exec(c.text) || [, ''])[1]), 20)})` })) });
}

function changeDiagram(file, found) {
  const one = found[0], dep = one.type === 'dependency';
  if (found.length === 1) {
    const [from, to] = one.change === 'added' ? ['not declared', `${one.key} ${one.after || ''}`.trim()] : one.change === 'removed' ? [`${one.key} ${one.before || ''}`.trim(), 'removed'] : [one.before || 'unset', one.after || 'unset'];
    return readDiagram({ type: 'state', title: one.key, states: [from, to], transitions: [{ from, to, label: one.change }] });
  }
  return readDiagram({
    type: 'mindmap', title: dep ? 'Dependency changes' : 'Config changes', root: base(file),
    branches: found.slice(0, 5).map(f => ({ label: f.key, children: f.change === 'modified' ? [`was ${f.before}`, `now ${f.after}`] : f.change === 'added' ? [`added ${f.after || ''}`.trim()] : ['removed'] })),
  });
}

function declsDiagram(file, names, text, title) {
  const esc = s => s.replace(/[$]/g, '\\$&');
  const branches = names.slice(0, 5).map(name => {
    const m = new RegExp(`${esc(name)}\\s*(?:=\\s*(?:async\\s*)?)?\\(([^)]*)\\)`).exec(text);
    return { label: name, children: m ? m[1].split(',').map(p => p.split(/[=:]/)[0].trim()).filter(Boolean).slice(0, 4) : [] };
  });
  return readDiagram({ type: 'mindmap', title, root: base(file), branches });
}

// ---- sections ----

const REL = {
  definition: s => `defines ${code(s)}, which this edit uses`,
  reference: s => `uses ${code(s)}, which this edit changes`,
  test: s => `tests ${code(s)}`,
  import: () => 'imports this file or is imported by it',
  config: s => `shares the config key ${code(s)}`,
  filename: () => 'is the matching test or source file by name',
};

// Other edits in this review that use, define or test this one. A sibling hunk of the same symbol in the same file is not a user of it.
function whoNotices(related, path, symbol) {
  const items = (related?.items || []).filter(i => !(i.relation === 'reference' && symbol && i.symbol === symbol && i.label.startsWith(base(path) + ':')));
  if (!items.length) return '';
  const shown = items.slice(0, 3).map(i => `${code(i.label)} ${(REL[i.relation] || (() => 'is related'))(i.symbol)}`);
  return `Also in this review: ${shown.join('; ')}${items.length > 3 ? `; and ${items.length - 3} more` : ''}.${related.testsInDiff && items.some(i => i.relation === 'test') ? ' A related test changes in this review.' : ''}`;
}

const GENERIC_CHECK = /^(?:Compare the removed and added lines|Read the added lines in context|Check callers of the surrounding code|Check what calls or depends|Check nothing else still depends|Confirm the removal)/;
function worthChecking(risks, checks, extra, noTest) {
  const r = (risks || [])[0], first = extra || r?.verify || (checks || []).find(c => !GENERIC_CHECK.test(c));
  const gap = noTest ? ' No related test is in this review.' : '';
  if (r && !extra) return `Top risk: ${r.label}. ${r.why}${first ? ` First check: ${first}` : ''}${gap}`;
  return first ? `First check: ${first}${r ? ` Also flagged: ${r.label}.` : ''}${gap}` : gap.trim();
}

// What the new lines do, what changed, who else is affected, what to check. Sections that would only repeat something are dropped.
function localExplanation({ kind, path, symbol, hunk, analysis, related, risks, checks }) {
  const h = { oldText: hunk?.oldText || '', newText: hunk?.newText || '' };
  const a = analysis || {};
  const findings = a.findings || [], declared = a.declared || { added: [], removed: [] };
  const cat = categorize(path), sections = [], file = base(path);
  const created = kind === 'created' || (h.oldText === '' && kind !== 'modified' && kind !== 'deleted'), deleted = kind === 'deleted';
  const cfg = findings.filter(f => f.type === 'dependency' || f.type === 'config');
  const add = (title, text) => { if (text) sections.push({ title, text }); };
  let diagram = null, steps = [], unchanged = false; // unchanged: a pure rewrite, so line-based risk prompts would be wrong

  const tree = !cfg.length && cat !== 'docs' && !deleted ? parse(h.newText, path) : null;
  const oldTree = tree && h.oldText && kind !== 'created' ? parse(h.oldText, path) : null;
  const said = tree ? narrate(tree) : [];
  const subject = tree && subjectOf(tree);

  if (cfg.length) {
    if (cfg[0].type === 'config') add('What it does now', [...new Set(cfg.map(f => f.behavior).filter(Boolean))].slice(0, 2).join(' '));
    add('What is different', cfg.slice(0, 3).map(f => f.what).join(' '));
    diagram = changeDiagram(path, cfg);
  } else if (created || deleted) {
    const names = deleted ? declared.removed : declared.added, n = lineList(deleted ? h.oldText : h.newText).length;
    const list = names.slice(0, 5).map(x => code(x, 40)).join(', ');
    // For a large JS module the exported names are a better summary than its first private helpers.
    const exported = !deleted && !tree && /\.[cm]?js$/.test(path) && /^module\.exports\s*=\s*\{\s*([\w$]+(?:\s*,\s*[\w$]+)*)\s*,?\s*\}\s*;?\s*$/.exec(h.newText.trimEnd().split('\n').at(-1));
    if (exported) {
      const api = exported[1].split(',').map(name => name.trim()).filter(Boolean);
      add('Module exports', `${code(file)} exposes ${api.slice(0, 5).map(name => code(name)).join(', ')}${api.length > 5 ? ` and ${api.length - 5} more` : ''}.`);
    } else if (deleted) add('What is removed', `The file had ${plural(n, 'line')}${list ? ` and declared ${list}` : ''}. None of it is left in this file.`);
    else if (tree?.some(x => x.k === 'fn')) add('What it does now', `The new file has ${plural(n, 'line')}. ${said.join(' ')}`);
    else add('What it does now', `The new file has ${plural(n, 'line')}${list ? ` and declares ${list}` : ''}.${said.length ? ' ' + said.slice(0, 2).join(' ') : ''}`);
    if (!exported && names.length > 1) diagram = declsDiagram(file, names, deleted ? h.oldText : h.newText, deleted ? 'What is removed' : 'What the file declares');
    if (!diagram && subject) diagram = sequenceDiagram(subject.nodes, subject.who || symbol) || flowDiagram(subject.nodes, subject.title);
  } else {
    if (said.length) add('What it does now', said.join(' '));
    else if (findings.length) add('What it does now', [a.what, a.behavior].filter(Boolean).join(' '));
    const diffs = tree && oldTree ? differences(oldTree, tree) : [];
    const sql = sqlDiff(h.oldText, h.newText);
    unchanged = diffs.length === 1 && diffs[0].startsWith('The same statements');
    const beh = a.behavior && !unchanged && findings.find(f => f.behavior)?.type !== 'return' ? [a.behavior] : [];
    const parts = sql ? [sql] : [...diffs.slice(0, beh.length ? 2 : 3), ...beh];
    if (!parts.length && findings.length && said.length) parts.push(a.what);
    if (!parts.length && h.oldText === '' && h.newText) parts.push(`The hunk only adds ${plural(lineList(h.newText).length, 'line')}; no existing line is removed.`);
    if (!parts.length && h.newText === '' && h.oldText) parts.push(`The hunk only removes ${plural(lineList(h.oldText).length, 'line')}; nothing is added in their place.`);
    if (!parts.length && a.what) parts.push(a.what);
    add('What is different', parts.join(' '));
    if (subject) diagram = sequenceDiagram(subject.nodes, subject.who || symbol) || flowDiagram(subject.nodes, subject.title);
  }
  if (subject) {
    const top = subject.nodes.map(n => n.k === 'if' ? human(n.branches[0].cond) + '?' : n.k === 'loop' ? loopLabel(n.mode) : n.k === 'try' ? 'Try the block' : n.k === 'return' ? `Return ${n.text}`.trim() : n.k === 'throw' ? `Throw ${n.text}` : n.k === 'other' || n.k === 'jump' ? '' : stepLabel(n)).filter(Boolean);
    if (top.length > 1) steps = top.slice(0, 5).map(s => clip(s, 48));
  }
  add('Who notices', whoNotices(related, path, symbol));
  const interp = /\$\{[^}]+\}/.exec(sqlOf(h.newText));
  const extra = interp && !sqlOf(h.oldText).includes('${') ? `Can ${code(interp[0])} ever hold text a caller controls? If so, pass it as a query parameter instead.` : '';
  const noTest = cat === 'source' && !related?.testsInDiff;
  add('Worth checking', worthChecking(unchanged ? [] : risks, unchanged ? [] : checks || a.checks, extra, noTest));
  if (sections.length < 2 && (checks || a.checks || [])[0]) add('Worth checking', `First check: ${(checks || a.checks)[0]}`);
  return { sections: sections.slice(0, 4), steps, diagram };
}

module.exports = { localExplanation };
