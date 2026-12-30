'use strict';
// The briefing without an editor: what is sent, what is believed of the reply, and the picture made without AI.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { batchKey, briefingInput, readBriefing, localBriefing, peeks } = require('../src/briefing');
const { findTestCommand } = require('../src/test-run');

let n = 0;
const change = (path, oldText, newText, over = {}) => ({ cid: `x${++n}`, fileId: path, path, kind: 'modified', symbol: 'pay', riskLevel: null, ann: { risks: [] }, hunk: { oldText, newText }, ...over });
const byCid = list => new Map(list.map(c => [c.cid, c]));
const read = (list, reply) => readBriefing(typeof reply === 'string' ? reply : JSON.stringify(reply), briefingInput(list).ids, byCid(list));

test('secrets are removed and secret files are not even named', () => {
  const list = [
    change('src/pay.js', 'const a = 1;\n', 'const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n'),
    change('.env', '', 'PASSWORD=hunter2hunter2\n'), change('config/credentials.json', '', '{}\n'),
  ];
  const { ids, data } = briefingInput(list), sent = JSON.stringify(data);
  assert.deepEqual([...ids.values()], [list[0].cid]);
  assert.match(sent, /src\/pay\.js/); assert.doesNotMatch(sent, /ghp_|hunter2|\.env|credentials/);
  list[0].symbol = 'staging ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  assert.doesNotMatch(JSON.stringify(briefingInput(list).data), /ghp_/);
  assert.match(data.size, /^1 change in 1 file$/);
});
test('a thousand changes stay inside the limits, and the riskiest are read first', () => {
  const list = Array.from({ length: 1000 }, (_, i) => change(`src/f${i % 200}.js`, `${'old line\n'.repeat(20)}`, `${'new line\n'.repeat(40)}`));
  list[900].riskLevel = 'critical';
  const { ids, data } = briefingInput(list), count = data.code.split('\n=== ').length;
  assert.equal(ids.size, 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) < 80 * 1024); assert.ok(count > 50 && count < 1000);
  assert.ok(data.code.startsWith('=== c901 '));
});
test('a reply is tied to real changes and to code that is really there', () => {
  const list = [change('a.js', '  if (total > 1000) {\n', '  if (total > 500) {\n'), change('b.js', '', 'askManager();\n', { kind: 'created' })];
  const got = read(list, `Here you go:\n${JSON.stringify({
    title: 'Refunds over 500 need a manager', rest: 7,
    flows: [
      { name: 'Refund', steps: [
        { text: 'Customer asks', state: 'same', changes: ['c1'] }, { text: 'Amount check', state: 'changed', was: 'total > 1000', now: 'total > 500', changes: ['c1', 'c1', 'c9'] },
        { text: 'Manager approves', state: 'new', changes: ['c2'] }, { text: 'Made up', state: 'new', changes: ['c7'] }, { text: 'Also made up', state: 'gone' },
      ] },
      { name: 'Quotes', steps: [{ text: 'Limit', state: 'changed', was: 'total > 1000', now: 'total > 250', changes: ['c1'] }] },
      { name: 'Nothing', steps: [{ text: 'As before', state: 'same' }] },
    ],
    peek: [{ change: 'c1', say: 'No check for zero' }, { change: 'c8', say: 'Not real' }],
  })}`);
  assert.equal(got.ok, true);
  const [a, b] = list.map(c => c.cid), { flows, peek, rest } = got.payload;
  assert.deepEqual(flows.map(f => f.name), ['Refund', 'Quotes']);
  assert.deepEqual(flows[0].steps, [
    { text: 'Customer asks', state: 'same', cids: [] }, { text: 'Amount check', state: 'changed', cids: [a], was: 'total > 1000', now: 'total > 500' }, { text: 'Manager approves', state: 'new', cids: [b] },
  ]);
  assert.equal(flows[1].steps[0].now, undefined); // 250 is nowhere in the change
  assert.deepEqual(peek, [{ cid: a, say: 'No check for zero' }]); assert.equal(rest, '');
});
test('a swap is whole words from one change, and the card stays small', () => {
  const list = [change('a.js', 'limit = 1000\n', 'limit = 100\n'), change('b.js', 'retries = 3\n', 'retries = 5\n')], step = (was, now, changes = ['c1']) => ({ text: 'x', state: 'changed', was, now, changes });
  const first = s => read(list, { title: 't', flows: [{ name: 'f', steps: [s] }] }).payload.flows[0].steps[0].now;
  assert.equal(first(step('1000', '100')), '100'); assert.equal(first(step('limit=1000', 'limit=100')), 'limit=100'); assert.equal(first(step('limit = 1000', 'limit  =  100')), 'limit = 100');
  assert.equal(first(step('100', '1')), undefined); assert.equal(first(step('1000', 'retries = 5', ['c1', 'c2'])), undefined);
  const flow = { name: 'f', steps: Array(9).fill(step()) }, { payload } = read(list, { title: 't', flows: [flow, flow, flow], peek: ['c1', 'c1', 'c1', 'c2'].map(c => ({ change: c, say: c })) });
  assert.deepEqual(payload.flows.map(f => f.steps.length), [5, 4]); assert.deepEqual(payload.peek.map(p => p.say), ['c1', 'c2']);
});
test('a long change is not counted as read', () => assert.equal(briefingInput([change('a.js', '', 'x\n'.repeat(400)), change('b.js', 'a\n', 'b\n')]).read, 1));
test('a reply that is not a briefing is refused', () => {
  const list = [change('a.js', 'a\n', 'b\n')];
  for (const bad of ['', 'no', '[]', '{"title":"x"}', { title: 'x', flows: [] }, { title: 'x', flows: [null, { steps: 'no' }, { steps: [null, { text: 'Invented', state: 'new', changes: ['c4'] }] }] }]) assert.equal(read(list, bad).ok, false);
});
test('without AI, code comes before tests and a one-line edit shows itself', () => {
  const list = [change('test/a.test.js', '', 'x\n'.repeat(90)), change('src/a.js', 'limit = 3\n', 'limit = 5\n'), change('src/new.js', '', 'one\ntwo\n', { kind: 'created' }), change('src/old.js', 'one\n', '', { kind: 'deleted' })];
  const b = localBriefing(list);
  assert.deepEqual(b.flows.map(f => f.name), ['src', 'test']);
  assert.equal(b.title, '2 files changed, 1 new, 1 deleted, mostly in src');
  assert.deepEqual(b.flows[0].steps.map(s => s.state).sort(), ['changed', 'gone', 'new']);
  const edit = b.flows[0].steps.find(s => s.now); assert.deepEqual([edit.was, edit.now], ['limit = 3', 'limit = 5']);
});
test('a high risk in code is always worth a peek, one in a test is not', () => {
  const risky = p => change(p, '', 'eval(x)\n', { riskLevel: 'critical', ann: { risks: [{ level: 'critical', label: 'eval', trigger: 'eval(x)' }] } });
  const list = [risky('test/a.test.js'), risky('src/a.js'), change('src/b.js', 'a\n', 'b\n')];
  const out = peeks([{ cid: list[2].cid, say: 'Odd' }], list);
  assert.deepEqual(out, [{ cid: list[2].cid, say: 'Odd' }, { cid: list[1].cid, say: 'eval: `eval(x)`' }]);
});
test('the key names the batch, not its order', () => {
  const list = [change('a.js', 'a\n', 'b\n'), change('b.js', 'a\n', 'b\n')];
  assert.equal(batchKey(list), batchKey([...list].reverse())); assert.notEqual(batchKey(list), batchKey(list.slice(1)));
});
test('the test command is the project’s own', async () => {
  const at = files => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'art-cmd-')); for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(d, f), t); return findTestCommand(d).then(c => c && [c.command, c.runs]); };
  assert.deepEqual(await at({ 'package.json': '{"scripts":{"test":"node --test"}}' }), ['npm test', 'node --test']);
  assert.deepEqual(await at({ 'package.json': '{"scripts":{"pretest":"a","test":"b","posttest":"c"}}' }), ['npm test', 'a && b && c']);
  assert.deepEqual(await at({ 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': '' }), ['pnpm test', 'vitest']);
  assert.equal(await at({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }), null);
  assert.equal(await at({ 'package.json': '{"scripts":' }), null);
  assert.deepEqual(await at({ 'Cargo.toml': '' }), ['cargo test', '']); assert.deepEqual(await at({ 'pytest.ini': '' }), ['python3 -m pytest', '']);
  assert.equal(await at({}), null);
});
