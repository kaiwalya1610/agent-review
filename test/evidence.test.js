'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const E = require('../src/walkthrough/evidence');

test('identical relative paths in two roots produce distinct targets and fingerprints', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-ev-')));
  const r1 = path.join(tmp, 'rootA'), r2 = path.join(tmp, 'rootB');
  fs.mkdirSync(r1); fs.mkdirSync(r2);
  const base = { path: 'src/pay.js', label: 'pay.js', cid: 'c1', kind: 'modified', hunk: { oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2, oldText: 'a\n', newText: 'b\n' } };
  const t1 = E.captureHunkTarget({ ...base, root: r1 });
  const t2 = E.captureHunkTarget({ ...base, root: r2 });
  assert.notEqual(t1.rootId, t2.rootId);
  assert.notEqual(t1.targetId, t2.targetId);
  assert.notEqual(t1.fingerprint, t2.fingerprint);
  assert.equal(E.targetsEqual(t1, t2), false);
  assert.equal(E.targetsEqual(t1, E.captureHunkTarget({ ...base, root: r1 })), true);
  assert.deepEqual(t1.oldRange, { startLine: 2, endLine: 2 });
  assert.deepEqual(t1.newRange, { startLine: 2, endLine: 2 });
});

test('deletion, creation, insertion, removal and empty whole-file targets preserve empty sides', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-ev2-')));
  const del = E.captureHunkTarget({ root: tmp, path: 'old.js', cid: 'd1', kind: 'deleted', hunk: { oldStart: 0, oldEnd: 3, newStart: 0, newEnd: 0, oldText: 'a\nb\nc\n', newText: '' } });
  assert.deepEqual(del.oldRange, { startLine: 1, endLine: 3 });
  assert.equal(del.newRange, null);
  assert.equal(del.at, 0);

  const cr = E.captureHunkTarget({ root: tmp, path: 'new.js', cid: 'n1', kind: 'created', hunk: { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 2, oldText: '', newText: 'x\ny\n' } });
  assert.equal(cr.oldRange, null);
  assert.deepEqual(cr.newRange, { startLine: 1, endLine: 2 });

  const emp = E.captureEmptyTarget({ root: tmp, rel: 'empty.txt', changeKind: 'created' });
  assert.equal(emp.kind, 'empty');
  assert.equal(emp.oldRange, null);
  assert.equal(emp.newRange, null);
});

test('dirty selection ending at column zero with emoji preserves exact UTF-16 range and never widens', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-ev3-')));
  const text = 'line0 😀 ok\nline1\nline2\n';
  const trackedDigest = E.sha256('line0 old\nline1\nline2\n');
  // Select from emoji start (col 6) through end of line 0, stopping at line 1 col 0.
  const sel = E.captureSelectionTarget({
    root: tmp, rel: 'src/a.js', side: 'new', version: 3, text,
    start: { line: 0, character: 6 }, end: { line: 1, character: 0 },
    isDirty: true, trackedDigest,
  });
  assert.equal(sel.selectedText, '😀 ok');
  assert.equal(sel.startLine, 1);
  assert.equal(sel.endLine, 1); // must NOT widen to line 2
  assert.deepEqual(sel.start, { line: 0, character: 6 });
  assert.deepEqual(sel.end, { line: 1, character: 0 });
  assert.equal(sel.isDirty, true);
  assert.equal(sel.mismatched, true);
  assert.equal(sel.statusLabel, 'Unsaved editor');

  // Clean buffer that differs from tracked disk digest gets disk-version warning.
  const cleanMismatch = E.captureSelectionTarget({
    root: tmp, rel: 'src/a.js', side: 'new', version: 4, text,
    start: { line: 0, character: 0 }, end: { line: 0, character: 5 },
    isDirty: false, trackedDigest,
  });
  assert.equal(cleanMismatch.selectedText, 'line0');
  assert.equal(cleanMismatch.mismatched, true);
  assert.equal(cleanMismatch.statusLabel, 'Review uses the tracked disk version');
});

