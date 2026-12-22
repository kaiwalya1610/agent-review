'use strict';
const test = require('node:test'), assert = require('node:assert');
const { diff } = require('../src/diff');
const { analyzeChange } = require('../src/insights');
const B = require('../src/walkthrough/blocks');

const wrap = (cmp, tail = '') => `function f(amount) {\n  if (${cmp})${tail ? ` ${tail}` : ''} {\n    return 1;\n  }\n}\n`;
// The real pipeline: diff, then analyzeChange, exactly as the extension builds a change.
const change = (a, b, { path = 'src/pay.js', kind = 'modified', symbol = 'f' } = {}) => {
  const hunk = diff(a, b)[0], analysis = analyzeChange({ path, kind, hunk, symbol });
  return { kind, hunk, analysis };
};
const pay = (o, n) => B.describeChange(change(wrap(o), wrap(n)));
const GE = pay('amount >= 1000', 'amount >= 500');

test('pure helpers: passes covers the four operators and nothing else', () => {
  assert.deepEqual([B.passes('>=', 5, 5), B.passes('>', 5, 5), B.passes('<=', 5, 5), B.passes('<', 5, 5)], [true, false, true, false]);
  assert.deepEqual([B.passes('>=', 4, 5), B.passes('>', 6, 5), B.passes('<=', 6, 5), B.passes('<', 4, 5)], [false, true, false, true]);
  assert.equal(B.passes('==', 5, 5), false); assert.equal(B.passes('!==', 4, 5), false);
});
test('readNumber accepts an explicit decimal and nothing else', () => {
  for (const [t, n] of [['499', 499], [' 750 ', 750], ['-5', -5], ['0.5', 0.5], ['.5', 0.5], ['-.5', -0.5], ['12.25', 12.25], ['0', 0]]) assert.equal(B.readNumber(t), n, t);
  for (const t of ['', ' ', '-', '499.', '1e3', 'abc', '0x10', 'Infinity', '--1', '1,5', '1 2', '9'.repeat(400)]) assert.equal(B.readNumber(t), null, t);
});

