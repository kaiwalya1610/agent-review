'use strict';
// Result files (backtest outputs and the like) read, profiled and compared by plain code,
// so the storyteller explains computed facts and never guesses what changed.
const fs = require('fs/promises');
const { statSync, readdirSync } = require('fs');
const os = require('os');
const path = require('path');
const { redactText, SECRET_FILE } = require('../walkthrough/agent');
const { isSafeRel, isWithinRoot, normRel } = require('../walkthrough/evidence');

const LIMITS = { bytes: 20 << 20, depth: 3, datasets: 12, rows: 600, arrays: 4, values: 200, textLines: 60, lineChars: 400, numbers: 60, examples: 5, mentions: 8 };
const KINDS = { csv: 'csv', tsv: 'tsv', json: 'json', jsonl: 'jsonl', ndjson: 'jsonl', txt: 'text', log: 'text', md: 'text' };

const extOf = file => path.extname(file).slice(1).toLowerCase();
const isData = file => Object.hasOwn(KINDS, extOf(file));
const isScalar = v => v === null || typeof v !== 'object';
const isPlain = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isFlat = v => isPlain(v) && Object.values(v).every(isScalar);
const isRecords = v => Array.isArray(v) && v.length > 0 && v.every(isFlat) && v.some(o => Object.keys(o).length);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---- finding files ----

// Every file under a folder, sorted by relative path. Links are reported, never followed.
function walk(dir, rel = '', depth = 0) {
  let entries;
  try { entries = readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return []; }
  const found = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) { if (depth < LIMITS.depth) found.push(...walk(dir, child, depth + 1)); }
    else found.push({ rel: child, why: e.isFile() ? '' : 'a link or special file' });
  }
  return depth ? found : found.sort((a, b) => byText(a.rel, b.rel));
}

// With two folders, files present in both come first and the runs alternate, so the cap cuts both evenly.
function alternate(a, b) {
  const inB = new Map(b.map(f => [f.rel, f]));
  const pairs = a.filter(f => inB.has(f.rel));
  const paired = new Set(pairs.map(f => f.rel));
  const restA = a.filter(f => !paired.has(f.rel)), restB = b.filter(f => !paired.has(f.rel));
  const out = pairs.flatMap(f => [f, inB.get(f.rel)]);
  for (let i = 0; i < Math.max(restA.length, restB.length); i++) out.push(...[restA[i], restB[i]].filter(Boolean));
  return out;
}

function gather(paths) {
  const singles = [], folders = [];
  for (const picked of paths) {
    const abs = path.resolve(picked);
    let st;
    try { st = statSync(abs); } catch { singles.push({ file: abs, root: path.dirname(abs), rel: path.basename(abs), depth: 1, why: 'not found or not readable' }); continue; }
    if (!st.isDirectory()) singles.push({ file: abs, root: path.dirname(abs), rel: path.basename(abs), depth: 1 });
    else folders.push(walk(abs).map(f => ({ file: path.join(abs, f.rel), root: abs, rel: f.rel, depth: f.rel.split('/').length + 1, why: f.why })));
  }
  const data = folders.map(list => list.filter(f => !f.why && isData(f.file)));
  const ordered = folders.length === 2 ? alternate(...data) : data.flat();
  const rest = folders.flat().filter(f => f.why || !isData(f.file));
  const unique = [...new Map([...singles, ...ordered, ...rest].map(f => [f.file, f])).values()];
  nameFiles(unique);
  return unique;
}

// Short labels; files that would share one get parent folders until they differ.
function nameFiles(items) {
  const label = f => f.file.split(path.sep).slice(-f.depth).join('/');
  for (let again = true; again;) {
    again = false;
    const seen = new Map();
    for (const f of items) seen.set(label(f), [...(seen.get(label(f)) || []), f]);
    for (const group of seen.values()) {
      if (group.length < 2) continue;
      for (const f of group) if (f.depth < f.file.split(path.sep).length - 1) { f.depth++; again = true; }
    }
  }
  for (const f of items) f.name = label(f);
}

// ---- cells and columns ----

const NUMBER = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%?$/;
const ISO = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
const SLASH = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?$/;
const TIME_NAME = /(^|[_\s.])(time|timestamp|ts|date|datetime)$/i;

const isEmpty = v => v === null || v === undefined || (typeof v === 'string' && /^\s*(nan)?\s*$/i.test(v));

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v + 0 : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!NUMBER.test(s)) return null;
  const n = Number(s.replace(/[,%]/g, ''));
  return Number.isFinite(n) ? n + 0 : null; // + 0 turns -0 into 0
}

// Milliseconds, or null. A time without a zone is read as UTC so the answer does not depend on this machine.
function toTime(v, dayFirst) {
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  const s = String(v).trim();
  let m = ISO.exec(s), y, mo, d;
  if (m) [, y, mo, d] = m;
  else {
    m = SLASH.exec(s);
    if (!m) return null;
    y = m[3];
    [mo, d] = dayFirst ? [m[2], m[1]] : [m[1], m[2]];
  }
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return null;
  let t = Date.UTC(+y, mo - 1, +d, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) + Math.floor(Number(m[7] || 0) * 1000);
  const zone = m[8];
  if (zone && zone !== 'Z') t -= (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3).replace(':', ''))) * 60_000;
  return t;
}

