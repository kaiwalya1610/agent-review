'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path');
const { diff } = require('../src/diff');
const I = require('../src/insights');

const hunkOf = (a, b) => diff(a, b)[0];
const analyze = (p, a, b, extra = {}) => I.analyzeChange({ path: p, kind: 'modified', hunk: hunkOf(a, b), symbol: '', ...extra });
const finding = (r, type) => r.findings.find(f => f.type === type);
const risk = (p, a, b, kind = 'modified') => I.riskFindings({ path: p, kind, hunk: hunkOf(a, b), hunkIndex: 0 });

test('threshold: numeric literal change in a comparison', () => {
  const r = analyze('src/pay.js', 'function f(amount) {\n  if (amount >= 1000) {\n    return 1;\n  }\n}\n', 'function f(amount) {\n  if (amount >= 500) {\n    return 1;\n  }\n}\n', { symbol: 'f' });
  const f = finding(r, 'threshold');
  assert.equal(f.before, '1000'); assert.equal(f.after, '500');
  assert.match(f.behavior, /750/); assert.match(f.behavior, /false/); assert.match(f.behavior, /true/);
  assert.equal(r.behavior, f.behavior);
  assert.ok(f.checks.includes('Should 500 qualify?'));
  assert.ok(f.checks.some(c => /just below 500/.test(c)));
  assert.deepEqual(r.before, ['  if (amount >= 1000) {']);
  assert.deepEqual(r.after, ['  if (amount >= 500) {']);
  assert.equal(r.structural, false);
  assert.match(r.title, /^f\(\) · Line 2$/);
});

test('threshold: number on the left side of the comparison', () => {
  const f = finding(analyze('a.js', 'if (1000 <= amount) go();\n', 'if (500 <= amount) go();\n'), 'threshold');
  assert.equal(f.operand, 'amount');
  assert.match(f.behavior, /amount = 750/);
});

test('operator: boundary inclusion with numeric example', () => {
  const f = finding(analyze('a.js', 'if (count > 10) stop();\n', 'if (count >= 10) stop();\n'), 'operator');
  assert.equal(f.before, '>'); assert.equal(f.after, '>=');
  assert.match(f.behavior, /count = 10/); assert.match(f.behavior, /false/); assert.match(f.behavior, /true/);
  const s = finding(analyze('a.js', 'if (a == b) x();\n', 'if (a === b) x();\n'), 'operator');
  assert.match(s.behavior, /different types/);
});

test('default: boolean, number and string defaults', () => {
  const b = finding(analyze('a.js', 'const o = {\n  enabled: false,\n};\n', 'const o = {\n  enabled: true,\n};\n'), 'default');
  assert.equal(b.key, 'enabled'); assert.equal(b.before, 'false'); assert.equal(b.after, 'true');
  assert.match(b.behavior, /enabled.*is now true.*false/);
  const n = finding(analyze('a.py', 'retries = 3\n', 'retries = 5\n'), 'default');
  assert.equal(n.key, 'retries'); assert.equal(n.after, '5');
  const p = finding(analyze('a.js', 'function f(a, retries = 3) {\n', 'function f(a, retries = 5) {\n'), 'default');
  assert.equal(p.key, 'retries');
});

test('params: added, removed and changed parameters', () => {
  const r = analyze('a.js', 'function calc(price, rate) {\n', 'function calc(price, rate, coupon) {\n');
  const f = finding(r, 'params');
  assert.deepEqual(f.added, ['coupon']); assert.deepEqual(f.removed, []);
  assert.equal(f.before, 'calc(price, rate)'); assert.equal(f.after, 'calc(price, rate, coupon)');
  assert.match(f.behavior, /calc\(\) now takes \(price, rate, coupon\)/);
  const g = finding(analyze('a.py', 'def calc(a, b):\n', 'def calc(a):\n'), 'params');
  assert.deepEqual(g.removed, ['b']);
});

