'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { localExplanation } = require('../src/explain/local');
const { readDiagram } = require('../src/explain/diagram-data');
const { analyzeChange, riskFindings } = require('../src/insights');

function explain(kind, path, symbol, oldText, newText, related = { items: [], testsInDiff: false }) {
  const hunk = { oldText, newText, oldStart: 10, newStart: 10, oldEnd: 10 + oldText.split('\n').length, newEnd: 10 + newText.split('\n').length };
  const analysis = analyzeChange({ path, kind, hunk, symbol });
  const risks = riskFindings({ path, kind, hunk, hunkIndex: 0, analysis });
  const out = localExplanation({ kind, path, symbol, hunk, analysis, related, risks, checks: analysis.checks });
  assert.ok(out.sections.length >= 2 && out.sections.length <= 4, 'two to four sections');
  assert.deepEqual(out.diagram, out.diagram && readDiagram(out.diagram), 'diagram holds the bounds');
  return out;
}
const text = (out, title) => out.sections.find(s => s.title === title)?.text;
const edges = d => d.edges.map(e => `${d.nodes.find(n => n.id === e.from).label} -${e.label}-> ${d.nodes.find(n => n.id === e.to).label}`);
const add = code => explain('modified', 'a.js', 'f', '', code);

test('guard return: sentences read the new lines in order and the flow has yes/no edges', () => {
  const out = explain('modified', 'src/price.js', 'discountedPrice',
    '  if (!qualifiesForDiscount(order)) return order.amount;\n  return Math.round(order.amount * 0.9);',
    '  if (!order || !qualifiesForDiscount(order)) return 0;\n  return Math.floor(order.amount * 0.9);');
  assert.equal(text(out, 'What it does now'), 'If `!order || !qualifiesForDiscount(order)`, it returns `0`. Otherwise it returns `Math.floor(order.amount * 0.9)`.');
  assert.match(text(out, 'What is different'), /The check `!qualifiesForDiscount\(order\)` is now `!order \|\| !qualifiesForDiscount\(order\)`\. A return changes from `order\.amount` to `0`\./);
  assert.deepEqual(out.diagram.nodes.map(n => n.kind), ['decision', 'end', 'end']);
  assert.deepEqual(edges(out.diagram).map(e => e.replace(/^[^-]*(?=-)/, 'D')), ['D-yes-> Return 0', 'D-no-> Return Math.floor(order.amount * 0.9)']);
  assert.ok(out.diagram.nodes.every(n => n.label.length <= 44));
  assert.equal(out.diagram.title, 'How the new lines run');
});

test('retry loop: tries, awaits, rethrows on the last try, and the flow loops back', () => {
  const out = explain('modified', 'src/pay.js', 'charge', '  return gateway.charge(total);',
    '  for (let attempt = 0; attempt < retries; attempt++) {\n    try {\n      return await gateway.charge(total);\n    } catch (err) {\n      if (attempt === retries - 1) throw err;\n    }\n  }');
  assert.equal(text(out, 'What it does now'), 'It tries up to `retries` times. Each time it awaits `gateway.charge(total)` and returns the result. If the last try fails, it throws the error again.');
  const e = edges(out.diagram);
  assert.ok(e.includes('Repeat up to retries times? -yes-> Try gateway.charge(total)'));
  assert.ok(e.includes('Try gateway.charge(total) -error-> attempt = retries - 1?'));
  assert.ok(e.includes('attempt = retries - 1? -yes-> Throw err'));
  assert.ok(e.includes('attempt = retries - 1? -no-> Repeat up to retries times?'));
});

test('SQL template literal replacing a parameterised query: sequence to the database and an injection check', () => {
  const out = explain('modified', 'src/users.js', 'getUser',
    "  const rows = await db.query('SELECT * FROM users WHERE id = $1', [id]);",
    '  const rows = await db.query(`SELECT * FROM users WHERE id = ${id}`);\n  return rows[0];');
  assert.match(text(out, 'What it does now'), /^It awaits `db\.query\(…\)` with the SQL `SELECT \* FROM users WHERE id = \$\{id\}`, storing the result in `rows`, then returns `rows\[0\]`\.$/);
  assert.match(text(out, 'What is different'), /passed the value separately for `\$1`\. The new lines put `\$\{id\}` inside the SQL text itself\./);
  assert.match(text(out, 'Worth checking'), /Can `\$\{id\}` ever hold text a caller controls\?/);
  assert.equal(out.diagram.type, 'sequence');
  assert.deepEqual(out.diagram.actors, ['getUser', 'db']);
  assert.equal(out.diagram.messages[0].text, 'query SELECT * FROM users WHERE id = ‹id›');
  assert.equal(out.diagram.messages[1].reply, true);
});