function slashOrder(values) {
  let dmy = false, mdy = false;
  for (const v of values) {
    const m = typeof v === 'string' && SLASH.exec(v.trim());
    if (!m) continue;
    if (+m[1] > 12) dmy = true;
    if (+m[2] > 12) mdy = true;
  }
  return dmy && !mdy ? 'dmy' : mdy && !dmy ? 'mdy' : null;
}
const isEpoch = n => (n >= 1e8 && n < 5e9) || (n >= 1e11 && n < 5e12);

// Raw cells of one column become typed cells plus the column's facts.
function readColumn(name, raw, forceDayFirst) {
  let filled = 0, numbers = 0, dates = 0, percent = false;
  const dateOrder = forceDayFirst === undefined ? slashOrder(raw) : (forceDayFirst ? 'dmy' : 'mdy');
  const dayFirst = dateOrder === 'dmy';
  const nums = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    nums[i] = null;
    if (isEmpty(v)) continue;
    filled++;
    nums[i] = toNumber(v);
    if (nums[i] !== null) { numbers++; if (typeof v === 'string' && v.trim().endsWith('%')) percent = true; }
    else if (typeof v === 'string' && toTime(v, dayFirst) !== null) dates++;
  }
  const column = { name, type: 'text', empty: 0 };
  let cells, times = null;
  if (filled && numbers >= filled * 0.9) {
    cells = nums.map((n, i) => (n !== null ? n : isEmpty(raw[i]) ? null : String(raw[i]).trim()));
    column.type = 'number';
    if (percent) column.unit = '%';
    if (TIME_NAME.test(name) && nums.every(n => n === null || isEpoch(n))) { column.type = 'date'; times = nums.map(n => (n === null ? null : toTime(n))); }
  } else if (filled && dates >= filled * 0.9) {
    column.type = 'date';
    times = raw.map(v => (typeof v === 'string' ? toTime(v, dayFirst) : null));
    // 03/02/2024 is written out as 2024-02-03: a page, and the model, would read it the American way.
    cells = raw.map((v, i) => {
      const s = isEmpty(v) ? null : String(v).trim(), slash = times[i] !== null && SLASH.exec(s);
      return slash ? new Date(times[i]).toISOString().slice(0, slash[4] ? 19 : 10) : s;
    });
  } else cells = raw.map(v => (isEmpty(v) ? null : String(v)));
  for (const c of cells) if (c === null) column.empty++;

  if (column.type === 'text') {
    const counts = new Map();
    for (const c of cells) if (c !== null) counts.set(c, (counts.get(c) || 0) + 1);
    column.distinct = counts.size;
    column.top = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([value, count]) => ({ value: value.slice(0, LIMITS.lineChars), count }));
    return { column, cells, times };
  }
  let lo = -1, hi = -1, first = -1, last = -1, sum = 0, n = 0;
  const order = times || cells;
  for (let i = 0; i < cells.length; i++) {
    if (typeof order[i] !== 'number') continue;
    if (first < 0) first = i;
    last = i;
    if (lo < 0 || order[i] < order[lo]) lo = i;
    if (hi < 0 || order[i] > order[hi]) hi = i;
    if (column.type === 'number') { sum += order[i]; n++; }
  }
  const at = i => (i < 0 ? null : cells[i]);
  Object.assign(column, { min: at(lo), max: at(hi), first: at(first), last: at(last) });
  if (column.type === 'number') column.mean = n ? sum / n : null;
  return { column, cells, times, lo, hi, sum, ...(column.type === 'date' ? { dateOrder, raw } : {}) };
}

// ---- tables ----

