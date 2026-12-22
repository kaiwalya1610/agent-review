'use strict';
const test = require('node:test'), assert = require('node:assert');
const { diff, acceptHunk, rejectHunk, rebase, hunkKey, hunkKeys, findHunk } = require('../src/diff');

test('simple edit is one hunk', () => {
  const [h, ...rest] = diff('a\nb\nc\n', 'a\nB\nc\n');
  assert.equal(rest.length, 0);
  assert.deepEqual([h.oldText, h.newText, h.newStart], ['b\n', 'B\n', 1]);
});
test('CRLF and missing final newline survive', () => {
  const o = 'a\r\nb\r\nc', n = 'a\r\nX\r\nc\r\n';
  let cur = n; for (const h of diff(o, n).reverse()) cur = rejectHunk(cur, h);
  assert.equal(cur, o);
});
test('create from empty and delete everything', () => {
  assert.equal(diff('', 'a\nb\n').length, 1);
  assert.equal(rejectHunk('', diff('a\n', '')[0]), 'a\n');
});
test('random: accepting or rejecting in any order converges', () => {
  let seed = 7; const r = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let t = 0; t < 1500; t++) {
    const gen = () => Array.from({ length: r(14) }, () => 'abcde'[r(5)]).join('\n') + (r(2) ? '\n' : '');
    const A = gen(), B = gen();
    let base = A, cur = B;
    for (let g = 0; g < 100; g++) {
      const hs = diff(base, cur); if (!hs.length) break;
      const h = hs[r(hs.length)];
      if (r(2)) base = acceptHunk(base, h); else cur = rejectHunk(cur, h);
    }
    assert.equal(base, cur, JSON.stringify([A, B]));
    let all = A; for (const h of diff(A, B).reverse()) all = acceptHunk(all, h);
    assert.equal(all, B);
    let none = B; for (const h of diff(A, B).reverse()) none = rejectHunk(none, h);
    assert.equal(none, A);
  }
});
test('rebase: user edit elsewhere joins baseline, agent change stays pending', () => {
  const base = '1\n2\n3\n4\n5\n6\n7\n', agent = '1\nX\nY\n3\n4\n5\n6\n7\n', user = agent.replace('6\n', 'six\n').replace('1\n', 'one\nuno\n');
  const b = rebase(base, agent, user);
  // line 1 touches the agent change, so it stays pending with it
  assert.equal(b, '1\n2\n3\n4\n5\nsix\n7\n');
});
test('rebase: user edit before the agent change', () => {
  assert.equal(rebase('1\n2\n3\n4\n5\n', '1\n2\n3\n4\nX\n', 'one\n2\n3\n4\nX\n'), 'one\n2\n3\n4\n5\n');
});
test('rebase: user edit on the agent change stays pending', () => {
  assert.equal(rebase('a\nb\nc\n', 'a\nB\nc\n', 'a\nBB\nc\n'), 'a\nb\nc\n');
});
test('findHunk tells identical hunks apart by place, and follows a lone one anywhere', () => {
  const old = 'a\nx\nb\nc\nd\nx\ne\n', now = 'a\ny\nb\nc\nd\ny\ne\n';
  const hs = diff(old, now), [first, second] = hs.map(h => hunkKey(h, hs));
  assert.ok(first.twin && second.twin);
  assert.equal(findHunk(hs, first), hs[0]); assert.equal(findHunk(hs, second), hs[1]);
  assert.equal(findHunk(hs, { oldText: 'q', newText: 'y\n', newStart: 0 }), undefined);
  assert.equal(findHunk(hs, { oldText: 'x\n', newText: 'y\n', newStart: 6 }), undefined); // nearest is a guess, not an answer
  // Lines added above by the agent, or accepted above: one side of the hunk has not moved.
  const below = diff(old, 'n1\nn2\n' + now);
  assert.equal(findHunk(below, second).newStart, 7); assert.equal(findHunk(below, first).newStart, 3);
  const accepted = diff('n1\nn2\n' + old, 'n1\nn2\n' + now);
  assert.equal(findHunk(accepted, hunkKey(below[2], below)).oldStart, 7);
  // The first was decided; a button still showing it must not decide the second.
  for (const left of [diff(acceptHunk(old, hs[0]), now), diff(old, rejectHunk(now, hs[0]))]) {
    assert.equal(left.length, 1);
    assert.equal(findHunk(left, first), undefined); assert.equal(findHunk(left, second), left[0]);
  }
  // No twin when drawn and none now: the text is enough, wherever it moved.
  const one = diff('a\nx\n', 'a\ny\n'), moved = diff('1\n2\na\nx\n', '1\n2\na\ny\n');
  assert.equal(findHunk(moved, hunkKey(one[0], one)), moved[0]);
});
test('findHunk ignores the byte order mark an editor hides, and keeps it in the result', () => {
  const real = diff('\uFEFFa\nb\n', '\uFEFFA\nb\n'), shown = diff('a\nb\n', 'A\nb\n');
  assert.equal(findHunk(real, hunkKey(shown[0], shown)), real[0]);
  assert.equal(acceptHunk('\uFEFFa\nb\n', real[0]), '\uFEFFA\nb\n');
});
test('large rewrite finishes quickly', () => {
  const A = Array.from({ length: 20000 }, (_, i) => 'a' + i).join('\n'), B = Array.from({ length: 20000 }, (_, i) => 'b' + i).join('\n');
  const t = Date.now(); assert.equal(diff(A, B).length, 1); assert.ok(Date.now() - t < 5000, `${Date.now() - t}ms`);
});

test('hunkKeys equals the per-hunk key on duplicates, repeats, empty sides and delimiter text', () => {
  const h = (oldText, newText, oldStart = 0, newStart = 0) => ({ oldText, newText, oldStart, newStart, oldEnd: 0, newEnd: 0 });
  const twice = h('a', 'b'), moved = h('x', 'y', 4, 9);
  for (const hs of [
    [], [twice], [twice, twice], [twice, h('a', 'b', 2, 2)], [twice, twice, h('a', 'b', 2, 2)],
    [h('', 'n'), h('n', ''), h('', ''), h('', 'n', 5, 5)],
    [moved, h('x', 'y', 1, 1), h('x', 'z')],
    [h('a|b', 'c'), h('a', 'b|c'), h('a\0', 'b'), h('a', '\0b'), h('__proto__', 'constructor'), h('a","b', '')],
    diff('a\nb\nc\na\nb\n', 'a\nB\nc\na\nB\n'),
  ]) assert.deepEqual(hunkKeys(hs), hs.map(x => hunkKey(x, hs)));
});
test('hunkKeys reads each hunk a fixed number of times', () => {
  let reads = 0;
  const hs = Array.from({ length: 1000 }, (_, i) => ({ get oldText() { reads++; return `old${i}`; }, newText: 'n', oldStart: i, newStart: i }));
  hunkKeys(hs);
  assert.ok(reads <= 4000, `${reads} reads`);
});