test('python if/elif/else and a loop with raise', () => {
  const out = explain('modified', 'billing/apply.py', '', '',
    'for line in order.lines:\n    if line.qty < 0:\n        raise ValueError("bad qty")\nif order is None:\n    return 0\nelif order.amount >= 500:\n    total = order.amount * 0.9\nelse:\n    total = order.amount\nreturn total');
  assert.match(text(out, 'What it does now'), /^It goes through each `line` in `order\.lines`\. If `line\.qty < 0`, it raises `ValueError\("bad qty"\)`\./);
  const e = edges(out.diagram);
  assert.ok(e.includes('Another line in order.lines? -yes-> line.qty < 0?'));
  assert.ok(e.includes('line.qty < 0? -yes-> Raise ValueError("bad qty")'));
  assert.ok(e.includes('order is None? -yes-> Return 0'));
  assert.ok(e.includes('order is None? -no-> order.amount ≥ 500?'));
  assert.ok(e.includes('order.amount ≥ 500? -yes-> Set total = order.amount * 0.9'));
  assert.ok(out.diagram.nodes.length <= 9);
});

test('go: an if initializer is kept, and moving it into the if is not a removal', () => {
  const out = explain('modified', 'run.go', 'Run', '', 'if err := a(ctx); err != nil {\n\treturn err\n}\nfor _, x := range items {\n\tprocess(x)\n}');
  assert.match(text(out, 'What it does now'), /^It sets `err` to `a\(ctx\)`\. If `err != nil`, it returns `err`\. Otherwise it goes through each `x` in `items`\./);
  assert.ok(edges(out.diagram).includes('err ≠ nil? -yes-> Return err'));
  const moved = explain('modified', 'run.go', 'Run', '\terr := run()\n\tif err != nil {\n\t\treturn err\n\t}', '\tif err := run(); err != nil {\n\t\treturn err\n\t}');
  assert.match(text(moved, 'What it does now'), /sets `err` to `run\(\)`/);
  assert.equal(text(moved, 'What is different'), 'The same statements appear before and after, in the same order and nesting; only how they are written changes.');
  assert.doesNotMatch(JSON.stringify(moved.sections), /no longer|Removed validation|removed/i);
});

test('a new function is described as defined, not as running', () => {
  const js = add('function boot(){ init(); start(); throw new Error("x") }');
  assert.equal(text(js, 'What it does now'), 'Defines `boot`. When called, it calls `init()`, calls `start()`, then throws `new Error("x")`.');
  assert.equal(js.diagram.title, 'What boot does when called');
  const py = explain('modified', 'a.py', '', '', 'def boot():\n    init()\n    start()\n    raise ValueError("x")');
  assert.equal(text(py, 'What it does now'), 'Defines `boot`. When called, it calls `init()`, calls `start()`, then raises `ValueError("x")`.');
  assert.equal(py.diagram.title, 'What boot does when called');
  assert.equal(text(add('const f = async (a) => {\n  await go(a);\n};'), 'What it does now'), 'Defines `f`.');
  assert.equal(text(add('class Cache {\n  get(k) { return this.m[k]; }\n  set(k, v) { this.m[k] = v; }\n}'), 'What it does now'), 'Defines class `Cache` with `get` and `set`.');
  const mixed = add('const k = 3;\nfunction a(){return 1}');
  assert.equal(text(mixed, 'What it does now'), 'It sets `k` to `3`. Defines `a`. When called, it returns `1`.');
  assert.equal(mixed.diagram, null);
});

test('a hunk that changes m() and adds n() mentions both', () => {
  const out = explain('modified', 'a.js', 'm', 'function m() { return 1; }', 'function m() { return 2; }\nfunction n() { return 3; }');
  assert.match(text(out, 'What it does now'), /Defines `m`\. When called, it returns `2`\. Defines `n`\. When called, it returns `3`\./);
  assert.match(text(out, 'What is different'), /The new lines add a definition of `n`\. A return changes from `1` to `2`\./);
});

