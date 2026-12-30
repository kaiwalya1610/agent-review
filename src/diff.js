'use strict';
// Line diff and hunk helpers. Lines keep their line endings, so CRLF and a
// missing final newline survive accept and reject unchanged.

const MAX_EDITS = 4000;

function splitLines(text) {
  return text === '' ? [] : text.match(/[^\n]*\n|[^\n]+$/g);
}

// Myers O(ND). Returns matched index pairs, or null past MAX_EDITS.
function matches(a, b) {
  const n = a.length, m = b.length, limit = Math.min(n + m, MAX_EDITS);
  let v = new Map([[1, 0]]);
  const trace = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v.get(k - 1) < v.get(k + 1)) ? v.get(k + 1) : v.get(k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v.set(k, x);
      if (x >= n && y >= m) return backtrack(trace, n, m);
    }
    if (d > 600 && d * d > 4e6) return null; // keep memory bounded
  }
  return null;
}

function backtrack(trace, n, m) {
  const out = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d], k = x - y;
    const pk = k === -d || (k !== d && v.get(k - 1) < v.get(k + 1)) ? k + 1 : k - 1;
    const px = d === 0 ? 0 : v.get(pk), py = d === 0 ? 0 : px - pk;
    while (x > px && y > py) out.push([--x, --y]);
    if (d === 0) break;
    x = px; y = py;
  }
  return out.reverse();
}

const isBlank = l => l !== undefined && /^\s*$/.test(l);
const isClosing = l => l !== undefined && /^\s*[}\])];?,?\s*$/.test(l);

// Slide pure insertions and deletions forward onto blank-line / block boundaries
// (similar to git diff's indent heuristic) while staying mathematically exact.
function shiftHunks(a, b, hunks) {
  for (let idx = 0; idx < hunks.length; idx++) {
    const h = hunks[idx];
    const nextOld = idx + 1 < hunks.length ? hunks[idx + 1].oldStart : a.length;
    const nextNew = idx + 1 < hunks.length ? hunks[idx + 1].newStart : b.length;
    const pureAdd = h.oldStart === h.oldEnd && h.newEnd > h.newStart;
    const pureDel = h.newStart === h.newEnd && h.oldEnd > h.oldStart;
    if (!pureAdd && !pureDel) continue;

    const lines = pureAdd ? b : a;
    const other = pureAdd ? a : b;
    const start0 = pureAdd ? h.newStart : h.oldStart;
    const end0 = pureAdd ? h.newEnd : h.oldEnd;
    const anchor0 = pureAdd ? h.oldEnd : h.newEnd;
    const maxStep = Math.min(nextOld - h.oldEnd, nextNew - h.newEnd);
    if (maxStep <= 0) continue;

    let maxValid = 0;
    while (maxValid < maxStep && other[anchor0 + maxValid] === lines[start0 + maxValid]) maxValid++;
    if (maxValid <= 0) continue;

    const score = s => {
      const st = start0 + s, en = end0 + s;
      let sc = 0;
      if (isBlank(lines[en - 1])) sc += 6;
      if (st > 0 && isBlank(lines[st - 1])) sc += 5;
      if (isBlank(lines[st])) sc -= 4;
      if (isClosing(lines[en - 1])) sc += 2;
      if (isClosing(lines[st])) sc -= 3;
      return sc;
    };

    let best = 0, bestScore = score(0);
    for (let s = 1; s <= maxValid; s++) {
      const sc = score(s);
      if (sc > bestScore) { bestScore = sc; best = s; }
    }
    if (best > 0) {
      h.oldStart += best; h.oldEnd += best;
      h.newStart += best; h.newEnd += best;
      h.oldText = a.slice(h.oldStart, h.oldEnd).join('');
      h.newText = b.slice(h.newStart, h.newEnd).join('');
    }
  }
  return hunks;
}

// A hunk replaces old lines [oldStart, oldEnd) with new lines [newStart, newEnd).
function diff(oldText, newText) {
  if (oldText === newText) return [];
  const a = splitLines(oldText), b = splitLines(newText);
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) s++;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const mid = ea > s && eb > s ? matches(a.slice(s, ea), b.slice(s, eb)) || [] : [];
  const hunks = [];
  let i = s, j = s;
  const push = (x, y) => {
    if (x > i || y > j) {
      hunks.push({
        oldStart: i, oldEnd: x, newStart: j, newEnd: y,
        oldText: a.slice(i, x).join(''), newText: b.slice(j, y).join(''),
      });
    }
  };
  for (const [x, y] of mid) { push(x + s, y + s); i = x + s + 1; j = y + s + 1; }
  push(ea, eb);
  return shiftHunks(a, b, hunks);
}

function replaceLines(text, start, end, replacement) {
  const l = splitLines(text);
  return l.slice(0, start).join('') + replacement + l.slice(end).join('');
}

const acceptHunk = (baseline, h) => replaceLines(baseline, h.oldStart, h.oldEnd, h.newText);
const rejectHunk = (current, h) => replaceLines(current, h.newStart, h.newEnd, h.oldText);

// Insert picked lines without gluing adjacent lines when either side lacks a trailing newline.
function insertLines(text, at, picked, eol) {
  const l = splitLines(text);
  const before = l.slice(0, at).join(''), after = l.slice(at).join('');
  const lead = before && !before.endsWith('\n') ? eol : '';
  const trail = after && !picked.endsWith('\n') ? eol : '';
  return before + lead + picked + trail + after;
}