function headerNames(header) {
  const used = new Set();
  return header.map((h, i) => {
    const base = String(h).trim() || (i ? `column ${i + 1}` : 'index');
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base}.${n}`;
    used.add(name);
    return name;
  });
}

function makeTable(header, rawRows) {
  const names = headerNames(header);
  const cols = names.map((name, c) => readColumn(name, rawRows.map(r => r[c])));
  return { kind: 'table', names, cols, count: rawRows.length };
}

const rowAt = (table, i) => table.cols.map(c => c.cells[i]);

// Evenly spaced positions, first and last included.
const spread = (n, k) => (n <= k ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: k }, (_, i) => Math.round(i * (n - 1) / Math.max(1, k - 1))));

function sampleTable(table) {
  const n = table.count, sampled = n > LIMITS.rows;
  let keep = spread(n, LIMITS.rows);
  if (sampled) {
    const set = new Set([0, n - 1]);
    for (const c of table.cols) if (c.column.type === 'number') for (const i of [c.lo, c.hi]) if (i >= 0 && set.size < LIMITS.rows) set.add(i);
    for (const i of spread(n, LIMITS.rows - set.size)) set.add(i);
    keep = [...set].sort((a, b) => a - b);
  }
  return { columns: table.cols.map(c => c.column), rowCount: n, rows: keep.map(i => rowAt(table, i)), sampled };
}

function parseDelimited(text, sep) {
  if (!text.includes('"')) return text.split(/\r\n|\n|\r/).filter(l => l.trim() !== '').map(l => l.split(sep));
  const plain = new RegExp(`[^${sep}\\r\\n]*`, 'y');
  const rows = [];
  let row = [], i = 0;
  while (i < text.length) {
    let value = '';
    if (text[i] === '"') {
      for (i++; i < text.length; i++) {
        const q = text.indexOf('"', i);
        const end = q < 0 ? text.length : q;
        value += text.slice(i, end);
        i = end + 1;
        if (text[i] !== '"') break;
        value += '"';
      }
    }
    plain.lastIndex = i;
    const tail = plain.exec(text)?.[0] ?? '';
    value += tail;
    i += tail.length;
    row.push(value);
    if (text[i] === sep) { i++; if (i === text.length) row.push(''); continue; }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    if (row.length > 1 || row[0].trim() !== '') rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows;
}

// A short two-column name/value file is a summary, not a series.
function asMetrics(table, rows) {
  const [k, v] = table.cols;
  if (table.cols.length !== 2 || !table.count || table.count > 60 || k.column.type !== 'text' || k.column.distinct !== table.count) return null;
  // Typed cell by cell: a summary mixes numbers, dates and names, so the column rule would spoil some.
  return { kind: 'metrics', values: k.cells.map((key, i) => ({ key, value: isEmpty(rows[i][1]) ? null : toNumber(rows[i][1]) ?? rows[i][1].trim() })) };
}

// ---- JSON ----

// Python writes bare NaN and Infinity, which JSON.parse rejects.
function parseJson(text) {
  try { return JSON.parse(text); } catch {
    return JSON.parse(text.replace(/("[^"\\]*(?:\\.[^"\\]*)*")|-?\b(?:NaN|Infinity)\b/g, (_, str) => str ?? 'null'));
  }
}

const recordsTable = records => {
  const keys = new Set();
  for (const r of records) for (const k of Object.keys(r)) keys.add(k);
  const names = [...keys];
  return makeTable(names, records.map(r => names.map(k => (Object.hasOwn(r, k) ? r[k] : null))));
};

function columnarTable(obj) {
  const names = Object.keys(obj), lists = Object.values(obj);
  if (!names.length || !lists.every(l => Array.isArray(l) && l.length === lists[0].length && l.every(isScalar)) || !lists[0].length) return null;
  return makeTable(names, lists[0].map((_, i) => lists.map(l => l[i])));
}

// pandas orient=columns: { column: { index: value } } with one shared index.
function indexedTable(obj) {
  const names = Object.keys(obj), maps = Object.values(obj);
  if (names.length < 2 || !maps.every(isFlat)) return null;
  const index = Object.keys(maps[0]);
  if (!index.length || !maps.every(m => Object.keys(m).length === index.length && index.every(k => Object.hasOwn(m, k)))) return null;
  return makeTable(['index', ...names], index.map(k => [k, ...maps.map(m => m[k])]));
}

function flatten(value, prefix, out) {
  if (isScalar(value)) out.push({ key: prefix || 'value', value });
  else for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

// One JSON document becomes [{ key, data }]: key names the array a table came from.
function readJson(doc) {
  const one = data => [{ key: '', data }];
  if (isRecords(doc)) return one(recordsTable(doc));
  if (Array.isArray(doc) && doc.length && doc.every(isScalar)) return one(makeTable(['value'], doc.map(v => [v])));
  if (isPlain(doc)) {
    const table = columnarTable(doc) || indexedTable(doc);
    if (table) return one(table);
    const arrays = Object.keys(doc).filter(k => isRecords(doc[k])).slice(0, LIMITS.arrays);
    if (arrays.length) {
      const rest = flatten(Object.fromEntries(Object.entries(doc).filter(([k]) => !arrays.includes(k))), '', []);
      const tables = arrays.map(key => ({ key, data: recordsTable(doc[key]) }));
      return rest.length ? [...tables, { key: '', data: { kind: 'metrics', values: rest } }] : tables;
    }
  }
  const values = flatten(doc, '', []);
  return values.length ? one({ kind: 'metrics', values }) : [];
}

// ---- text ----

const LABELLED = /^\s*([A-Za-z_][^:=\t]{0,80}?)(?:\s*[:=]\s*|\t+\s*|\s{2,})([+-]?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*%?\s*$/;

function readText(text) {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.at(-1) === '') lines.pop();
  const numbers = [], seen = new Map();
  for (const line of lines) {
    const m = line.length <= LIMITS.lineChars && LABELLED.exec(line);
    if (!m) continue;
    const times = (seen.get(m[1]) || 0) + 1;
    seen.set(m[1], times);
    numbers.push({ key: times > 1 ? `${m[1]} (${times})` : m[1], value: Number(m[2].replace(/[$,]/g, '')) });
  }
  const clip = part => part.map(l => l.slice(0, LIMITS.lineChars));
  return { kind: 'text', count: lines.length, head: clip(lines.slice(0, LIMITS.textLines)), tail: clip(lines.slice(-LIMITS.textLines)), numbers, body: text };
}

// ---- loading ----

// { parts: [{ key, data }] } or { why }. Reasons are our own words: system messages carry absolute paths.
async function load(item) {
  if (item.why) return { why: item.why };
  if (SECRET_FILE.test(item.file)) return { why: 'looks like it holds secrets' };
  if (!isData(item.file)) return { why: 'not a supported data file type' };
  let buf;
  try {
    const st = await fs.stat(item.file);
    if (!st.isFile()) return { why: 'not a regular file' };
    if (st.size > LIMITS.bytes) return { why: 'larger than 20 MB' };
    if (SECRET_FILE.test(await fs.realpath(item.file))) return { why: 'looks like it holds secrets' };
    buf = await fs.readFile(item.file);
  } catch { return { why: 'not readable' }; }
  if (buf.includes(0)) return { why: 'binary file' };
  const text = buf.toString('utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) return { why: 'empty file' };
  const kind = KINDS[extOf(item.file)];
  if (kind === 'text') return { parts: [{ key: '', data: readText(text) }] };
  if (kind === 'csv' || kind === 'tsv') {
    const [header, ...rows] = parseDelimited(text, kind === 'csv' ? ',' : '\t');
    if (!header) return { why: 'empty file' };
    const table = makeTable(header, rows);
    return { parts: [{ key: '', data: asMetrics(table, rows) || table }] };
  }
  let parts, note;
  if (kind === 'json') {
    try { parts = readJson(parseJson(text)); } catch { return { why: 'not valid JSON' }; }
  } else {
    const lines = text.split('\n').filter(l => l.trim());
    const docs = [];
    for (let i = 0; i < lines.length; i++) {
      try { docs.push(parseJson(lines[i])); }
      catch {
        if (i === lines.length - 1 && docs.length) { note = 'last line was incomplete and skipped'; break; }
        return { why: 'not valid JSON lines' };
      }
    }
    parts = readJson(docs);
  }
  return parts.length ? { parts, note } : { why: 'no data inside' };
}

function toDataset(id, name, file, data) {
  const base = { id, name, file, kind: data.kind };
  if (data.kind === 'table') return { ...base, ...sampleTable(data) };
  if (data.kind === 'metrics') return { ...base, values: data.values.slice(0, LIMITS.values) };
  return { ...base, lines: data.count, head: data.head, tail: data.tail, numbers: data.numbers.slice(0, LIMITS.numbers) };
}

// ---- comparing ----

// Whole numbers (ids, millisecond timestamps) compare exactly; floats keep a small relative tolerance.
const same = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && !(Number.isInteger(a) && Number.isInteger(b)) && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));

const rowObject = (table, names, i) => Object.fromEntries(names.map(n => [n, table.cols[table.names.indexOf(n)].cells[i]]));

const keyValues = col => col.times || col.cells;

function uniqueShare(col) {
  const values = keyValues(col).filter(v => v !== null);
  return values.length ? new Set(values).size / values.length : 0;
}

// The column that lines rows of two runs up, or null for row position.
function alignKey(A, B, shared) {
  const col = (t, n) => t.cols[t.names.indexOf(n)];
  const date = shared.find(n => [A, B].every(t => col(t, n).column.type === 'date' && uniqueShare(col(t, n)) >= 0.9));
  if (date) return date;
  return shared.find(n => /^(id|index|.*_id)$/i.test(n) && [A, B].every(t => !col(t, n).column.empty && uniqueShare(col(t, n)) === 1)) ?? null;
}

// [[rowInA, rowInB]] plus the rows only one side has. Repeated keys match in order of appearance.
function alignRows(A, B, key) {
  const pairs = [], onlyA = [], onlyB = [];
  if (key === null) {
    for (let i = 0; i < Math.max(A.count, B.count); i++) {
      if (i < A.count && i < B.count) pairs.push([i, i]);
      else (i < A.count ? onlyA : onlyB).push(i);
    }
    return { pairs, onlyA, onlyB };
  }
  const idsOf = t => {
    const seen = new Map();
    return keyValues(t.cols[t.names.indexOf(key)]).map(v => {
      const n = seen.get(v) || 0;
      seen.set(v, n + 1);
      return n ? `${v}\0${n}` : v;
    });
  };
  const inB = new Map(idsOf(B).map((id, i) => [id, i]));
  idsOf(A).forEach((id, i) => {
    const j = inB.get(id);
    if (j === undefined) onlyA.push(i);
    else { pairs.push([i, j]); inB.delete(id); }
  });
  for (const j of inB.values()) onlyB.push(j);
  // Only dates are re-ordered: sorting text ids would put T10 before T2.
  const order = A.cols[A.names.indexOf(key)].times;
  if (order) pairs.sort(([x], [y]) => (order[x] < order[y] ? -1 : order[x] > order[y] ? 1 : x - y));
  return { pairs, onlyA, onlyB };
}

const lastOf = cells => { for (let i = cells.length - 1; i >= 0; i--) if (cells[i] !== null) return cells[i]; return null; };

// An index or id that only counts rows: it moves whenever a row is added, so it says nothing about results.
const isCounter = col => col.column.type === 'number' && col.cells.length > 1 && col.cells.every((v, i) => Number.isInteger(v) && (!i || v === col.cells[i - 1] + 1));

function compareTables(A, B) {
  const inB = new Set(B.names);
  const shared = A.names.filter(n => inB.has(n));
  const key = alignKey(A, B, shared);
  const { pairs, onlyA, onlyB } = alignRows(A, B, key);
  const keyCells = key === null ? null : A.cols[A.names.indexOf(key)].cells;
  const at = p => (keyCells ? keyCells[pairs[p][0]] : pairs[p][0] + 1);

  const counter = shared.filter(n => [A, B].every(t => isCounter(t.cols[t.names.indexOf(n)])));
  const counters = counter.length < shared.length ? counter.filter(n => n !== key) : [];

  let divergedAt = -1, divergedRank = 0, diverged = null, identical = !onlyA.length && !onlyB.length && A.names.length === B.names.length && shared.length === A.names.length;
  const columns = [], changedText = [];
  // The earliest row wins; on one row a changed label explains more than the number it moved.
  const offer = (name, rank, pair, first) => {
    if (divergedAt >= 0 && (pair > divergedAt || (pair === divergedAt && rank >= divergedRank))) return;
    [divergedAt, divergedRank, diverged] = [pair, rank, { at: first.at, column: name, a: first.a, b: first.b }];
  };
  for (const name of shared) {
    if (name === key) continue;
    const a = A.cols[A.names.indexOf(name)], b = B.cols[B.names.indexOf(name)];
    // All empty on one side (every value NaN) is still a numeric column, and a finding.
    const blank = col => col.column.empty === col.cells.length;
    const numeric = [a, b].some(c => c.column.type === 'number') && [a, b].every(c => c.column.type === 'number' || blank(c));
    // Dates are compared as moments, so two ways of writing one day are not a change.
    const va = a.times && b.times ? a.times.map((t, i) => t ?? a.cells[i]) : a.cells;
    const vb = a.times && b.times ? b.times.map((t, i) => t ?? b.cells[i]) : b.cells;
    const skip = counters.includes(name);
    let firstDiff = null, biggestGap = null, equal = 0, textPair = -1;
    for (let p = 0; p < pairs.length; p++) {
      const [i, j] = pairs[p];
      // Without one shared type a column is read as text, but 5 and "5" are still the same.
      if (same(va[i], vb[j]) || (!numeric && same(toNumber(va[i]) ?? va[i], toNumber(vb[j]) ?? vb[j]))) { equal++; continue; }
      identical = false;
      if (skip) continue;
      if (!numeric) { if (textPair < 0) textPair = p; continue; }
      const x = a.cells[i], y = b.cells[j];
      firstDiff ??= { at: at(p), row: i + 1, a: x, b: y, pair: p };
      if (typeof x === 'number' && typeof y === 'number' && (!biggestGap || Math.abs(x - y) > biggestGap.gap)) biggestGap = { at: at(p), a: x, b: y, gap: Math.abs(x - y) };
    }
    if (!numeric) {
      if (textPair < 0) continue;
      const [i, j] = pairs[textPair];
      const first = { at: at(textPair), row: i + 1, a: a.cells[i], b: b.cells[j] };
      changedText.push({ name, count: pairs.length - equal, first, pair: textPair });
      offer(name, 0, textPair, first);
      continue;
    }
    if (firstDiff) {
      const { pair, ...rest } = firstDiff;
      offer(name, 1, pair, rest);
      firstDiff = rest;
    }
    columns.push({ name, firstDiff, biggestGap, lastA: lastOf(a.cells), lastB: lastOf(b.cells), sumA: a.sum ?? 0, sumB: b.sum ?? 0, sameShare: pairs.length ? equal / pairs.length : 0 });
  }
  changedText.sort((x, y) => x.pair - y.pair || y.count - x.count);

  if (diverged) {
    const around = (from, to) => pairs.slice(Math.max(0, from), to).map(([i, j], n) => ({ at: at(Math.max(0, from) + n), a: rowObject(A, shared, i), b: rowObject(B, shared, j) }));
    diverged.before = around(divergedAt - 3, divergedAt);
    diverged.after = around(divergedAt, divergedAt + 5);
  }
  const some = list => list.slice(0, LIMITS.examples);
  return {
    key, shared: pairs.length, onlyInA: onlyA.length, onlyInB: onlyB.length,
    examples: {
      shared: some(pairs).map(([i]) => rowObject(A, shared, i)),
      onlyInA: some(onlyA).map(i => rowObject(A, A.names, i)),
      onlyInB: some(onlyB).map(i => rowObject(B, B.names, i)),
    },
    columns, changedText: changedText.map(({ pair, ...c }) => c), counters, firstDivergence: diverged, identical,
  };
}

const listOf = data => (data.kind === 'metrics' ? data.values : data.numbers);

function compareValues(A, B) {
  const a = new Map(listOf(A).map(v => [v.key, v.value])), b = new Map(listOf(B).map(v => [v.key, v.value]));
  const changes = [], onlyInA = [];
  let equal = 0;
  for (const [key, x] of a) {
    if (!b.has(key)) { onlyInA.push(key); continue; }
    const y = b.get(key);
    if (same(x, y)) { equal++; continue; }
    const numeric = typeof x === 'number' && typeof y === 'number';
    changes.push({ key, a: x, b: y, diff: numeric ? y - x : null, ratio: numeric && x !== 0 ? (y - x) / Math.abs(x) : null });
  }
  // From zero is as big a change as there is; names and ids go last so they never crowd out numbers.
  const size = c => (c.diff === null ? -1 : c.ratio === null ? Number.MAX_VALUE : Math.abs(c.ratio));
  changes.sort((x, y) => size(y) - size(x));
  const onlyInB = [...b.keys()].filter(k => !a.has(k));
  const identical = A.kind === 'text' ? A.body === B.body : !changes.length && !onlyInA.length && !onlyInB.length;
  return { changes: changes.slice(0, LIMITS.values), same: equal, onlyInA: onlyInA.slice(0, LIMITS.values), onlyInB: onlyInB.slice(0, LIMITS.values), identical };
}

const namesIn = data => (data.kind === 'table' ? data.names : listOf(data).map(v => v.key));

// Parts of a file name that tell one run from another.
const RUN_PART = /^(v\d+|\d+|a|b|old|new|base|baseline|before|after|prev|previous|curr|current|run\d*|exp\d*|final)$/i;
const EARLIER = /^(old|base|baseline|before|prev|previous)$/i;
const words = name => name.split(/[\s_.\-/\\›]+/);
const stem = file => words(path.basename(file, path.extname(file))).filter(w => !RUN_PART.test(w)).join(' ').toLowerCase();

function overlaps(a, b) {
  const left = namesIn(a.data), right = new Set(namesIn(b.data));
  const common = left.filter(n => right.has(n)).length;
  return common > 0 && common * 2 >= Math.max(left.length, right.size);
}

function findPairs(entries) {
  const pairs = [], used = new Set();
  const take = (a, b) => { pairs.push([a, b]); used.add(a).add(b); };
  const oneRoot = new Set(entries.map(e => e.root)).size === 1;
  const match = same => {
    for (const a of entries) {
      if (used.has(a)) continue;
      const b = entries.find(b => b !== a && !used.has(b) && b.file !== a.file && b.data.kind === a.data.kind && b.key === a.key && same(a, b));
      if (b) take(a, b);
    }
  };
  // Unpaired datasets that share an id, when exactly two do and they look alike.
  const matchTwos = idOf => {
    const groups = new Map();
    for (const e of entries) {
      const id = !used.has(e) && idOf(e);
      if (id) groups.set(id, [...(groups.get(id) || []), e]);
    }
    for (const [a, b, more] of groups.values()) if (b && !more && a.file !== b.file && overlaps(a, b)) take(a, b);
  };
  const apart = (a, b) => path.dirname(a.file) !== path.dirname(b.file);
  match((a, b) => a.rel === b.rel && apart(a, b));
  match((a, b) => path.basename(a.file) === path.basename(b.file) && apart(a, b) && (oneRoot || a.root !== b.root));
  if (entries.length > 2) {
    matchTwos(e => `${e.data.kind}\0${stem(e.file)}\0${e.key}`);
    matchTwos(e => e.key && `${e.data.kind}\0${e.key}`);
  }
  for (const kind of ['table', 'metrics', 'text']) {
    const [a, b, more] = entries.filter(e => e.data.kind === kind);
    if (b && !more && !used.has(a) && !used.has(b) && a.file !== b.file && overlaps(a, b)) take(a, b);
  }
  // "before" reads first whatever the picking or sorting order was.
  const earlier = e => words(e.name).some(w => EARLIER.test(w));
  return pairs.map(([a, b]) => (earlier(b) && !earlier(a) ? [b, a] : [a, b]));
}

async function readResults(paths) {
  const entries = [], skipped = [];
  for (const item of gather(paths)) {
    const full = entries.length >= LIMITS.datasets;
    const over = { why: `over the limit of ${LIMITS.datasets} datasets` };
    const { parts, why, note } = full && !item.why && isData(item.file) ? over : await load(item);
    if (why) { skipped.push({ name: item.name, why }); continue; }
    if (note) skipped.push({ name: item.name, why: note });
    for (const { key, data } of parts) {
      const name = key ? `${item.name} › ${key}` : item.name;
      if (entries.length >= LIMITS.datasets) { skipped.push({ name, ...over }); continue; }
      const id = `d${entries.length + 1}`;
      entries.push({ id, name, key, data, file: item.file, root: item.root, rel: item.rel });
    }
  }
  const pairs = findPairs(entries);
  // When one file of a compared pair settles DD/MM vs MM/DD, re-read the ambiguous file with it.
  for (const [a, b] of pairs) {
    if (a.data.kind !== 'table' || b.data.kind !== 'table') continue;
    for (let i = 0; i < a.data.cols.length; i++) {
      const ca = a.data.cols[i], j = b.data.names.indexOf(ca.column.name);
      if (j < 0) continue;
      const cb = b.data.cols[j];
      if (ca.column.type !== 'date' || cb.column.type !== 'date') continue;
      if (ca.dateOrder && !cb.dateOrder) b.data.cols[j] = readColumn(cb.column.name, cb.raw, ca.dateOrder === 'dmy');
      else if (cb.dateOrder && !ca.dateOrder) a.data.cols[i] = readColumn(ca.column.name, ca.raw, cb.dateOrder === 'dmy');
    }
  }
  const datasets = entries.map(e => toDataset(e.id, e.name, e.file, e.data));
  // Compared on the full data, never on what was sampled or capped.
  const comparisons = pairs.map(([a, b]) => ({
    a: a.id, b: b.id, kind: a.data.kind,
    ...(a.data.kind === 'table' ? compareTables(a.data, b.data) : compareValues(a.data, b.data)),
  }));
  return { datasets, comparisons, skipped };
}

// ---- prompt and page ----

// Ordered from everything to the bare facts; the first level that fits the budget is used.
const LEVELS = [
  { rows: 12, lines: 60, list: 200, examples: 5, context: 'full', detail: true },
  { rows: 6, lines: 60, list: 200, examples: 5, context: 'full', detail: true },
  { rows: 2, lines: 60, list: 200, examples: 5, context: 'full', detail: true },
  { rows: 0, lines: 20, list: 200, examples: 5, context: 'full', detail: true },
  { rows: 0, lines: 5, list: 200, examples: 5, context: 'full', detail: true },
  { rows: 0, lines: 0, list: 60, examples: 5, context: 'full', detail: true },
  { rows: 0, lines: 0, list: 20, examples: 5, context: 'full', detail: true },
  { rows: 0, lines: 0, list: 8, examples: 2, context: 'full', detail: true },
  { rows: 0, lines: 0, list: 8, examples: 0, context: 'full', detail: true },
  { rows: 0, lines: 0, list: 3, examples: 0, context: 'narrow', detail: true },
  { rows: 0, lines: 0, list: 0, examples: 0, context: 'none', detail: true },
  { rows: 0, lines: 0, list: 0, examples: 0, context: 'none', detail: false },
];

function makeCleaner(results) {
  const dirs = [...new Set(results.datasets.filter(d => d.file).map(d => path.dirname(d.file) + path.sep))].sort((a, b) => b.length - a.length);
  const home = os.homedir();
  const scrub = s => {
    let out = s;
    for (const dir of dirs) out = out.replaceAll(dir, '');
    return home.length > 1 ? out.replaceAll(home, '~') : out;
  };
  const text = s => redactText(scrub(String(s))).text.slice(0, LIMITS.lineChars);
  // The patterns look for `name = value`, so a value is also checked beside its name.
  const value = (name, v) => (typeof v !== 'string' ? v : redactText(`${name}="${v}"`).count ? '[REDACTED]' : text(v));
  const row = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [text(k), value(k, v)]));
  // As one block, so a key that spans lines is caught, even when the head or tail cuts it in half.
  const lines = list => (list.length ? redactText(scrub(list.join('\n')), true).text
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/, '[REDACTED_PRIVATE_KEY]')
    .replace(/^[\s\S]*-----END [A-Z ]*PRIVATE KEY-----/, '[REDACTED_PRIVATE_KEY]').split('\n') : []);
  return { text, value, row, lines };
}

function datasetProfile(d, level, clean) {
  const out = { id: d.id, name: clean.text(d.name), kind: d.kind };
  if (!level.detail) return out;
  const cut = (name, list, map) => { out[name] = list.slice(0, level.list).map(map); if (list.length > level.list) out[`${name}Left`] = list.length - level.list; };
  const pair = v => ({ key: clean.text(v.key), value: clean.value(v.key, v.value) });
  if (d.kind === 'table') {
    out.rowCount = d.rowCount;
    cut('columns', d.columns, c => ({
      ...c, name: clean.text(c.name),
      ...Object.fromEntries(['min', 'max', 'first', 'last'].filter(k => k in c).map(k => [k, clean.value(c.name, c[k])])),
      ...(c.top && { top: c.top.map(t => ({ value: clean.value(c.name, t.value), count: t.count })) }),
    }));
    // Sample cells follow the listed columns.
    if (level.rows) out.sample = spread(d.rows.length, level.rows).map(i => d.rows[i].slice(0, level.list).map((v, c) => clean.value(d.columns[c].name, v)));
  } else if (d.kind === 'metrics') cut('values', d.values, pair);
  else {
    out.rowCount = d.lines;
    if (level.lines) Object.assign(out, { head: clean.lines(d.head.slice(0, level.lines)), tail: clean.lines(d.tail.slice(-level.lines)) });
    cut('numbers', d.numbers, pair);
  }
  return out;
}

function comparisonProfile(c, level, clean) {
  const out = { a: c.a, b: c.b, kind: c.kind, identical: c.identical };
  const point = (name, p) => p && { ...p, at: clean.value(c.key ?? 'row', p.at), a: clean.value(name, p.a), b: clean.value(name, p.b) };
  const keys = list => list.slice(0, level.list).map(k => clean.text(k));
  if (c.kind !== 'table') {
    if (!level.detail) return out;
    return {
      ...out, same: c.same,
      changes: c.changes.slice(0, level.list).map(x => ({ ...x, key: clean.text(x.key), a: clean.value(x.key, x.a), b: clean.value(x.key, x.b) })),
      changeCount: c.changes.length, onlyInA: keys(c.onlyInA), onlyInB: keys(c.onlyInB),
    };
  }
  const d = c.firstDivergence;
  if (d) {
    const { before, after, ...first } = d;
    out.firstDivergence = { ...point(d.column, first), column: clean.text(d.column) };
    const narrow = obj => Object.fromEntries(Object.entries(obj).filter(([k]) => k === c.key || k === d.column));
    const aligned = list => list.map(r => {
      const trim = level.context === 'full' ? x => x : narrow;
      return { at: clean.value(c.key ?? 'row', r.at), a: clean.row(trim(r.a)), b: clean.row(trim(r.b)) };
    });
    if (level.context !== 'none') Object.assign(out.firstDivergence, { before: aligned(before), after: aligned(after) });
  } else out.firstDivergence = null;
  if (!level.detail) return out;
  Object.assign(out, { key: c.key === null ? null : clean.text(c.key), shared: c.shared, onlyInA: c.onlyInA, onlyInB: c.onlyInB });
  // Most changed columns first, so trimming drops the unchanged ones.
  out.counters = keys(c.counters);
  out.changedText = c.changedText.slice(0, level.list).map(t => ({ name: clean.text(t.name), count: t.count, first: point(t.name, t.first) }));
  const isCount = col => Number(c.counters.includes(col.name));
  out.columns = [...c.columns].sort((x, y) => isCount(x) - isCount(y) || x.sameShare - y.sameShare).slice(0, level.list)
    .map(col => ({ ...col, name: clean.text(col.name), firstDiff: point(col.name, col.firstDiff), biggestGap: point(col.name, col.biggestGap) }));
  if (level.examples) out.examples = Object.fromEntries(Object.entries(c.examples).map(([side, rows]) => [side, rows.slice(0, level.examples).map(clean.row)]));
  return out;
}

function profileFor(results, budget = 24000) {
  const clean = makeCleaner(results);
  const fits = out => Buffer.byteLength(JSON.stringify(out)) <= budget;
  let out;
  for (const level of LEVELS) {
    out = {
      datasets: results.datasets.map(d => datasetProfile(d, level, clean)),
      comparisons: results.comparisons.map(c => comparisonProfile(c, level, clean)),
    };
    if (fits(out)) return out;
  }
  // A budget too small even for the bare facts: drop whole entries, comparisons last.
  while (!fits(out) && out.datasets.length) out.datasets.pop();
  while (!fits(out) && out.comparisons.length) out.comparisons.pop();
  return fits(out) ? out : {};
}

// What a drawn page may hold. Its script was written by a model, so it gets what the model may see: the reader's rows, without secrets.
function pageData(d) {
  const clean = makeCleaner({ datasets: [d] }), base = { id: d.id, name: clean.text(d.name), kind: d.kind }, pair = v => ({ ...v, key: clean.text(v.key), value: clean.value(v.key, v.value) });
  // An ERROR among numbers has no place on an axis: to a chart it is a gap.
  const gap = (v, type) => v !== null && ((type === 'number' && typeof v !== 'number') || (type === 'date' && toTime(v) === null));
  if (d.kind === 'table') return { ...base, columns: d.columns.map(c => clean.text(c.name)), types: d.columns.map(c => c.type), rows: d.rows.map(r => r.map((v, i) => (gap(v, d.columns[i].type) ? null : clean.value(d.columns[i].name, v)))), rowCount: d.rowCount, sampled: d.sampled };
  if (d.kind === 'metrics') return { ...base, values: d.values.map(pair) };
  return { ...base, head: clean.lines(d.head), tail: clean.lines(d.tail), numbers: d.numbers.map(pair) };
}

// The results as a story keeps them, in memory and on disk: everything above, without secrets or the folders they came from.
function cleanResults(results) {
  const clean = makeCleaner(results), all = { rows: 0, lines: 0, list: Infinity, examples: Infinity, context: 'full', detail: true };
  return {
    datasets: results.datasets.map(d => ({ ...pageData(d), ...(d.kind === 'table' && { columns: datasetProfile(d, all, clean).columns }), ...(d.kind === 'text' && { lines: d.lines }) })),
    comparisons: results.comparisons.map(c => comparisonProfile(c, all, clean)),
  };
}

// ---- files named in a question ----

// Quotes open only at the start of a word, so the apostrophe in "doesn't" is not one.
const TOKEN = /(?<![^\s([{])(?:`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)')|([^\s`"'(),;[\]{}<>]+)/g;