test('loops say only what is exact', () => {
  const said = code => text(add(code), 'What it does now');
  assert.match(said('for (const [k, v] of Object.entries(o)) { use(k, v); }'), /^It goes through each `\[k, v\]` in `Object\.entries\(o\)`\./);
  assert.match(text(explain('modified', 'a.py', '', '', 'for k, v in d.items():\n    use(k, v)'), 'What it does now'), /^It goes through each `k, v` in `d\.items\(\)`\./);
  assert.match(said('for (;;) { poll(); }'), /^It repeats until something inside stops it\./);
  assert.match(said('while (true) { if (done()) break; }'), /^It repeats until something inside stops it\./);
  assert.match(said('for (let i = 0; i <= n; i++) { go(i); }'), /^It repeats while `i <= n`\./);
  assert.match(said('for (let i = 1; i < n; i++) { go(i); }'), /^It repeats while `i < n`\./);
  assert.match(said('for (let i = 0; i < n; i++) { go(i); }'), /^It repeats up to `n` times\./);
});

test('differences read grammatically for assignments', () => {
  const out = explain('modified', 'a.js', 'f', 'a = 1;\nb = f(a);', 'c = 2;\nb = f(a);');
  assert.match(text(out, 'What is different'), /An assignment changes from `a = 1` to `c = 2`\./);
});

test('dependency bumps become a mindmap, a single one a state change', () => {
  const two = explain('modified', 'package.json', '', '    "express": "^4.17.1",\n    "lodash": "^4.17.20"', '    "express": "^4.18.2",\n    "lodash": "^4.17.21"');
  assert.equal(two.diagram.type, 'mindmap');
  assert.equal(two.diagram.root, 'package.json');
  assert.deepEqual(two.diagram.branches[0], { label: 'express', children: ['was ^4.17.1', 'now ^4.18.2'] });
  assert.match(text(two, 'What is different'), /Dependency `express` changed from \^4\.17\.1 to \^4\.18\.2\./);
  const one = explain('modified', 'package.json', '', '    "express": "^4.17.1",', '    "express": "^5.0.0",');
  assert.equal(one.diagram.type, 'state');
  assert.deepEqual(one.diagram.states, ['^4.17.1', '^5.0.0']);
});

test('yaml config keys: old value to new value', () => {
  const out = explain('modified', 'deploy/app.yml', '', 'replicas: 2\ntimeout: 30', 'replicas: 4\ntimeout: 60');
  assert.equal(text(out, 'What it does now'), 'Anything reading `replicas` now gets 4 instead of 2. Anything reading `timeout` now gets 60 instead of 30.');
  assert.equal(out.diagram.type, 'mindmap');
  assert.deepEqual(out.diagram.branches.map(b => b.children), [['was 2', 'now 4'], ['was 30', 'now 60']]);
});

test('created and deleted files list what they declare', () => {
  const made = explain('created', 'src/util.js', '', '', 'function slug(s) {\n  return s.toLowerCase();\n}\nfunction pad(s, n = 2) {\n  return s.padStart(n);\n}\nclass Cache {}\n');
  assert.equal(text(made, 'What it does now'), 'The new file has 7 lines. Defines `slug`. When called, it returns `s.toLowerCase()`. Defines `pad`. When called, it returns `s.padStart(n)`. Defines class `Cache`.');
  assert.deepEqual(made.diagram.branches.map(b => b.label), ['slug', 'pad', 'Cache']);
  assert.deepEqual(made.diagram.branches[1].children, ['s', 'n']);
  const gone = explain('deleted', 'src/old.js', '', 'function a(x) {\n return x;\n}\nfunction b() {}\n', '');
  assert.match(text(gone, 'What is removed'), /^The file had 4 lines and declared `a`, `b`\. None of it is left in this file\.$/);
  assert.equal(gone.diagram.type, 'mindmap');
});

test('who notices: related edits are named, siblings of the same symbol are not, and filler is left out', () => {
  const rel = { items: [{ label: 'pay.test.js:12', relation: 'test', symbol: 'charge', exact: true }, { label: 'cart.js:4', relation: 'reference', symbol: 'charge', exact: true }], testsInDiff: true };
  const out = explain('modified', 'src/pay.js', 'charge', 'const fee = 2;', 'const fee = 3;', rel);
  assert.equal(text(out, 'Who notices'), 'Also in this review: `pay.test.js:12` tests `charge`; `cart.js:4` uses `charge`, which this edit changes. A related test changes in this review.');
  const sibling = explain('modified', 'src/pay.js', 'charge', 'const fee = 2;', 'const fee = 3;', { items: [{ label: 'pay.js:40', relation: 'reference', symbol: 'charge', exact: true }], testsInDiff: false });
  assert.equal(text(sibling, 'Who notices'), undefined);
  const none = explain('modified', 'src/pay.js', 'charge', 'const fee = 2;', 'const fee = 3;');
  assert.equal(text(none, 'Who notices'), undefined);
  assert.doesNotMatch(JSON.stringify(none.sections), /Nothing else in this review/);
  assert.match(text(none, 'Worth checking'), /No related test is in this review\.$/);
  assert.doesNotMatch(text(out, 'Worth checking'), /No related test/);
});

