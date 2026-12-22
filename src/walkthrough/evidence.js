'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const sha256 = text => crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');

const normRel = p => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');

function isSafeRel(rel) {
  const s = normRel(rel);
  if (!s || s.includes('\0') || path.isAbsolute(s)) return false;
  return !s.split('/').some(seg => seg === '..' || seg === '');
}

function canonicalRoot(root) {
  const s = String(root ?? '');
  if (!s) return '';
  try { return fs.realpathSync(s); } catch { return path.resolve(s); }
}

function isWithinRoot(root, filePath) {
  const r = canonicalRoot(root), f = canonicalRoot(filePath);
  if (!r || !f) return false;
  const rel = path.relative(r, f);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function rootAlias(root, index = 0) {
  const base = path.basename(canonicalRoot(root) || String(root || 'root'));
  return index >= 0 ? `${base || 'root'}#${index + 1}` : (base || 'root');
}

// Convert raw zero-based half-open [start, end) to 1-based inclusive { startLine, endLine }, or null if empty.
function hunkSideRange(start, end) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) return null;
  return { startLine: start + 1, endLine: end };
}

// Compute UTF-16 line/character slice without widening a selection ending at column zero.
function sliceUtf16Selection(text, start, end) {
  const s = String(text ?? '');
  const lines = s.split(/\r?\n/);
  const clampLine = l => Math.max(0, Math.min(Number.isInteger(l) ? l : 0, Math.max(0, lines.length - 1)));
  const clampCol = (l, c) => Math.max(0, Math.min(Number.isInteger(c) ? c : 0, (lines[l] || '').length));
  let sl = clampLine(start && start.line), sc = clampCol(sl, start && start.character);
  let el = clampLine(end && end.line), ec = clampCol(el, end && end.character);
  if (el < sl || (el === sl && ec < sc)) { [sl, sc, el, ec] = [el, ec, sl, sc]; }
  const out = [];
  if (sl === el) {
    out.push(lines[sl].slice(sc, ec));
  } else {
    out.push(lines[sl].slice(sc));
    for (let i = sl + 1; i < el; i++) out.push(lines[i]);
    if (ec > 0) out.push(lines[el].slice(0, ec));
  }
  const selectedText = out.join('\n');
  // Display lines are 1-based inclusive; a multi-line selection ending at col 0 excludes that trailing empty line.
  const endLineInclusive = el > sl && ec === 0 ? el : el + 1;
  return {
    text: selectedText,
    start: { line: sl, character: sc },
    end: { line: el, character: ec },
    startLine: sl + 1,
    endLine: Math.max(sl + 1, endLineInclusive),
  };
}

