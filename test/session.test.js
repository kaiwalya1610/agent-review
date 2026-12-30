'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { WalkthroughSession, MAX_NESTED, MAX_QUESTION_DRAFT, MAX_NUMERIC_DRAFT } = require('../src/walkthrough/session');
const { captureHunkTarget, sha256 } = require('../src/walkthrough/evidence');

function makeFixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-ses-')));
  const target = captureHunkTarget({
    root, path: 'src/pay.js', cid: 'pay:0', kind: 'modified',
    hunk: { oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2, oldText: 'if (amount >= 1000)\n', newText: 'if (amount >= 500)\n' },
  }, { duplicateCount: 2, twins: ['pay:0', 'pay:1'] });
  const evidence = [
    { id: 'e1', kind: 'source', root, rel: 'src/pay.js', side: 'new', digest: sha256('if (amount >= 500)\n'), version: 1 },
    { id: 'e2', kind: 'source', root, rel: 'src/caller.js', side: 'new', digest: sha256('call(pay)'), version: 1 },
  ];
  const s = new WalkthroughSession({ roots: [root] });
  s.start({ mode: 'change', target, evidence });
  return { s, root, target, evidence };
}

test('twin disappearance invalidates a pending request and blocks late response', () => {
  const { s, root, target } = makeFixture();
  const req = s.beginRequest({ target });
  const beforeRev = s.revision;
  assert.equal(s.onEnvironmentChange({ kind: 'file', root, rel: 'src/unrelated.js', digest: 'xyz' }), false);
  assert.equal(s.status, 'waiting');
  assert.equal(s.onEnvironmentChange({ kind: 'twin', root, rel: 'src/pay.js' }), true);
  assert.equal(s.status, 'stale');
  assert.ok(s.revision > beforeRev);
  const res = s.applyResponse({ requestId: req.requestId, scopeId: req.scopeId, view: { title: 'late' } });
  assert.equal(res.ok, false);
  assert.equal(s.view, null);
});

test('changing an included caller invalidates the session and blocks attachment', () => {
  const { s, root } = makeFixture();
  const req = s.beginRequest();
  // Same digest does not invalidate.
  assert.equal(s.onEnvironmentChange({ kind: 'file', root, rel: 'src/caller.js', digest: sha256('call(pay)') }), false);
  // Changed digest on included caller invalidates.
  assert.equal(s.onEnvironmentChange({ kind: 'file', root, rel: 'src/caller.js', digest: sha256('call(other)') }), true);
  assert.equal(s.status, 'stale');
  const res = s.applyResponse({ requestId: req.requestId, scopeId: req.scopeId, view: { title: 'late caller' } });
  assert.equal(res.ok, false);
  assert.equal(s.view, null);
});

test('cancellation, superseded request and mismatched scope cannot resurrect view', () => {
  const { s } = makeFixture();
  const r1 = s.beginRequest();
  assert.equal(s.cancelRequest(r1.requestId), true);
  assert.equal(s.applyResponse({ requestId: r1.requestId, scopeId: r1.scopeId, view: { title: 'cancelled' } }).ok, false);

  const r2 = s.beginRequest();
  const r3 = s.beginRequest();
  assert.equal(s.applyResponse({ requestId: r2.requestId, scopeId: r2.scopeId, seq: r2.seq, view: { title: 'old' } }).ok, false);
  assert.equal(s.applyResponse({ requestId: r3.requestId, scopeId: 'wrong-scope', view: { title: 'bad scope' } }).ok, false);
  assert.equal(s.applyResponse({ requestId: r3.requestId, scopeId: r3.scopeId, seq: r3.seq, view: { title: 'fresh', currentStopId: 's1' } }).ok, true);
  assert.equal(s.view.title, 'fresh');
  assert.equal(s.status, 'ready');
});

test('trust loss, root removal and new denial drop content entirely', () => {
  const f1 = makeFixture();
  f1.s.view = { title: 'secret' };
  f1.s.onEnvironmentChange({ kind: 'trustLost' });
  assert.equal(f1.s.view, null); assert.equal(f1.s.previousView, null); assert.equal(f1.s.target, null);

  const f2 = makeFixture();
  f2.s.view = { title: 'secret' };
  f2.s.onEnvironmentChange({ kind: 'rootRemoved', root: f2.root });
  assert.equal(f2.s.view, null); assert.equal(f2.s.target, null);

  const f3 = makeFixture();
  f3.s.view = { title: 'secret' };
  f3.s.onEnvironmentChange({ kind: 'denied', rel: 'src/caller.js' });
  assert.equal(f3.s.view, null); assert.equal(f3.s.target, null);
});

