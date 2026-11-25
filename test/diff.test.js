'use strict';
const test = require('node:test'), assert = require('node:assert');
const { diff, acceptHunk, rejectHunk, rebase, findHunk } = require('../src/diff');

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
test('findHunk picks the nearest identical hunk', () => {
  const hs = diff('a\nx\nb\nc\nd\nx\ne\n', 'a\ny\nb\nc\nd\ny\ne\n');
  assert.equal(findHunk(hs, { oldText: 'x\n', newText: 'y\n', newStart: 6 }).newStart, 5);
  assert.equal(findHunk(hs, { oldText: 'q', newText: 'y\n', newStart: 0 }), undefined);
});
test('large rewrite finishes quickly', () => {
  const A = Array.from({ length: 20000 }, (_, i) => 'a' + i).join('\n'), B = Array.from({ length: 20000 }, (_, i) => 'b' + i).join('\n');
  const t = Date.now(); assert.equal(diff(A, B).length, 1); assert.ok(Date.now() - t < 5000, `${Date.now() - t}ms`);
});