test('function-added and function-removed', () => {
  const add = analyze('a.js', 'const x = 1;\n', 'const x = 1;\nfunction tax(v) {\n  return v * 2;\n}\n');
  assert.equal(finding(add, 'function-added').name, 'tax');
  assert.deepEqual(add.declared.added, ['tax']);
  const rm = analyze('a.js', 'function tax(v) {\n  return v * 2;\n}\nconst x = 1;\n', 'const x = 1;\n');
  assert.equal(finding(rm, 'function-removed').name, 'tax');
  assert.deepEqual(rm.declared.removed, ['tax']);
});

test('guard-added and guard-removed', () => {
  const add = finding(analyze('a.js', 'function f(u) {\n  run(u);\n}\n', 'function f(u) {\n  if (!u) return null;\n  run(u);\n}\n'), 'guard-added');
  assert.equal(add.cond, '!u'); assert.equal(add.exit, 'return');
  assert.match(add.behavior, /!u is true.*returns early/);
  const rm = finding(analyze('a.js', 'function f(u) {\n  if (!u) {\n    throw new Error("no user");\n  }\n  run(u);\n}\n', 'function f(u) {\n  run(u);\n}\n'), 'guard-removed');
  assert.equal(rm.cond, '!u'); assert.equal(rm.exit, 'throw');
  assert.match(rm.behavior, /no longer raise an error/);
});

test('error-handling-added and error-handling-removed', () => {
  const add = analyze('a.js', 'function f() {\n  run();\n}\n', 'function f() {\n  try {\n    run();\n  } catch (e) {\n    log(e);\n  }\n}\n');
  assert.match(finding(add, 'error-handling-added').behavior, /handled here/);
  const rm = analyze('a.py', 'try:\n    run()\nexcept ValueError:\n    pass\n', 'run()\n');
  const f = finding(rm, 'error-handling-removed');
  assert.match(f.behavior, /may propagate/);
});

test('return statement change', () => {
  const f = finding(analyze('a.js', 'function f(a) {\n  return a + 1;\n}\n', 'function f(a) {\n  return a - 1;\n}\n'), 'return');
  assert.equal(f.before, 'a + 1'); assert.equal(f.after, 'a - 1');
  assert.match(f.behavior, /returns `a - 1`.*previously returned `a \+ 1`/);
});

test('config change in JSON, YAML and .env.example', () => {
  const j = finding(analyze('settings.json', '{\n  "timeout": 30,\n  "mode": "fast"\n}\n', '{\n  "timeout": 60,\n  "mode": "fast"\n}\n'), 'config');
  assert.equal(j.key, 'timeout'); assert.equal(j.before, '30'); assert.equal(j.after, '60');
  const y = analyze('ci.yml', 'retries: 3\n', 'retries: 5\nnew_key: on\n');
  assert.deepEqual(y.findings.map(f => [f.key, f.change]), [['retries', 'modified'], ['new_key', 'added']]);
  const e = finding(analyze('.env.example', 'API_URL=http://a\n', 'API_URL=http://b\n'), 'config');
  assert.equal(e.before, 'http://a'); assert.equal(e.after, 'http://b');
});

test('dependency change in package.json, requirements.txt and go.mod', () => {
  const pj = analyze('package.json', '{\n  "dependencies": {\n    "lodash": "^4.17.0",\n    "left-pad": "1.0.0"\n  }\n}\n', '{\n  "dependencies": {\n    "lodash": "^4.17.21",\n    "chalk": "^5.0.0"\n  }\n}\n');
  const byName = Object.fromEntries(pj.findings.filter(f => f.type === 'dependency').map(f => [f.name, f]));
  assert.equal(byName.lodash.before, '^4.17.0'); assert.equal(byName.lodash.after, '^4.17.21');
  assert.equal(byName.chalk.change, 'added'); assert.equal(byName['left-pad'].change, 'removed');
  const rq = finding(analyze('requirements.txt', 'flask==2.0.0\n', 'flask==3.0.0\n'), 'dependency');
  assert.equal(rq.name, 'flask'); assert.equal(rq.before, '==2.0.0'); assert.equal(rq.after, '==3.0.0');
  const go = finding(analyze('go.mod', 'require github.com/x/y v1.2.0\n', 'require github.com/x/y v1.3.0\n'), 'dependency');
  assert.equal(go.after, 'v1.3.0');
  assert.equal(finding(analyze('package.json', '{\n  "version": "1.0.0"\n}\n', '{\n  "version": "1.0.1"\n}\n'), 'dependency'), undefined);
});