test('savePresentation, hide/restore and disposed view instance protection', () => {
  const { s } = makeFixture();
  s.view = { currentStopId: 'stop-1', title: 'Guard' };
  const v1 = s.issueViewInstance();
  const revBefore = s.revision;
  const longQ = 'q'.repeat(MAX_QUESTION_DRAFT + 100);
  const longN = '9'.repeat(MAX_NUMERIC_DRAFT + 20);
  assert.equal(s.savePresentation({ sessionId: s.sessionId, viewInstanceId: v1, stopId: 'stop-1', draftSeq: 2, questionDraft: longQ, numericDraft: longN, selectionStart: 1, selectionEnd: 4, scrollAnchor: 240, controlId: 'wt|ask' }, v1), true);
  assert.equal(s.revision, revBefore); // local draft does not advance walkthrough revision
  assert.equal(s.presentation.questionDraft.length, MAX_QUESTION_DRAFT);
  assert.equal(s.presentation.numericDraft.length, MAX_NUMERIC_DRAFT);
  // Out-of-order lower draftSeq ignored
  assert.equal(s.savePresentation({ sessionId: s.sessionId, viewInstanceId: v1, stopId: 'stop-1', draftSeq: 1, questionDraft: 'old' }, v1), false);
  // Hide twice preserves reminder
  s.onHide({ stopId: 'stop-1', frameId: 'f3', frameIndex: 2, revealed: false, reminder: 'A is in the queue. You were checking B.', question: 'Will B join it?', nextAction: 'Show answer' });
  assert.equal(s.resume.revealed, false);
  s.onHide({ stopId: 'stop-1', frameId: 'f3', frameIndex: 2, revealed: false, reminder: 'A is in the queue. You were checking B.', question: 'Will B join it?', nextAction: 'Show answer' });
  assert.equal(s.resume.cycle, 2);

  // Dispose v1, issue v2 on ready: v1 can no longer overwrite presentation.
  s.disposeView(v1);
  const r = s.onReady();
  assert.notEqual(r.viewInstanceId, v1);
  assert.equal(r.presentation.selectionStart, 1);
  assert.equal(r.presentation.selectionEnd, 4);
  assert.equal(s.savePresentation({ sessionId: s.sessionId, viewInstanceId: v1, draftSeq: 99, questionDraft: 'evil' }, v1), false);
  assert.equal(s.presentation.questionDraft.length, MAX_QUESTION_DRAFT);
});

test('nested return stack caps at MAX_NESTED', () => {
  const { s } = makeFixture();
  for (let i = 0; i < MAX_NESTED; i++) assert.equal(s.pushNested({ id: i }), true);
  assert.equal(s.pushNested({ id: 'overflow' }), false);
  assert.equal(s.popNested().id, MAX_NESTED - 1);
});

test('origin save preserves guide returnStack without clearing it', () => {
  const { s } = makeFixture();
  const origin = { guide: { active: true, order: ['a', 'b'], cid: 'b', view: 'rel', done: false, returnStack: ['a'] }, focusCid: 'b', filters: { filter: 'risk' }, expanded: ['r\0a'], scrollAnchor: 120, controlId: 'changeAccept|b' };
  s.saveOrigin(origin);
  origin.guide.returnStack.push('mutated');
  assert.deepEqual(s.origin.guide.returnStack, ['a']);
  assert.equal(s.origin.filters.filter, 'risk');
});

test('2.6: saveOrigin copies guide.only without sharing the Set', () => {
  const { s } = makeFixture();
  const only = new Set(['f1']);
  s.saveOrigin({ guide: { active: true, order: ['a'], only } });
  only.add('f2');
  assert.deepEqual([...s.origin.guide.only], ['f1']);
});

test('2.8: projection sets ended only after end() and clears it on re-entering or starting', () => {
  const { s } = makeFixture();
  assert.equal(s.start({ mode: 'explore' }).ended, undefined);
  assert.equal(s.setMode('inbox').ended, undefined);
  assert.equal(s.setMode('explore').ended, undefined);
  assert.equal(s.end().ended, true);
  // resumeReview({ end: true }) calls end() then setMode('inbox'): ended stays true until a walkthrough resumes/starts.
  assert.equal(s.setMode('inbox').ended, true);
  assert.equal(s.setMode('explore').ended, undefined);
  assert.equal(s.end().ended, true);
  assert.equal(s.start({ mode: 'explore' }).ended, undefined);
});