function captureHunkTarget(c, opts = {}) {
  const root = canonicalRoot(c.root);
  const rootId = opts.rootId || sha256(root).slice(0, 12);
  const rel = normRel(c.path);
  const hunk = c.hunk || { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0, oldText: '', newText: '' };
  const changeKind = c.kind || 'modified';
  const oldText = String(hunk.oldText ?? '');
  const newText = String(hunk.newText ?? '');
  const oldRange = changeKind === 'created' ? null : hunkSideRange(hunk.oldStart, hunk.oldEnd);
  const newRange = changeKind === 'deleted' ? null : hunkSideRange(hunk.newStart, hunk.newEnd);
  const baseDigest = opts.baseDigest !== undefined ? opts.baseDigest : sha256(oldText);
  const workingDigest = opts.workingDigest !== undefined ? opts.workingDigest : sha256(newText);
  const twinIds = Array.isArray(opts.twins) ? [...opts.twins].sort() : [];
  const at = opts.at !== undefined ? opts.at : (changeKind === 'deleted' ? hunk.oldStart : hunk.newStart);
  const target = {
    kind: c.whole && !oldRange && !newRange ? 'empty' : 'hunk',
    targetId: opts.targetId || `t-${sha256(`${rootId}\0${rel}\0${c.cid}\0${at}`).slice(0, 10)}`,
    root,
    rootId,
    rel,
    label: c.label || rel,
    cid: c.cid,
    at,
    hunkKey: c.ann && c.ann.key ? { oldText: c.ann.key.oldText, newText: c.ann.key.newText, occ: c.ann.key.occ || 0 } : null,
    changeKind,
    oldRange,
    newRange,
    baseDigest,
    workingDigest,
    duplicateCount: opts.duplicateCount !== undefined ? opts.duplicateCount : (twinIds.length || 1),
    twins: twinIds,
    generation: opts.generation || 0,
    version: opts.version !== undefined ? opts.version : null,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureFileTarget(f, hunks = [], opts = {}) {
  const root = canonicalRoot(f.root);
  const rootId = opts.rootId || sha256(root).slice(0, 12);
  const rel = normRel(f.path);
  const items = hunks.map(h => captureHunkTarget(h, { rootId, generation: opts.generation }));
  const target = {
    kind: 'file',
    targetId: opts.targetId || `t-${sha256(`file\0${rootId}\0${rel}`).slice(0, 10)}`,
    root,
    rootId,
    rel,
    label: f.label || rel,
    fileId: f.id,
    changeKind: f.kind || 'modified',
    scopeLabel: opts.scopeLabel || rel,
    count: items.length,
    hunkFingerprints: items.map(i => i.fingerprint),
    cids: items.map(i => i.cid),
    generation: opts.generation || 0,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureSelectionTarget(opts = {}) {
  const root = canonicalRoot(opts.root);
  const rootId = opts.rootId || sha256(root).slice(0, 12);
  const rel = normRel(opts.rel);
  const side = opts.side === 'old' ? 'old' : opts.side === 'file' ? 'file' : 'new';
  const fullText = String(opts.text ?? '');
  const slice = sliceUtf16Selection(fullText, opts.start, opts.end);
  const fullDigest = sha256(fullText);
  const selectionDigest = sha256(slice.text);
  const isDirty = !!opts.isDirty;
  const mismatched = isDirty || (opts.trackedDigest != null && opts.trackedDigest !== fullDigest);
  const target = {
    kind: 'selection',
    targetId: opts.targetId || `t-${sha256(`sel\0${rootId}\0${rel}\0${side}\0${slice.start.line}:${slice.start.character}-${slice.end.line}:${slice.end.character}`).slice(0, 10)}`,
    root,
    rootId,
    rel,
    label: opts.label || `${rel}:${slice.startLine}${slice.endLine > slice.startLine ? `-${slice.endLine}` : ''}`,
    docId: opts.docId || `${side}:${rootId}:${rel}`,
    side,
    version: Number.isInteger(opts.version) ? opts.version : 0,
    start: slice.start,
    end: slice.end,
    startLine: slice.startLine,
    endLine: slice.endLine,
    selectedText: slice.text,
    selectionDigest,
    fullDigest,
    isDirty,
    mismatched,
    statusLabel: isDirty ? 'Unsaved editor' : (mismatched ? 'Review uses the tracked disk version' : null),
    generation: opts.generation || 0,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureEmptyTarget({ root, rootId, rel, changeKind = 'created', generation = 0, label } = {}) {
  const canon = canonicalRoot(root);
  const rid = rootId || sha256(canon).slice(0, 12);
  const r = normRel(rel);
  const target = {
    kind: 'empty',
    targetId: `t-${sha256(`empty\0${rid}\0${r}\0${changeKind}`).slice(0, 10)}`,
    root: canon,
    rootId: rid,
    rel: r,
    label: label || r,
    changeKind,
    oldRange: null,
    newRange: null,
    baseDigest: sha256(''),
    workingDigest: sha256(''),
    generation,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureFeatureTarget({ root, rootId, question = '', trigger = '', scenario = '', docs = [], generation = 0 } = {}) {
  const canon = canonicalRoot(root);
  const rid = rootId || sha256(canon).slice(0, 12);
  const docList = docs.map(d => ({
    rel: normRel(d.rel),
    digest: d.digest || sha256(d.text ?? ''),
    version: d.version !== undefined ? d.version : null,
  })).sort((a, b) => a.rel.localeCompare(b.rel));
  const target = {
    kind: 'feature',
    targetId: `t-${sha256(`feat\0${rid}\0${question}\0${trigger}\0${scenario}`).slice(0, 10)}`,
    root: canon,
    rootId: rid,
    question: String(question),
    trigger: String(trigger),
    scenario: String(scenario),
    docs: docList,
    generation,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureHistoricalTarget({ repoId, revision, rel, side = 'old', startLine, endLine, text = '' } = {}) {
  const r = normRel(rel);
  const target = {
    kind: 'historical',
    targetId: `t-${sha256(`hist\0${repoId}\0${revision}\0${r}\0${startLine}\0${endLine}`).slice(0, 10)}`,
    repoId: String(repoId || ''),
    revision: String(revision || ''),
    rel: r,
    side,
    startLine: Number.isInteger(startLine) ? startLine : 1,
    endLine: Number.isInteger(endLine) ? endLine : 1,
    digest: sha256(text),
    immutable: true,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function captureDetachedTarget({ importId, text = '' } = {}) {
  const digest = sha256(text);
  const target = {
    kind: 'detached',
    targetId: `t-${sha256(`det\0${importId}\0${digest}`).slice(0, 10)}`,
    importId: String(importId || ''),
    digest,
    bound: false,
  };
  target.fingerprint = targetFingerprint(target);
  return target;
}

function targetFingerprint(t) {
  if (!t) return '';
  const payload = {
    kind: t.kind,
    rootId: t.rootId || '',
    rel: t.rel || '',
    cid: t.cid || '',
    at: t.at ?? '',
    hunkKey: t.hunkKey || null,
    changeKind: t.changeKind || '',
    baseDigest: t.baseDigest || '',
    workingDigest: t.workingDigest || '',
    duplicateCount: t.duplicateCount ?? '',
    twins: t.twins || null,
    hunkFingerprints: t.hunkFingerprints || null,
    side: t.side || '',
    version: t.version ?? '',
    start: t.start || null,
    end: t.end || null,
    selectionDigest: t.selectionDigest || '',
    fullDigest: t.fullDigest || '',
    question: t.question || '',
    trigger: t.trigger || '',
    scenario: t.scenario || '',
    docs: t.docs || null,
    repoId: t.repoId || '',
    revision: t.revision || '',
    startLine: t.startLine ?? '',
    endLine: t.endLine ?? '',
    importId: t.importId || '',
    digest: t.digest || '',
  };
  return sha256(JSON.stringify(payload));
}

function targetsEqual(a, b) {
  if (!a || !b) return false;
  return (a.fingerprint || targetFingerprint(a)) === (b.fingerprint || targetFingerprint(b));
}

// Check that every evidence entry still matches the host's current state.
// currentLookup(item) -> { exists, digest, version, denied, trusted } | null
function checkEvidenceFreshness(items = [], currentLookup) {
  for (const item of items) {
    if (!currentLookup) continue;
    const cur = currentLookup(item);
    if (!cur || cur.exists === false) return { ok: false, reason: 'Code changed. Refresh explanation', itemId: item.id };
    if (cur.trusted === false) return { ok: false, reason: 'Workspace trust changed', itemId: item.id, dropAll: true };
    if (cur.denied === true) return { ok: false, reason: 'Source is no longer permitted', itemId: item.id, dropAll: true };
    if (item.digest && cur.digest !== undefined && cur.digest !== item.digest) {
      return { ok: false, reason: 'Code changed. Refresh explanation', itemId: item.id };
    }
    if (item.version !== null && item.version !== undefined && cur.version !== null && cur.version !== undefined && cur.version !== item.version) {
      return { ok: false, reason: 'Code changed. Refresh explanation', itemId: item.id };
    }
  }
  return { ok: true, reason: null };
}

// Request-local evidence ledger (source facts, user requirements, author notes, commits/tests).
function createLedger() {
  const byId = new Map();
  let seq = 0;
  return {
    issue(entry) {
      const id = entry.id || `e${++seq}`;
      const record = {
        id,
        kind: entry.kind, // 'source' | 'requirement' | 'author' | 'commit' | 'test'
        root: entry.root ? canonicalRoot(entry.root) : '',
        rootAlias: entry.rootAlias || '',
        rel: entry.rel ? normRel(entry.rel) : '',
        label: String(entry.label || ''),
        side: entry.side || null, // 'old' | 'new' | 'file' | null
        startLine: Number.isInteger(entry.startLine) ? entry.startLine : null,
        endLine: Number.isInteger(entry.endLine) ? entry.endLine : null,
        startChar: Number.isInteger(entry.startChar) ? entry.startChar : null,
        endChar: Number.isInteger(entry.endChar) ? entry.endChar : null,
        text: String(entry.text ?? ''),
        digest: entry.digest || sha256(entry.text ?? ''),
        version: entry.version !== undefined ? entry.version : null,
        revision: entry.revision || null,
        sourceLabel: entry.sourceLabel || null,
        immutable: !!entry.immutable,
      };
      byId.set(id, record);
      return record;
    },
    get: id => byId.get(id) || null,
    all: () => [...byId.values()],
    // Export without host filesystem roots.
    toPublic: () => [...byId.values()].map(r => {
      const out = { id: r.id, kind: r.kind, label: r.label, text: r.text, digest: r.digest };
      if (r.rootAlias) out.rootAlias = r.rootAlias;
      if (r.rel) out.rel = r.rel;
      if (r.side) out.side = r.side;
      if (r.startLine != null) out.startLine = r.startLine;
      if (r.endLine != null) out.endLine = r.endLine;
      if (r.revision) out.revision = r.revision;
      if (r.sourceLabel) out.sourceLabel = r.sourceLabel;
      return out;
    }),
  };
}

module.exports = {
  sha256,
  normRel,
  isSafeRel,
  canonicalRoot,
  isWithinRoot,
  rootAlias,
  hunkSideRange,
  sliceUtf16Selection,
  captureHunkTarget,
  captureFileTarget,
  captureSelectionTarget,
  captureEmptyTarget,
  captureFeatureTarget,
  captureHistoricalTarget,
  captureDetachedTarget,
  targetFingerprint,
  targetsEqual,
  checkEvidenceFreshness,
  createLedger,
};