test('test files: assertions and test declarations', () => {
  const a = analyze('test/a.test.js', "test('x', () => {\n  assert.equal(f(1), 1);\n  assert.equal(f(2), 2);\n});\n", "test('x', () => {\n  assert.equal(f(1), 1);\n  assert.equal(f(2), 3);\n  assert.ok(f(3));\n});\n");
  const f = finding(a, 'test-assertions');
  assert.equal(f.added, 1); assert.equal(f.modified, 1); assert.equal(f.removed, 0);
  const add = analyze('test/a.test.js', 'const a = 1;\n', "const a = 1;\nit('does a thing', () => {\n  expect(a).toBe(1);\n});\n");
  assert.equal(finding(add, 'test-added').name, 'does a thing');
  assert.equal(finding(add, 'test-assertions').added, 1);
  const rm = analyze('tests/test_a.py', 'def test_one():\n    assert f(1) == 1\n\ndef helper():\n    pass\n', 'def helper():\n    pass\n');
  assert.equal(finding(rm, 'test-removed').name, 'test_one');
  assert.equal(finding(rm, 'test-assertions').removed, 1);
  assert.equal(finding(rm, 'function-removed'), undefined);
});

test('created and deleted files are summarized', () => {
  const c = I.analyzeChange({ path: 'a.js', kind: 'created', hunk: hunkOf('', 'function a() {}\nfunction b() {}\n'), symbol: '' });
  assert.equal(c.change, 'added'); assert.match(c.what, /^New file with 2 lines; declares a, b$/);
  const d = I.analyzeChange({ path: 'a.js', kind: 'deleted', hunk: hunkOf('function a() {}\nconst x = 1;\n', ''), symbol: '' });
  assert.equal(d.change, 'removed'); assert.match(d.what, /^File deleted \(2 lines\); removed declarations: a$/);
});

test('unsupported or complex rewrites fall back to structure only', () => {
  const r = analyze('a.js', 'const total = items.map(i => i.price).reduce((a, b) => a + b, 0);\n', 'let sum = 0;\nfor (const it of items) sum += it.cost * qty;\n', { symbol: 'totals' });
  assert.equal(r.structural, true); assert.equal(r.behavior, null);
  assert.deepEqual(r.findings, []);
  assert.equal(r.before.length, 1); assert.equal(r.after.length, 2);
  assert.match(r.what, /Replaces 1 line with 2 lines in `totals`/);
  assert.ok(r.checks.length >= 1);
  assert.ok(r.references.includes('items'));
  assert.equal(analyze('README.md', '# Hi\n', '# Hello\n').structural, true);
});

test('changeIds: occurrence counter and root/path separation', () => {
  const h = { oldText: 'a\n', newText: 'b\n' };
  const other = { oldText: 'x\n', newText: 'y\n' };
  const ids = I.changeIds('/r', 'f.js', [h, other, h]);
  assert.equal(ids.length, 3);
  assert.match(ids[0], /^[0-9a-f]{16}:0$/);
  assert.equal(ids[2], ids[0].replace(/:0$/, ':1'));
  assert.notEqual(ids[1], ids[0]);
  assert.deepEqual(I.changeIds('/r', 'f.js', [h]), [ids[0]]);
  assert.notEqual(I.changeIds('/other', 'f.js', [h])[0], ids[0]);
  assert.notEqual(I.changeIds('/r', 'g.js', [h])[0], ids[0]);
});

function mk(root, p, a, b, symbol = '', kind = 'modified') {
  const hunk = hunkOf(a, b);
  return { id: I.changeIds(root, p, [hunk])[0], root, path: p, hunk, symbol, kind };
}

