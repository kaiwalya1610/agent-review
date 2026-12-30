'use strict';
const test = require('node:test'), assert = require('node:assert');
const { diff, acceptHunk, rejectHunk, acceptLines, rejectLines, rebase, hunkKey, hunkKeys, findHunk } = require('../src/diff');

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

test('3.6: property — deciding line ranges of changes with or without final newline never glues lines and reaches target', () => {
  const lineSet = s => new Set(s === '' ? [] : s.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'));
  const checkLines = (text, allowed, ctx) => {
    for (const l of lineSet(text)) assert.ok(allowed.has(l), `invented/glued line ${JSON.stringify(l)} in ${JSON.stringify(text)} (${ctx})`);
  };

  // Explicit no-EOL repros first (LF and CRLF).
  assert.deepEqual(acceptLines('x\nfoo', 'x\nfoo\nbar', 2, 2), { baseline: 'x\nfoo\nbar', current: 'x\nfoo\nbar', changed: 1 });
  assert.deepEqual(acceptLines('x\r\nfoo', 'x\r\nfoo\r\nbar', 2, 2), { baseline: 'x\r\nfoo\r\nbar', current: 'x\r\nfoo\r\nbar', changed: 1 });
  assert.deepEqual(rejectLines('a\nb\nc\n', 'a\nX', 2, 2, 'original'), { baseline: 'a\nb\nc\n', current: 'a\nX\nc\n', changed: 1 });
  assert.deepEqual(rejectLines('a\nb', 'a\nX\nY\n', 1, 1, 'original'), { baseline: 'a\nb', current: 'a\nb\nX\nY\n', changed: 1 });

  // Seeded property test across files with and without final newline, LF and CRLF.
  let seed = 42;
  const r = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const pool = ['alpha', 'beta', 'gamma', 'delta', 'eps'];
  for (let t = 0; t < 250; t++) {
    const eol = r(4) === 0 ? '\r\n' : '\n';
    const gen = () => {
      const len = r(9);
      return len ? Array.from({ length: len }, () => pool[r(pool.length)]).join(eol) + (r(2) ? eol : '') : '';
    };
    const A = gen(), B = gen();
    const allowed = new Set([...lineSet(A), ...lineSet(B)]);

    for (const action of ['accept', 'reject']) {
      let base = A, cur = B;
      for (let step = 0; step < 60; step++) {
        const hs = diff(base, cur);
        if (!hs.length) break;
        const h = hs[r(hs.length)];
        const fn = action === 'accept' ? acceptLines : rejectLines;
        let res;
        if (h.newEnd > h.newStart) {
          const span = h.newEnd - h.newStart;
          const a = h.newStart + r(span), b = h.newStart + r(span);
          res = fn(base, cur, Math.min(a, b), Math.max(a, b), 'modified');
        } else {
          // Pure deletion: decide either via modified anchor or an original line range.
          if (r(2)) {
            res = fn(base, cur, h.newStart, h.newStart, 'modified');
          } else {
            const span = h.oldEnd - h.oldStart;
            const a = h.oldStart + r(span), b = h.oldStart + r(span);
            res = fn(base, cur, Math.min(a, b), Math.max(a, b), 'original');
          }
        }
        assert.ok(res.changed > 0, `expected progress on ${JSON.stringify([A, B, base, cur, action])}`);
        base = res.baseline;
        cur = res.current;
        checkLines(base, allowed, `${action} base t=${t}`);
        checkLines(cur, allowed, `${action} cur t=${t}`);
      }
      assert.equal(base, cur, `did not converge for ${action} on ${JSON.stringify([A, B])}`);
      assert.equal(base, action === 'accept' ? B : A, `wrong final text for ${action} on ${JSON.stringify([A, B])}`);
    }

    // Also test original-side partial reject on replacement hunks never invents/glues lines.
    const hs0 = diff(A, B);
    for (const h of hs0) {
      if (h.oldEnd > h.oldStart) {
        const at = h.oldStart + r(h.oldEnd - h.oldStart);
        const res = rejectLines(A, B, at, at, 'original');
        checkLines(res.current, allowed, `orig reject t=${t}`);
      }
    }
  }
});
