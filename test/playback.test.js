'use strict';
const test = require('node:test'), assert = require('node:assert');
const { expandFilterQueue, computeFrameDiff, validateBlock } = require('../src/walkthrough/blocks');
const { PlaybackController } = require('../src/walkthrough/playback');
const { createLedger } = require('../src/walkthrough/evidence');

const BOUND_RECIPE = {
  id: 'queue-bound',
  type: 'trace',
  label: 'Does the current record reach the queue?',
  refs: ['eGuard', 'eAppend'],
  inputs: {
    items: [
      { id: 'A', unread: true },
      { id: 'B', unread: false },
      { id: 'C', unread: true },
    ],
  },
  recipe: {
    name: 'filterQueue',
    flag: 'unread',
    value: 'id',
    bindings: {
      guard: { ref: 'eGuard', line: 4 },
      append: { ref: 'eAppend', line: 5 },
    },
    predictItemId: 'B',
  },
};

function makeLedger() {
  const l = createLedger();
  l.issue({ id: 'eGuard', kind: 'source', rel: 'inbox.js', side: 'new', startLine: 4, endLine: 4, text: 'if (item.unread)' });
  l.issue({ id: 'eAppend', kind: 'source', rel: 'inbox.js', side: 'new', startLine: 5, endLine: 5, text: 'queue.push(item.id);' });
  return l;
}

test('T5.02: default queue trace has 6 frames, counts 0,1,1,1,2,2 and output A,C with no second append', () => {
  const trace = expandFilterQueue(BOUND_RECIPE, { ledger: makeLedger() });
  assert.equal(trace.frames.length, 6);
  assert.deepEqual(trace.frames.map(f => f.structures.find(s => s.id === 'count').value), [0, 1, 1, 1, 2, 2]);
  assert.deepEqual(trace.frames.map(f => f.line), [4, 5, 4, 4, 5, 5]);
  assert.deepEqual(trace.output, { queue: ['A', 'C'], count: 2 });
  assert.equal(trace.frames[5].op, 'inspect');
  assert.deepEqual(trace.frames[5].structures.find(s => s.id === 'queue').value, ['A', 'C']);
});

test('T5.03: all-false preserves bindings; turning B on inserts at line 5; empty input has 1 frame', () => {
  const l = makeLedger();
  const allowedRefs = new Set(['eGuard', 'eAppend']);
  const allFalse = {
    ...BOUND_RECIPE,
    inputs: { items: [{ id: 'A', unread: false }, { id: 'B', unread: false }] },
  };
  const r1 = validateBlock(allFalse, { ledger: l, allowedRefs, stopSpan: { startLine: 3, endLine: 5 } });
  assert.equal(r1.ok, true);
  assert.equal(r1.block.frames.length, 3);
  assert.deepEqual(r1.block.output, { queue: [], count: 0 });
  const pc = new PlaybackController(r1.block);
  const res = pc.flipUnread('B');
  assert.equal(res.ok, true);
  assert.equal(pc.trace.frames.some(f => f.id === 'append:B' && f.line === 5), true);

  const empty = expandFilterQueue({ ...BOUND_RECIPE, inputs: { items: [] }, recipe: { ...BOUND_RECIPE.recipe, predictItemId: undefined } });
  assert.equal(empty.frames.length, 1);
  assert.deepEqual(empty.output, { queue: [], count: 0 });

  // Detached example has no invented lines or refs.
  const det = expandFilterQueue({
    id: 'det-q', type: 'trace', label: 'Detached', refs: [],
    inputs: { items: [{ id: 'A', unread: true }] },
    recipe: { name: 'filterQueue', flag: 'unread', value: 'id' },
  });
  assert.ok(det.frames.every(f => f.line === null && f.ref === null));
});

test('T5.04: equal values without stable itemIds report Origin unknown; tracked ids preserve identity', () => {
  const prev = { structures: [{ id: 'arr', kind: 'array', label: 'a', value: [5, 5] }] };
  const cur = { structures: [{ id: 'arr', kind: 'array', label: 'a', value: [5] }] };
  const d1 = computeFrameDiff(prev, cur);
  assert.equal(d1.arr.origin, 'Origin unknown');

  const prevTracked = { structures: [{ id: 'q', kind: 'queue', label: 'Q', value: ['A', 'B'], itemIds: ['A', 'B'] }] };
  const curTracked = { structures: [{ id: 'q', kind: 'queue', label: 'Q', value: ['B'], itemIds: ['B'] }] };
  const d2 = computeFrameDiff(prevTracked, curTracked);
  assert.deepEqual(d2.q.removed, ['A']);
  assert.deepEqual(d2.q.added, []);
  assert.deepEqual(d2.q.moved, [{ id: 'B', from: 1, to: 0 }]);
});