test('relatedChanges: definition, reference, test, filename, same root only', () => {
  const def = mk('/r', 'src/payment.js', 'function calculateDiscount(a) {\n  return a;\n}\n', 'function calculateDiscount(a) {\n  return a * 2;\n}\n', 'calculateDiscount');
  const use = mk('/r', 'src/checkout.js', 'const t = 1;\n', 'const t = calculateDiscount(100);\n', 'checkout');
  const tst = mk('/r', 'test/payment.test.js', 'const z = 1;\n', 'assert.equal(calculateDiscount(5), 10);\n');
  const namesake = mk('/r', 'test/other.test.js', 'const z = 1;\n', 'const z = 2;\n');
  const lone = mk('/r', 'src/unrelated.js', 'const q = 1;\n', 'const q = 2;\n');
  const ix = I.buildIndex([def, use, tst, namesake, lone]);

  const d = I.relatedChanges(ix, def.id);
  const rel = Object.fromEntries(d.items.map(i => [i.id, i]));
  assert.equal(rel[use.id].relation, 'reference'); assert.equal(rel[use.id].exact, true); assert.equal(rel[use.id].symbol, 'calculateDiscount');
  assert.equal(rel[tst.id].relation, 'test'); assert.equal(rel[tst.id].exact, true);
  assert.equal(d.items.find(i => i.id === def.id), undefined);
  assert.equal(d.testsInDiff, true);

  const u = I.relatedChanges(ix, use.id);
  assert.equal(u.items.find(i => i.id === def.id).relation, 'definition');

  const t = I.relatedChanges(ix, tst.id);
  assert.equal(t.items.find(i => i.id === def.id).relation, 'definition');

  const n = I.relatedChanges(ix, namesake.id);
  assert.equal(n.items.length, 0);
  assert.equal(I.relatedChanges(ix, lone.id).items.length, 0);

  const src = mk('/r', 'src/ledger.js', 'a\n', 'b\n');
  const tf = mk('/r', 'test/ledger.test.js', 'a\n', 'b\n');
  const py = mk('/r', 'app/billing.py', 'a\n', 'b\n');
  const pt = mk('/r', 'tests/test_billing.py', 'a\n', 'b\n');
  const ix2 = I.buildIndex([src, tf, py, pt]);
  const f1 = I.relatedChanges(ix2, src.id).items[0];
  assert.deepEqual([f1.id, f1.relation, f1.exact], [tf.id, 'filename', false]);
  const f2 = I.relatedChanges(ix2, pt.id).items[0];
  assert.deepEqual([f2.id, f2.relation, f2.exact], [py.id, 'filename', false]);
});

test('relatedChanges: never relates across roots; import and config relations', () => {
  const a = mk('/r1', 'src/pay.js', 'function calc() {\n  return 1;\n}\n', 'function calc() {\n  return 2;\n}\n', 'calc');
  const b = mk('/r2', 'src/pay.js', 'function calc() {\n  return 1;\n}\n', 'function calc() {\n  return 2;\n}\n', 'calc');
  const c = mk('/r2', 'test/pay.test.js', 'x\n', 'y\n');
  const ix = I.buildIndex([a, b, c]);
  assert.equal(a.id === b.id, false);
  assert.deepEqual(I.relatedChanges(ix, a.id), { items: [], testsInDiff: false });
  assert.deepEqual(I.relatedChanges(ix, b.id).items.map(i => [i.id, i.relation]), [[c.id, 'filename']]);

  const imp = mk('/r', 'src/main.js', 'a\n', "const { x } = require('./ledger');\n");
  const led = mk('/r', 'src/ledger.js', 'a\n', 'b\n');
  const cfg = mk('/r', 'config.json', '{\n  "max_retries": 3\n}\n', '{\n  "max_retries": 5\n}\n');
  const usr = mk('/r', 'src/retry.js', 'a\n', 'run(max_retries);\n');
  const ix2 = I.buildIndex([imp, led, cfg, usr]);
  const i = I.relatedChanges(ix2, imp.id).items.find(x => x.id === led.id);
  assert.deepEqual([i.relation, i.exact], ['import', false]);
  const cr = I.relatedChanges(ix2, cfg.id).items.find(x => x.id === usr.id);
  assert.deepEqual([cr.relation, cr.symbol], ['config', 'max_retries']);
  assert.equal(I.relatedChanges(ix2, imp.id).testsInDiff, false);
});

