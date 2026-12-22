'use strict';
// Lightweight local symbol extraction and hunk-to-symbol mapping.
// Uses VS Code DocumentSymbols when available, with a zero-dependency regex fallback.

const { hunkKeys } = require('./diff');

const PATTERNS = [
  // JS / TS functions, classes, methods, arrow consts
  { re: /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, kind: 'fn' },
  { re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'fn' },
  { re: /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, kind: 'type' },
  // Python
  { re: /^\s*(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/, kind: 'fn' },
  // Go / Rust
  { re: /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][\w]*)\s*\(/, kind: 'fn' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][\w]*)/, kind: 'fn' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|impl)\s+([A-Za-z_][\w]*)/, kind: 'type' },
  // SQL
  { re: /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_."`[\]]+)/i, kind: 'sql' },
  // Markdown headings
  { re: /^#{1,4}\s+(.+?)\s*$/, kind: 'section' },
  // Class methods (JS/TS/Java/C#)
  { re: /^\s*(?:(?:public|private|protected|static|readonly|override|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\([^;{}]*\)\s*(?::\s*[^={]+)?\{/, kind: 'method' },
];

const IGNORE_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'function', 'else']);

// Flatten VS Code DocumentSymbol[] into [{ name, start, end }].
function flattenSymbols(docSymbols, prefix = '') {
  const out = [];
  if (!Array.isArray(docSymbols)) return out;
  for (const s of docSymbols) {
    if (!s || !s.range || !s.name) continue;
    const name = prefix ? `${prefix}.${s.name}` : s.name;
    out.push({ name, start: s.range.start.line, end: s.range.end.line });
    if (Array.isArray(s.children) && s.children.length) {
      out.push(...flattenSymbols(s.children, name));
    }
  }
  return out;
}

// Fast regex scan of file lines to infer enclosing symbol declarations with indentation scoping.
function scanSymbols(text) {
  if (!text) return [];
  const lines = text.split('\n');
  const found = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > 240) continue;
    for (const p of PATTERNS) {
      const m = p.re.exec(line);
      if (!m) continue;
      const name = m[1].trim();
      if (p.kind === 'method' && IGNORE_METHOD.has(name)) continue;
      const indent = (line.match(/^\s*/) || [''])[0].length;
      found.push({ name, kind: p.kind, line: i, indent });
      break;
    }
  }
  return found;
}

function findEnclosingRegex(scanned, line) {
  let best = null;
  let container = null;
  for (const s of scanned) {
    if (s.line > line) break;
    if (s.kind === 'class' && s.indent === 0) container = s;
    best = s;
  }
  if (!best) return '';
  if (container && best !== container && best.indent > container.indent && (best.kind === 'method' || best.kind === 'fn')) {
    return `${container.name}.${best.name}`;
  }
  return best.name;
}

function findEnclosingDocSymbol(flat, start, end) {
  let best = null;
  for (const s of flat) {
    if (s.start <= start && s.end >= Math.max(start, end - 1)) {
      if (!best || (s.end - s.start) <= (best.end - best.start)) best = s;
    }
  }
  if (best) return best.name;
  // Fall back to a symbol that starts inside the hunk (newly added function/class)
  const inside = flat.find(s => s.start >= start && s.start < Math.max(start + 1, end));
  return inside ? inside.name : '';
}

function hunkPreview(h) {
  const pick = text => {
    if (!text) return '';
    for (const l of text.split('\n')) {
      const t = l.trim();
      if (t) return t.slice(0, 72);
    }
    return '';
  };
  return pick(h.newText) || pick(h.oldText);
}

// Enrich each hunk with { index, symbol, lineStart, lineEnd, added, removed, preview }.
function annotateHunks(hunks, text, docSymbols = null, kind = 'modified') {
  const flat = docSymbols && docSymbols.length ? flattenSymbols(docSymbols) : null;
  const scanned = flat ? null : scanSymbols(text || '');
  const lineCount = s => s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0);

  const keys = hunkKeys(hunks);

  return hunks.map((h, index) => {
    const start = kind === 'deleted' ? h.oldStart : h.newStart;
    const end = kind === 'deleted' ? h.oldEnd : h.newEnd;
    let symbol = '';
    if (flat) symbol = findEnclosingDocSymbol(flat, start, end);
    else if (scanned && scanned.length) {
      // Check if hunk itself defines a new symbol first
      const inside = scanned.find(s => s.line >= start && s.line < Math.max(start + 1, end));
      symbol = inside ? inside.name : findEnclosingRegex(scanned, start);
    }
    return {
      index,
      symbol,
      lineStart: h.newStart,
      lineEnd: Math.max(h.newStart, h.newEnd - 1),
      oldStart: h.oldStart,
      oldEnd: h.oldEnd,
      added: lineCount(h.newText),
      removed: lineCount(h.oldText),
      preview: hunkPreview(h),
      key: keys[index],
    };
  });
}

module.exports = { flattenSymbols, scanSymbols, annotateHunks, hunkPreview };