test('ambiguous or fragmentary code gives no diagram', () => {
  for (const [path, code] of [
    ['a.js', 'if (a) {\n  x();'],                    // unbalanced
    ['a.js', '} else {\n  x();\n}'],                 // starts mid-block
    ['a.js', 'const x = 1;\nconst y = 2;'],          // nothing to branch on
    ['a.js', 'switch (k) {\n  case 1: a(); break;\n}\nb();'],
    ['a.js', 'function a() {\n  x();\n}\nfunction b() {\n  y();\n}'], // two functions
    ['a.py', '  x = 1\ny = 2'],                      // dedent below the first line
    ['notes.txt', 'if a then b'],
  ]) assert.equal(explain('modified', path, '', 'old line', code).diagram, null, code);
});

test('odd input never throws: empty, CRLF, minified, unicode, binary noise', () => {
  const minified = 'if(a){b()}else{c()}'.repeat(200);
  const odd = ['', '\r\n\r\n', 'if (x) {\r\n  return 1;\r\n}\r\nreturn 2;\r\n', minified, 'if (π > 3) { return "é"; }\nreturn "ü";', '\u0000\u0001 {{{ ))) ', '"unterminated\n`template ${', 'x'.repeat(100000), 'for (;;', 'if (a) { b(); } else', 'def f(:\n  x'];
  for (const o of odd) for (const kind of ['modified', 'created', 'deleted']) for (const path of ['a.js', 'a.py', 'a.go', 'a.json', 'a.md', '']) {
    const hunk = { oldText: o, newText: o + 'x', oldStart: 0, newStart: 0, oldEnd: 1, newEnd: 1 };
    const out = localExplanation({ kind, path, symbol: '', hunk, analysis: analyzeChange({ path, kind, hunk, symbol: '' }), related: null, risks: [], checks: [] });
    assert.ok(Array.isArray(out.sections));
  }
});

test('CRLF reads like LF and a 500-line hunk stays fast', () => {
  const lf = 'if (!user) return null;\nconst plan = await plans.get(user.id);\nreturn plan.price;';
  assert.deepEqual(explain('modified', 'a.js', 'f', 'return 0;', lf).sections, explain('modified', 'a.js', 'f', 'return 0;', lf.replace(/\n/g, '\r\n')).sections);
  const big = Array.from({ length: 500 }, (_, i) => `  if (a${i} > ${i}) { total += a${i}; }`).join('\n');
  const hunk = { oldText: '', newText: big, oldStart: 0, newStart: 0, oldEnd: 0, newEnd: 500 };
  const analysis = analyzeChange({ path: 'a.js', kind: 'modified', hunk, symbol: '' });
  const run = () => localExplanation({ kind: 'modified', path: 'a.js', symbol: '', hunk, analysis, related: null, risks: [], checks: analysis.checks });
  run(); // warm up the JIT
  const times = [];
  for (let i = 0; i < 20; i++) { const t = process.hrtime.bigint(); run(); times.push(Number(process.hrtime.bigint() - t) / 1e6); }
  const ms = times.sort((x, y) => x - y)[10]; // median: one slow tick on a busy machine is not the code's fault
  assert.ok(ms < 15, `${ms.toFixed(2)} ms per call`); // ~2 ms idle; allows headroom during parallel test runs
});

test('large new modules summarize exports rather than graphing private helper parameters', () => {
  const source = 'const norm = x => x;\nconst clip = x => x;\n//' + 'x'.repeat(410) + '\nfunction explain() {}\nmodule.exports = { explain };\n';
  const out = explain('created', 'src/local.js', 'norm', '', source);
  assert.equal(text(out, 'Module exports'), '`local.js` exposes `explain`.');
  assert.equal(out.diagram, null);
});