test('relatedChanges caps at 12 items', () => {
  const def = mk('/r', 'src/a.js', 'function shared() {}\n', 'function shared(x) {}\n', 'shared');
  const users = Array.from({ length: 20 }, (_, n) => mk('/r', `src/u${n}.js`, 'a\n', 'shared();\n'));
  const ix = I.buildIndex([def, ...users]);
  assert.equal(I.relatedChanges(ix, def.id).items.length, 12);
});

test('riskFindings: each category has trigger, why and verify', () => {
  const cases = {
    validation: risk('a.js', 'function f(u) {\n  if (!u) {\n    throw new Error("x");\n  }\n  run(u);\n}\n', 'function f(u) {\n  run(u);\n}\n'),
    default: risk('a.js', 'const o = { enabled: false };\n', 'const o = { enabled: true };\n'),
    boundary: risk('a.js', 'if (a >= 1000) go();\n', 'if (a >= 500) go();\n'),
    errors: risk('a.js', 'try {\n  run();\n} catch (e) {\n  log(e);\n}\n', 'run();\n'),
    signature: risk('a.js', 'function f(a) {\n', 'function f(a, b) {\n'),
    tests: risk('test/a.test.js', "it('a', () => {\n  assert.ok(1);\n});\nconst k = 1;\n", 'const k = 1;\n'),
    assertions: risk('test/a.test.js', 'assert.ok(a);\nassert.ok(b);\n', 'assert.ok(a);\n'),
  };
  for (const [category, list] of Object.entries(cases)) {
    const r = list.find(x => x.category === category);
    assert.ok(r, `missing ${category}: ${JSON.stringify(list)}`);
    assert.equal(r.level, 'caution');
    for (const k of ['label', 'trigger', 'why', 'verify']) assert.ok(r[k] && r[k].length > 0, `${category}.${k}`);
    assert.ok(Number.isInteger(r.line));
    assert.doesNotMatch(r.why, /\bbug\b/i);
  }
  const t = cases.boundary[0];
  assert.equal(t.trigger, 'if (a >= 500) go();'); assert.equal(t.line, 0);
  assert.match(t.verify, /Should 500 qualify\?/);
  assert.equal(cases.validation[0].trigger, 'if (!u) {');
  const lines = risk('a.js', 'x\ny\nif (a > 1) go();\n', 'x\ny\nif (a > 2) go();\n');
  assert.equal(lines[0].line, 2);
  const del = risk('test/b.test.js', "it('a', () => {\n  assert.ok(1);\n});\n", '', 'deleted');
  assert.equal(del.length, 1); assert.equal(del[0].category, 'tests'); assert.match(del[0].label, /Deleted tests/);
  assert.deepEqual(risk('a.js', 'const q = 1;\n', 'const q = 2;\n').filter(r => r.category === 'validation'), []);
});

test('groupFindings merges identical label and why', () => {
  const a = risk('a.js', 'if (a >= 1000) go();\n', 'if (a >= 500) go();\n');
  const b = risk('b.js', 'if (b > 10) go();\n', 'if (b >= 10) go();\n');
  const c = risk('c.js', 'function f(a) {\n', 'function f(a, b) {\n');
  const g = I.groupFindings([...a, ...b, ...c]);
  assert.equal(g.length, 2);
  assert.equal(g[0].items.length, 2); assert.equal(g[0].label, 'Boundary condition changed');
  assert.deepEqual(Object.keys(g[0]).sort(), ['items', 'key', 'label', 'level', 'verify', 'why']);
});