test('T5.05: prediction at B guard strips answers, output and branch-leaking total before reveal', () => {
  const trace = expandFilterQueue(BOUND_RECIPE);
  const pc = new PlaybackController(trace);
  pc.next(); // guard A -> append A
  pc.next(); // append A -> guard B (hidden!)
  const hiddenProj = pc.project();
  assert.equal(hiddenProj.frameId, 'guard:B');
  assert.equal(hiddenProj.hidden, true);
  assert.equal(hiddenProj.positionLabel, 'Frame 3'); // total hidden
  assert.equal(hiddenProj.visibleTotal, 3);
  assert.equal(hiddenProj.output, undefined);
  assert.equal(hiddenProj.note, '');
  assert.ok(!JSON.stringify(hiddenProj).includes('correctId'));
  assert.ok(!JSON.stringify(hiddenProj).includes('skips the append'));
  // Choosing Yes reveals frame 3 once with neutral explanation and no score.
  const rev = pc.reveal('yes');
  assert.equal(rev.hidden, false);
  assert.equal(rev.frameIndex, 2);
  assert.match(rev.caption, /Try changing that flag/);
  // Repeated reveal is a no-op; Skip questions exposes explanations immediately.
  const rev2 = pc.reveal('no');
  assert.equal(rev2.frameIndex, 2);
  const pcSkip = new PlaybackController(trace, { questionsEnabled: false });
  pcSkip.seek('guard:B');
  assert.equal(pcSkip.project().hidden, false);
});

test('T5.06: Try B as unread pauses at changed guard B, shows paired append vs skipped, and Reset restores', () => {
  const trace = expandFilterQueue(BOUND_RECIPE);
  const pc = new PlaybackController(trace);
  pc.seek('guard:B');
  const origBefore = pc.project();
  const res = pc.flipUnread('B');
  assert.equal(res.ok, true);
  const atGuard = res.projection;
  assert.equal(atGuard.frameId, 'guard:B');
  assert.equal(atGuard.hidden, false); // shortcut reveals the changed input
  assert.deepEqual(atGuard.structures.find(s => s.id === 'queue').value, ['A']);
  assert.equal(atGuard.output, undefined);
  assert.equal(atGuard.paired.originalOutput, undefined);
  // Advance to B's new append: original shows skipped, NOT C's guard!
  const atAppend = pc.next();
  assert.equal(atAppend.frameId, 'append:B');
  assert.deepEqual(atAppend.structures.find(s => s.id === 'queue').value, ['A', 'B']);
  assert.equal(atAppend.paired.originalFrame.skipped, true);
  // Advance to final 7th frame: both outputs appear side by side.
  pc.seek(6);
  const fin = pc.project();
  assert.deepEqual(fin.output, { queue: ['A', 'B', 'C'], count: 3 });
  assert.deepEqual(fin.paired.originalOutput, { queue: ['A', 'C'], count: 2 });
  // Reset restores exact original frame.
  const restored = pc.reset();
  assert.equal(restored.frameId, origBefore.frameId);
  assert.equal(restored.isTrial, false);
});

test('T5.07: filtered event list retains A effects; exiting filter keeps current event', () => {
  const trace = expandFilterQueue(BOUND_RECIPE);
  const pc = new PlaybackController(trace);
  pc.flipUnread('B');
  pc.inspect('B', 'item');
  const p = pc.project();
  assert.deepEqual(p.filteredEvents.map(e => e.id), ['guard:B', 'append:B']);
  assert.match(p.positionLabel, /B · event 1 of 2 · full frame 3 of 7/);
  assert.deepEqual(p.structures.find(s => s.id === 'queue').value, ['A']);
  pc.inspect('B', 'all');
  assert.equal(pc.project().frameId, 'guard:B');
});

test('T5.08 & T5.10: single timer pauses on hide, never auto-advances on ready, emits settled announce', () => {
  let scheduled = [];
  let nextId = 1;
  const setTimer = (fn, ms) => { const id = nextId++; scheduled.push({ id, fn, ms }); return id; };
  const clearTimer = id => { scheduled = scheduled.filter(t => t.id !== id); };
  const trace = expandFilterQueue(BOUND_RECIPE);
  const pc = new PlaybackController(trace, { setTimer, clearTimer });
  pc.seek('guard:B');
  pc.reveal('no');
  pc.play();
  assert.equal(scheduled.length, 1);
  assert.equal(pc.project().playing, true);
  // Hide cancels timer immediately.
  const rem = pc.onHide();
  assert.equal(scheduled.length, 0);
  assert.equal(pc.project().playing, false);
  assert.ok(rem.reminder);
  // Ready does NOT restart playback or move frame.
  const ready = pc.onReady();
  assert.equal(ready.frameId, 'guard:B');
  assert.equal(ready.playing, false);
  assert.equal(scheduled.length, 0);
  assert.match(ready.announce, /Frame 3 of 6/);
  pc.dispose();
});