function findUnder(token, roots, quoted) {
  const rel = normRel(token.replace(/[.,:!?]+$/, '').replace(/\/+$/, ''));
  if (!isSafeRel(rel) || rel.split('/').includes('.')) return null;
  if (!quoted && !rel.includes('/') && !isData(rel)) return null; // "the data" must not pick up a data/ folder
  for (const root of roots) {
    const abs = path.join(root, rel);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (!isWithinRoot(root, abs) || SECRET_FILE.test(rel)) continue;
    if (st.isFile() ? isData(abs) : st.isDirectory() && walk(abs).some(f => !f.why && isData(f.rel))) return abs;
  }
  return null;
}

function mentionedFiles(question, roots) {
  const found = new Set();
  const add = (token, quoted) => { const abs = findUnder(token, roots, quoted); if (abs) found.add(abs); return abs; };
  for (const m of String(question).matchAll(TOKEN)) {
    const quoted = m[1] ?? m[2] ?? m[3];
    if (quoted === undefined) add(m[4], false);
    // A quoted phrase that is not one path may still hold some.
    else if (!add(quoted, true)) for (const word of quoted.split(/\s+/)) add(word, false);
  }
  return [...found].slice(0, LIMITS.mentions);
}

module.exports = { readResults, profileFor, pageData, cleanResults, mentionedFiles };