test('file, feature, historical, detached targets and twin count differences', () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-ev4-')));
  const h1 = { root: tmp, path: 'a.js', cid: 'x:0', kind: 'modified', hunk: { oldStart: 0, oldEnd: 1, newStart: 0, newEnd: 1, oldText: 'a\n', newText: 'b\n' } };
  const tTwo = E.captureHunkTarget(h1, { duplicateCount: 2, twins: ['x:0', 'x:1'] });
  const tOne = E.captureHunkTarget(h1, { duplicateCount: 1, twins: ['x:0'] });
  assert.equal(E.targetsEqual(tTwo, tOne), false);

  const fileT = E.captureFileTarget({ root: tmp, path: 'a.js', id: 'f1', kind: 'modified' }, [h1]);
  assert.equal(fileT.kind, 'file'); assert.equal(fileT.count, 1);

  const feat = E.captureFeatureTarget({ root: tmp, question: 'How does Reject work?', trigger: 'Reject', docs: [{ rel: 'src/a.js', text: 'const x = 1;' }] });
  assert.equal(feat.kind, 'feature');

  const hist = E.captureHistoricalTarget({ repoId: 'repo1', revision: 'abc123', rel: 'src/a.js', startLine: 2, endLine: 4, text: 'old' });
  assert.equal(hist.immutable, true); assert.equal(hist.kind, 'historical');

  const det = E.captureDetachedTarget({ importId: 'imp-1', text: '{"version":1}' });
  assert.equal(det.bound, false); assert.equal(det.kind, 'detached');
});

test('path safety and ledger public export hide host roots', () => {
  assert.equal(E.isSafeRel('src/a.js'), true);
  assert.equal(E.isSafeRel('../secret'), false);
  assert.equal(E.isSafeRel('/etc/passwd'), false);
  assert.equal(E.isSafeRel('a\0b'), false);

  const ledger = E.createLedger();
  ledger.issue({ id: 'e1', kind: 'source', root: '/tmp/secret-root', rootAlias: 'app#1', rel: 'src/a.js', side: 'new', startLine: 2, endLine: 2, text: 'if (x >= 500)' });
  const pub = ledger.toPublic();
  assert.equal(pub.length, 1);
  assert.equal('root' in pub[0], false);
  assert.equal(pub[0].rootAlias, 'app#1');
  assert.equal(pub[0].rel, 'src/a.js');
});

test('source stops use only the host path, active root, and sent line bounds', () => {
  const { sourceStops } = require('../src/walkthrough/stops');
  const root = fs.realpathSync(__dirname), ledger = E.createLedger();
  const ev = ledger.issue({ root, rel: 'evidence.test.js', kind: 'source', side: 'old', startLine: 2, endLine: 9 });
  const draft = { ledger, request: { evidence: [{ ...ev, endLine: 5 }] } };
  const stop = { anchor: ev.id, startLine: 3, endLine: 4, file: '/other', title: 'Read', explanation: 'Look here.' };
  const answer = { stops: [stop, { ...stop, anchor: 'missing' }, { ...stop, endLine: 7 }, { ...stop, startLine: 1 }] };
  const stops = sourceStops(draft, answer, new Set([root]));
  assert.equal(stops.length, 1);
  assert.equal(stops[0].file, __filename);
  assert.equal(stops[0].location, 'evidence.test.js:3–4 (before)');
  assert.deepEqual(sourceStops(draft, answer, new Set()), []);
  assert.equal(sourceStops(draft, {}, new Set([root]))[0].end, 5);
});

test('CRLF selections preserve partial columns and detect changed text', () => {
  const { matchesSource } = require('../src/walkthrough/stops');
  const text = 'foo 😀 bar\r\nsecond line\r\n';
  const doc = { lineCount: 3, lineAt: i => ({ text: text.split('\r\n')[i] }) };
  for (const character of [0, 3]) {
    const range = E.sliceUtf16Selection(text, { line: 0, character: 4 }, { line: 1, character });
    const ev = { ...range, startChar: 4, endChar: character || null };
    assert.equal(matchesSource(doc, ev), true);
    assert.equal(matchesSource(doc, { ...ev, text: 'stale' }), false);
  }
});