// Accept or reject an arbitrary 0-based inclusive line range [startLine, endLine]
// on either the 'modified' (current) or 'original' (baseline) document.
function decideLines(action, baseline, current, startLine, endLine, side = 'modified') {
  const lo = Math.max(0, Math.min(startLine, endLine));
  const hi = Math.max(startLine, endLine);
  const eol = /\r\n/.test(baseline) || /\r\n/.test(current) ? '\r\n' : '\n';
  const hs = diff(baseline, current);
  let base = baseline, cur = current, changed = 0;

  if (side === 'original') {
    for (const h of [...hs].reverse()) {
      if (h.oldEnd === h.oldStart) {
        if (lo === hi && h.oldStart === lo) {
          if (action === 'accept') base = acceptHunk(base, h); else cur = rejectHunk(cur, h);
          changed++;
        }
        continue;
      }
      const ovStart = Math.max(h.oldStart, lo), ovEnd = Math.min(h.oldEnd, hi + 1);
      if (ovStart >= ovEnd) continue;
      if (ovStart === h.oldStart && ovEnd === h.oldEnd && h.newStart === h.newEnd) {
        if (action === 'accept') base = acceptHunk(base, h); else cur = rejectHunk(cur, h);
      } else {
        const oldLines = splitLines(h.oldText);
        const relA = ovStart - h.oldStart, relB = ovEnd - h.oldStart;
        const picked = oldLines.slice(relA, relB).join('');
        if (action === 'accept') {
          base = replaceLines(base, ovStart, ovEnd, '');
        } else {
          const at = relA === 0 ? h.newStart : h.newEnd;
          cur = insertLines(cur, at, picked, eol);
        }
      }
      changed++;
    }
    return { baseline: base, current: cur, changed };
  }

  const curLineCount = splitLines(current).length;
  for (const h of [...hs].reverse()) {
    if (h.newStart === h.newEnd) {
      const anchor = Math.min(h.newStart, Math.max(0, curLineCount - 1));
      const hit = (lo === hi && (h.newStart === lo || anchor === lo)) || (lo < h.newStart && h.newStart <= hi) || (lo <= h.newStart && hi >= h.newStart && curLineCount === 0);
      if (!hit) continue;
      if (action === 'accept') base = acceptHunk(base, h); else cur = rejectHunk(cur, h);
      changed++;
      continue;
    }
    const ovStart = Math.max(h.newStart, lo), ovEnd = Math.min(h.newEnd, hi + 1);
    if (ovStart >= ovEnd) continue;
    if (ovStart === h.newStart && ovEnd === h.newEnd) {
      if (action === 'accept') base = acceptHunk(base, h); else cur = rejectHunk(cur, h);
    } else {
      const newLines = splitLines(h.newText);
      const relA = ovStart - h.newStart, relB = ovEnd - h.newStart;
      const picked = newLines.slice(relA, relB).join('');
      if (action === 'accept') {
        const at = relA === 0 ? h.oldStart : h.oldEnd;
        base = insertLines(base, at, picked, eol);
      } else {
        cur = replaceLines(cur, ovStart, ovEnd, '');
      }
    }
    changed++;
  }
  return { baseline: base, current: cur, changed };
}

const acceptLines = (baseline, current, startLine, endLine, side = 'modified') =>
  decideLines('accept', baseline, current, startLine, endLine, side);
const rejectLines = (baseline, current, startLine, endLine, side = 'modified') =>
  decideLines('reject', baseline, current, startLine, endLine, side);

// Carry the user's own edit (prev -> next) into the baseline. Parts that touch
// a pending agent change are left out, so they stay part of that change.
function rebase(baseline, prev, next) {
  if (baseline === prev) return next;
  const pending = diff(baseline, prev);
  let out = baseline;
  for (const u of diff(prev, next).reverse()) {
    if (pending.some(p => u.oldStart <= p.newEnd && p.newStart <= u.oldEnd)) continue;
    let shift = 0;
    for (const p of pending) {
      if (p.newEnd < u.oldStart) shift += (p.newEnd - p.newStart) - (p.oldEnd - p.oldStart);
    }
    out = replaceLines(out, u.oldStart - shift, u.oldEnd - shift, u.newText);
  }
  return out;
}

// What a button or key press remembers about the hunk it was drawn for.
function hunkKey(h, hunks) {
  const { oldText, newText, oldStart, newStart } = h;
  return { oldText, newText, oldStart, newStart, twin: hunks.some(x => x !== h && x.oldText === oldText && x.newText === newText) };
}

// hunkKey for a whole list, without comparing every hunk with every other.
function hunkKeys(hunks) {
  const byOld = new Map();
  const groups = hunks.map(h => {
    const { oldText, newText } = h;
    if (!byOld.has(oldText)) byOld.set(oldText, new Map());
    const byNew = byOld.get(oldText);
    if (!byNew.has(newText)) byNew.set(newText, { first: h, twin: false });
    const group = byNew.get(newText);
    if (group.first !== h) group.twin = true;
    return group;
  });
  return hunks.map(({ oldText, newText, oldStart, newStart }, i) => ({ oldText, newText, oldStart, newStart, twin: groups[i].twin }));
}

// Find the hunk the user clicked, even if lines moved since it was drawn.
// When identical changes exist now, or did when it was drawn, the text alone does not say which
// one was meant: one side of it must still be where it was, or nothing is found.
// An editor never shows a byte order mark, so a key made from its text has none.
function findHunk(hunks, key) {
  const plain = t => t.replace(/^\uFEFF/, '');
  const same = hunks.filter(h => plain(h.oldText) === plain(key.oldText) && plain(h.newText) === plain(key.newText));
  if (same.length === 1 && !key.twin) return same[0];
  const there = same.filter(h => h.newStart === key.newStart || h.oldStart === key.oldStart);
  return there.length === 1 ? there[0] : undefined;
}

function lineCount(text) {
  return text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

module.exports = { splitLines, diff, acceptHunk, rejectHunk, acceptLines, rejectLines, rebase, hunkKey, hunkKeys, findHunk, lineCount };