test('guidedOrder: severity, file, hunk, deferred last', () => {
  const ch = [
    { id: 'a', riskLevel: null, deferred: false, fileIndex: 0, hunkIndex: 0 },
    { id: 'b', riskLevel: 'caution', deferred: false, fileIndex: 1, hunkIndex: 0 },
    { id: 'c', riskLevel: 'critical', deferred: false, fileIndex: 2, hunkIndex: 1 },
    { id: 'd', riskLevel: 'critical', deferred: false, fileIndex: 2, hunkIndex: 0 },
    { id: 'e', riskLevel: 'critical', deferred: true, fileIndex: 0, hunkIndex: 1 },
    { id: 'f', riskLevel: 'hygiene', deferred: false, fileIndex: 0, hunkIndex: 2 },
    { id: 'g', riskLevel: null, deferred: true, fileIndex: 0, hunkIndex: 0 },
    { id: 'h', riskLevel: 'caution', deferred: false, fileIndex: 1, hunkIndex: 3 },
    { id: 'i', riskLevel: 'caution', deferred: false, fileIndex: 1, hunkIndex: 1 },
  ];
  assert.deepEqual(I.guidedOrder(ch), ['d', 'c', 'b', 'i', 'h', 'f', 'a', 'g', 'e']);
  assert.equal(I.guidedOrder(ch.slice().reverse()).length, ch.length);
  assert.deepEqual(I.guidedOrder(ch.slice().reverse()), I.guidedOrder(ch));
});

test('overview counts', () => {
  const body = 'function calc(a) {\n  if (a >= 1000) {\n    return 1;\n  }\n  return 0;\n}\n';
  const ch = [
    { ...mk('/r', 'src/a.js', body, body.replace('1000', '500'), 'calc'), riskLevel: 'caution' },
    { ...mk('/r', 'src/b.js', 'const x = 1;\n', 'const x = 1;\nfunction fresh() {\n  return 1;\n}\nfunction other() {\n  return 2;\n}\n', 'fresh'), riskLevel: 'critical' },
    { ...mk('/r', 'src/c.js', 'function gone() {\n  return 1;\n}\nconst y = 1;\n', 'const y = 1;\n', 'gone'), riskLevel: 'hygiene' },
    { ...mk('/r', 'cfg.json', '{\n  "a": 1\n}\n', '{\n  "a": 2\n}\n') },
    { ...mk('/r', 'package.json', '{\n  "dependencies": {\n    "x": "1.0.0"\n  }\n}\n', '{\n  "dependencies": {\n    "x": "2.0.0"\n  }\n}\n') },
    { ...mk('/r', 'test/a.test.js', 'a\n', 'b\n') },
    { ...mk('/r', 'old.js', 'const z = 1;\n', '', '', 'deleted') },
  ];
  const o = I.overview(ch);
  assert.equal(o.functionsModified.count, 1); assert.deepEqual(o.functionsModified.ids, [ch[0].id]);
  assert.equal(o.functionsAdded.count, 2); assert.deepEqual(o.functionsAdded.ids, [ch[1].id]);
  assert.equal(o.functionsRemoved.count, 1); assert.deepEqual(o.functionsRemoved.ids, [ch[2].id]);
  assert.equal(o.conditions.count, 1); assert.deepEqual(o.conditions.ids, [ch[0].id]);
  assert.equal(o.configChanges.count, 1); assert.deepEqual(o.configChanges.ids, [ch[3].id]);
  assert.equal(o.dependencyChanges.count, 1); assert.deepEqual(o.dependencyChanges.ids, [ch[4].id]);
  assert.deepEqual(o.testFiles, { count: 1, paths: ['test/a.test.js'] });
  assert.deepEqual(o.deletedCode.ids.sort(), [ch[2].id, ch[6].id].sort());
  assert.deepEqual(o.risks.high.ids, [ch[1].id]); assert.deepEqual(o.risks.medium.ids, [ch[0].id]); assert.deepEqual(o.risks.low.ids, [ch[2].id]);
  assert.equal(o.risks.high.count, 1);
});