test('fixture: amount >= 1000 becomes amount >= 500, exact line 2 on both sides', () => {
  assert.equal(GE.type, 'threshold'); assert.equal(GE.field, 'amount');
  assert.deepEqual(GE.before, { op: '>=', bound: 1000 }); assert.deepEqual(GE.after, { op: '>=', bound: 500 });
  assert.equal(GE.input, 750); assert.deepEqual(GE.presets, [499, 500, 1000]); assert.deepEqual(GE.lines, { before: 2, after: 2 });
});
test('the five rows of the plan table, both outcomes and the sentence', () => {
  const rows = [[499, false, false, '499 fails both checks.'], [500, false, true, '500 passes this check now.'], [750, false, true, '750 passes this check now.'], [999, false, true, '999 passes this check now.'], [1000, true, true, '1000 passes both checks.']];
  for (const [x, before, after, text] of rows) { assert.deepEqual(B.outcome(GE, x), { before, after, changed: before !== after }, String(x)); assert.equal(B.caption(GE, x), text); }
  assert.deepEqual(B.outcome(GE, 499.5), { before: false, after: false, changed: false }); assert.equal(B.caption(GE, 499.5), '499.5 fails both checks.');
  assert.equal(B.caption(GE, 499), '499 fails both checks.');
});
test('captions can also say a value stops passing, and never mention the guarded body', () => {
  const lt = pay('amount < 500', 'amount < 1000'), gt = pay('amount > 500', 'amount > 1000');
  assert.equal(B.caption(gt, 750), '750 no longer passes this check.'); assert.equal(B.caption(lt, 750), '750 passes this check now.');
  for (const t of [B.caption(GE, 750), B.caption(gt, 750), B.caption(GE, 499)]) assert.ok(!/gets through|return|throw|enter/i.test(t), t);
});
test('reversed operands are flipped once: 1000 <= amount is amount >= 1000', () => {
  const r = B.describeChange(change('function f(amount) {\n  if (1000 <= amount) {\n    return 1;\n  }\n}\n', 'function f(amount) {\n  if (500 <= amount) {\n    return 1;\n  }\n}\n'));
  assert.equal(r.type, 'threshold'); assert.equal(r.field, 'amount'); assert.deepEqual(r.before, { op: '>=', bound: 1000 }); assert.deepEqual(r.after, { op: '>=', bound: 500 });
  assert.deepEqual(B.outcome(r, 750), { before: false, after: true, changed: true });
});
test('all four operators: outcomes, presets, band ends', () => {
  const cases = {
    '>=': { o: 1000, n: 500, presets: [499, 500, 1000], at: { 499: 0, 500: 1, 999: 1, 1000: 2 }, labels: ['< 500', '500 to < 1000', '≥ 1000'] },
    '>': { o: 1000, n: 500, presets: [500, 501, 1000], at: { 500: 0, 501: 1, 1000: 1, 1001: 2 }, labels: ['≤ 500', '> 500 to ≤ 1000', '> 1000'] },
    '<=': { o: 500, n: 1000, presets: [1000, 1001, 500], at: { 500: 0, 501: 1, 1000: 1, 1001: 2 }, labels: ['≤ 500', '> 500 to ≤ 1000', '> 1000'] },
    '<': { o: 500, n: 1000, presets: [999, 1000, 500], at: { 499: 0, 500: 1, 999: 1, 1000: 2 }, labels: ['< 500', '500 to < 1000', '≥ 1000'] },
  };
  for (const [op, c] of Object.entries(cases)) {
    const r = B.describeChange(change(wrap(`amount ${op} ${c.o}`), wrap(`amount ${op} ${c.n}`)));
    assert.equal(r.type, 'threshold', op); assert.deepEqual(r.presets, c.presets, op);
    assert.deepEqual(B.bands(r).map(b => b.label), c.labels, op);
    for (const [x, i] of Object.entries(c.at)) assert.equal(B.bandOf(r, Number(x)), i, `${op} ${x}`);
    // a band is one outcome for every value in it: the strip agrees with passes()
    for (const x of Object.keys(c.at)) { const b = B.bands(r)[B.bandOf(r, Number(x))], o = B.outcome(r, Number(x)); assert.deepEqual([b.before, b.after], [o.before, o.after], `${op} ${x}`); }
    assert.ok(B.bands(r).some(b => b.before !== b.after), op);
  }
  assert.deepEqual(B.bands(GE), [{ label: '< 500', before: false, after: false }, { label: '500 to < 1000', before: false, after: true }, { label: '≥ 1000', before: true, after: true }]);
});
test('negative and decimal bounds', () => {
  const neg = B.describeChange(change(wrap('balance >= -10'), wrap('balance >= -50')));
  assert.equal(neg.type, 'threshold'); assert.deepEqual([neg.before.bound, neg.after.bound], [-10, -50]); assert.deepEqual(neg.presets, [-51, -50, -10]); assert.equal(neg.input, -30);
  assert.deepEqual(B.outcome(neg, -30), { before: false, after: true, changed: true });
  const dec = B.describeChange(change(wrap('rate > 0.5'), wrap('rate > 0.25')));
  assert.equal(dec.type, 'threshold'); assert.deepEqual(dec.presets, [0.25, 0.5]); assert.ok(B.outcome(dec, dec.input).changed); assert.deepEqual(B.outcome(dec, 0.5), { before: false, after: true, changed: true }); assert.equal(B.bandOf(dec, 0.25), 0); assert.equal(B.bandOf(dec, 0.5), 1);
});
test('member paths and python/ruby/c-style conditions stay thresholds', () => {
  const ok = (a, b, path) => B.describeChange(change(a, b, { path }));
  assert.equal(ok('if order.total >= 1000:\n    pass\n', 'if order.total >= 500:\n    pass\n', 'a.py').field, 'order.total');
  assert.equal(ok('elif amount >= 1000 and ok:\n    pass\n', 'elif amount >= 500 and ok:\n    pass\n', 'a.py').type, 'threshold');
  assert.equal(ok('while (n < 10) {\n}\n', 'while (n < 20) {\n}\n', 'a.c').type, 'threshold');
  assert.equal(ok('const big = amount >= 1000;\n', 'const big = amount >= 500;\n', 'a.js').type, 'threshold');
  assert.equal(ok('if (a && amount >= 1000 || b) go();\n', 'if (a && amount >= 500 || b) go();\n', 'a.js').type, 'threshold');
  assert.equal(ok('return amount >= 1000 // big\n', 'return amount >= 500 // big\n', 'a.js').type, 'threshold');
});
test('anything the numbers cannot honestly describe falls back to a source comparison', () => {
  const cmp = (a, b, path = 'a.js') => B.describeChange(change(a, b, { path }));
  const fallbacks = {
    'a call as operand': ['if (len(amount) >= 1000) go();\n', 'if (len(amount) >= 500) go();\n'],
    'arithmetic as operand': ['if (amount - fee >= 1000) go();\n', 'if (amount - fee >= 500) go();\n'],
    'the bound is multiplied': ['if (amount >= 1000 * k) go();\n', 'if (amount >= 500 * k) go();\n'],
    'a bigint bound': ['if (amount >= 1000n) go();\n', 'if (amount >= 500n) go();\n'],
    'a negated operand': ['if (!amount >= 1000) go();\n', 'if (!amount >= 500) go();\n'],
    'equality': ['if (amount == 1000) go();\n', 'if (amount == 500) go();\n'],
    'strict equality': ['if (amount === 1000) go();\n', 'if (amount === 500) go();\n'],
    'inequality': ['if (amount != 1000) go();\n', 'if (amount != 500) go();\n'],
    'strict inequality': ['if (amount !== 1000) go();\n', 'if (amount !== 500) go();\n'],
    'a chained comparison': ['if 0 < amount < 1000:\n    pass\n', 'if 0 < amount < 500:\n    pass\n'],
    'an indexed operand': ['if (a[0] >= 1000) go();\n', 'if (a[0] >= 500) go();\n'],
    'a bound with an exponent': ['if (amount >= 1e3) go();\n', 'if (amount >= 5e2) go();\n'],
    'a default parameter, not a comparison': ['function f(a, retries = 3) {\n}\n', 'function f(a, retries = 5) {\n}\n'],
  };
  for (const [why, [a, b]] of Object.entries(fallbacks)) { const r = cmp(a, b, /^if 0/.test(a) ? 'a.py' : 'a.js'); assert.equal(r.type, 'compare', why); assert.deepEqual(Object.keys(r).sort(), ['lines', 'type'], why); }
  // a second finding does not turn a non-threshold first finding into a threshold
  assert.equal(cmp('if (len(amount) >= 1000 && n > 3) go();\n', 'if (len(amount) >= 500 && n > 3) go();\n').type, 'compare');
});
test('both lines are verified: a bound that is not on the line is not trusted', () => {
  const real = change(wrap('amount >= 1000'), wrap('amount >= 500'));
  const f = real.analysis.findings.find(x => x.type === 'threshold');
  const forged = (o) => ({ ...real, analysis: { ...real.analysis, findings: [{ ...f, ...o }] } });
  assert.equal(B.describeChange(forged({})).type, 'threshold');
  assert.equal(B.describeChange(forged({ afterLine: 'if (amount >= 500 * k) {' })).type, 'compare');
  assert.equal(B.describeChange(forged({ beforeLine: 'if (amount >= 999) {' })).type, 'compare');
  assert.equal(B.describeChange(forged({ op: '==' })).type, 'compare');
  assert.equal(B.describeChange(forged({ operand: 'foo(amount)' })).type, 'compare');
  assert.equal(B.describeChange(forged({ before: '500' })).type, 'compare'); // the bound did not change
});
test('lines are worked out per side from where each side starts', () => {
  const body = n => Array.from({ length: n }, (_, i) => `// ${i}`).join('\n');
  const a = `${body(9)}\n${wrap('amount >= 1000')}`, b = `${body(9)}\nconst k = 1;\nconst j = 2;\n${wrap('amount >= 500')}`;
  const r = B.describeChange({ kind: 'modified', ...(() => { const hunk = diff(a, b).find(h => /amount >= 500/.test(h.newText)); return { hunk, analysis: analyzeChange({ path: 'src/pay.js', kind: 'modified', hunk, symbol: 'f' }) }; })() });
  assert.equal(r.type, 'threshold'); assert.equal(r.lines.before, 11); assert.equal(r.lines.after, 13); // 9 comments and the header come first; two inserted lines push the same `if` down
});
test('creation has no before side, deletion no after side, a pure insertion or removal likewise', () => {
  const created = B.describeChange(change('', 'a = 1\nb = 2\n', { path: 'a.py', kind: 'created' }));
  assert.deepEqual(created, { type: 'compare', lines: { before: null, after: 1 } });
  const deleted = B.describeChange(change('a = 1\nb = 2\n', '', { path: 'a.py', kind: 'deleted' }));
  assert.deepEqual(deleted, { type: 'compare', lines: { before: 1, after: null } });
  const ins = B.describeChange(change('a\nc\n', 'a\nb\nc\n', { path: 'a.txt' })), rem = B.describeChange(change('a\nb\nc\n', 'a\nc\n', { path: 'a.txt' }));
  assert.deepEqual(ins.lines, { before: null, after: 2 }); assert.deepEqual(rem.lines, { before: 2, after: null });
  const whole = B.describeChange({ kind: 'created', hunk: { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0, oldText: '', newText: '' }, analysis: analyzeChange({ path: 'e.txt', kind: 'created', hunk: { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0, oldText: '', newText: '' }, symbol: '' }) });
  assert.deepEqual(whole, { type: 'compare', lines: { before: null, after: null } });
});
test('a structural change is a plain comparison and invents no result', () => {
  const r = B.describeChange(change('x = compute(1)\n', 'y = other(2, 3)\n', { path: 'a.py' }));
  assert.deepEqual(Object.keys(r).sort(), ['lines', 'type']); assert.equal(r.type, 'compare');
});
test('countLines counts the lines a card would list, not the slice it shows', () => {
  assert.equal(B.countLines(''), 0); assert.equal(B.countLines('a\n\n  \nb\n'), 2); assert.equal(B.countLines(Array.from({ length: 30 }, (_, i) => `l${i}`).join('\n') + '\n'), 30);
});
test('the shared functions stand alone: each runs with no module scope around it', () => {
  const src = [B.passes, B.readNumber, B.outcome, B.caption, B.bands, B.bandOf].map(String).join('\n');
  const lone = new Function(`${src}\nreturn { caption, bands, bandOf, readNumber };`)();
  assert.equal(lone.caption(GE, 750), '750 passes this check now.'); assert.equal(lone.bandOf(GE, 750), 1); assert.equal(lone.readNumber('499.'), null); assert.equal(lone.bands(GE).length, 3);
});