test('reviewMarkdown labels suggested checks and includes notes', () => {
  const md = I.reviewMarkdown({
    filesReviewed: 4, accepted: 3, rejected: 1,
    notes: [{ path: 'src/a.js', lineStart: 4, lineEnd: 6, symbol: 'calc', note: 'Keep the old threshold', snippet: 'if (a >= 500)' }],
    flaggedInspected: 2,
    openChecks: [{ path: 'src/a.js', line: 4, text: 'Should 500 qualify?' }],
    testFilesChanged: ['test/a.test.js'],
  });
  assert.match(md, /^# Review summary/);
  assert.match(md, /## Feedback for the agent/);
  assert.match(md, /Keep the old threshold/);
  assert.match(md, /## Suggested checks still open/);
  assert.match(md, /Suggested checks/i);
  assert.match(md, /not test results/);
  assert.match(md, /src\/a\.js:5/);
  assert.match(md, /Files reviewed: 4/);
  assert.match(md, /test\/a\.test\.js/);
  const empty = I.reviewMarkdown({ filesReviewed: 0, accepted: 0, rejected: 0, notes: [], flaggedInspected: 0, openChecks: [], testFilesChanged: [] });
  assert.match(empty, /None open/);
});

test('relatedChanges: testsInDiff means a related change is a test, not that a test exists somewhere', () => {
  const src = mk('/r', 'src/payment.js', 'function calculateDiscount(a) {\n  return a;\n}\n', 'function calculateDiscount(a) {\n  return a * 2;\n}\n', 'calculateDiscount');
  const lone = mk('/r', 'src/unrelated.js', 'const q = 1;\n', 'const q = 2;\n');
  const tst = mk('/r', 'test/other.test.js', 'const z = 1;\n', 'const z = 2;\n');
  const ix = I.buildIndex([src, lone, tst]);
  assert.equal(I.relatedChanges(ix, lone.id).testsInDiff, false);
  assert.equal(I.relatedChanges(ix, src.id).testsInDiff, false);
  const own = mk('/r', 'test/payment.test.js', 'const z = 1;\n', 'assert.equal(calculateDiscount(5), 10);\n');
  const ix2 = I.buildIndex([src, lone, tst, own]);
  assert.equal(I.relatedChanges(ix2, src.id).testsInDiff, true);
  assert.equal(I.relatedChanges(ix2, lone.id).testsInDiff, false);
  // A related non-test change does not count either.
  const use = mk('/r', 'src/checkout.js', 'const t = 1;\n', 'const t = calculateDiscount(100);\n', 'checkout');
  const r = I.relatedChanges(I.buildIndex([src, use, tst]), src.id);
  assert.equal(r.items.length, 1); assert.equal(r.testsInDiff, false);
});

test('overview, buildIndex and riskFindings take a precomputed analysis and give the same answers', () => {
  const ch = [
    mk('/r', 'src/pay.js', 'function f(a) {\n  if (a > 3) return 1;\n  validateInput(a);\n  return 2;\n}\n', 'function f(a) {\n  if (a > 30) return 1;\n  return 2;\n}\n', 'f'),
    mk('/r', 'test/pay.test.js', 'assert.equal(f(1), 2);\n', 'assert.equal(f(1), 3);\n'),
    mk('/r', 'package.json', '{\n  "dependencies": {\n    "a": "1.0.0"\n  }\n}\n', '{\n  "dependencies": {\n    "a": "2.0.0"\n  }\n}\n'),
  ];
  const withAnalysis = ch.map(c => ({ ...c, analysis: I.analyzeChange(c) }));
  assert.deepEqual(I.overview(withAnalysis), I.overview(ch));
  const a = I.buildIndex(ch), b = I.buildIndex(withAnalysis);
  for (const c of ch) assert.deepEqual(I.relatedChanges(b, c.id), I.relatedChanges(a, c.id));
  const plain = I.riskFindings({ path: ch[0].path, kind: 'modified', hunk: ch[0].hunk, hunkIndex: 0 });
  assert.ok(plain.length);
  assert.deepEqual(I.riskFindings({ path: ch[0].path, kind: 'modified', hunk: ch[0].hunk, hunkIndex: 0, analysis: withAnalysis[0].analysis }), plain);
  // The given analysis is what is used: nothing is analyzed again.
  const doctored = withAnalysis.map(c => ({ ...c, analysis: { ...c.analysis, conditions: 7 } }));
  assert.equal(I.overview(doctored).conditions.count, 21);
  assert.equal(I.overview(withAnalysis).conditions.count, withAnalysis.reduce((n, c) => n + c.analysis.conditions, 0));
  // Bucket ids list each change once however many findings it has.
  assert.equal(new Set(I.overview(withAnalysis).conditions.ids).size, I.overview(withAnalysis).conditions.ids.length);
});

test('privacy: insights.js has no network, process, fs or dynamic code', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'insights.js'), 'utf8');
  for (const m of ['http', 'https', 'net', 'child_process', 'fs', 'dns', 'tls', 'vm']) {
    assert.doesNotMatch(src, new RegExp(`require\\(\\s*['"](?:node:)?${m}['"]`), m);
    assert.doesNotMatch(src, new RegExp(`from\\s+['"](?:node:)?${m}['"]`), m);
  }
  assert.ok(!src.includes('eval('));
  assert.ok(!src.includes('new Function'));
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(src));
});

// The full scan relatedChanges replaced: every other change in the root, in input order.
function scanAll(ix, id) {
  const rank = { definition: 0, reference: 1, test: 2, import: 3, config: 4, filename: 5 };
  const me = ix.byId.get(id), items = new Map();
  const put = (o, relation, symbol, exact, uses) => {
    const cur = items.get(o.id);
    if (!cur || rank[relation] < rank[cur.relation]) items.set(o.id, { id: o.id, root: o.root, path: o.path, line: o.hunk.newStart, relation, symbol, exact, uses, test: o.test });
  };
  for (const o of ix.byId.values()) {
    if (o === me || o.root !== me.root) continue;
    const def = [...me.refs].find(s => o.own.has(s)), ref = [...o.refs].find(s => me.own.has(s));
    if (def) put(o, 'definition', def, true, true);
    if (ref) put(o, o.test && !me.test ? 'test' : 'reference', ref, true, false);
    if (me.symbol && me.symbol === o.symbol && me.path === o.path) put(o, 'reference', me.symbol, true, false);
    if (me.imports.has(o.base) || o.imports.has(me.base)) put(o, 'import', '', false, me.imports.has(o.base));
    const mine = [...me.configKeys].find(k => o.refs.has(k)), key = mine || [...o.configKeys].find(k => me.refs.has(k));
    if (key) put(o, 'config', key, false, !mine);
    if (me.test !== o.test && me.src === o.src) put(o, 'filename', '', false, me.test);
  }
  const out = [...items.values()].sort((x, y) => rank[x.relation] - rank[y.relation] || x.path.localeCompare(y.path) || x.line - y.line);
  return { items: out.slice(0, 12), testsInDiff: out.some(i => i.test) };
}

test('relatedChanges: indexed lookup gives the whole result of a full scan', () => {
  const many = Array.from({ length: 15 }, (_, i) => mk('/r', `src/use${i % 3}.js`, 'x\n', `const v${i} = sharedThing(constructor, toString);\n`, 'same'));
  const rows = [
    mk('/r', 'src/lib.js', 'const a = 1;\n', 'function sharedThing() {}\nfunction constructor() {}\n', 'Box.sharedThing'),
    ...many,
    mk('/r', 'src/zz.test.js', 'a\n', 'assert.ok(sharedThing());\n'), // ranked beyond the 12th item
    mk('/r', 'test/lib.test.js', 'a\n', 'const { q } = require("../src/lib");\n'),
    mk('/r', 'cfg/app.json', '{\n  "maxRetries": 1\n}\n', '{\n  "maxRetries": 2\n}\n'),
    mk('/r', 'src/client.js', 'a\n', 'retry(maxRetries);\n'),
    mk('/r', 'src/main.js', 'a\n', 'import client from "./client";\n'),
    mk('/other', 'src/lib.js', 'const a = 1;\n', 'sharedThing();\n', 'same'),
  ];
  const ix = I.buildIndex(rows);
  for (const c of rows) assert.deepEqual(I.relatedChanges(ix, c.id), scanAll(ix, c.id), c.path);
  const lib = I.relatedChanges(ix, rows[0].id);
  assert.equal(lib.items.length, 12); assert.equal(lib.testsInDiff, true);
});
