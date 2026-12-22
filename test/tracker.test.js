'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const { Tracker } = require('../src/tracker');
const { diff } = require('../src/diff');

async function setup(files, { git = false } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-')));
  const root = path.join(dir, 'p'), storeDir = path.join(dir, 's'); fs.mkdirSync(root);
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  const r = p => fs.readFileSync(path.join(root, p), 'utf8');
  const g = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' }).toString();
  for (const [p, t] of Object.entries(files)) w(p, t);
  if (git) { g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-qm', 'one'); }
  const open = async () => { const t = new Tracker({ root, storeDir }); await t.start(); return t; };
  return { root, storeDir, w, r, g, open, t: await open(), rm: p => fs.rmSync(path.join(root, p)) };
}
const base = '1\n2\n3\n4\n5\n6\n7\n8\n';

test('agent edit: accept one change, reject the other, undo both', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', base.replace('2', 'two').replace('7', 'seven')); await x.t.changed(['a.txt']);
  const hs = await x.t.hunks('a.txt'); assert.equal(hs.length, 2);
  await x.t.decide('accept', [{ path: 'a.txt', key: hs[0] }]);
  await x.t.decide('reject', [{ path: 'a.txt', key: hs[1] }]);
  assert.equal(x.r('a.txt'), base.replace('2', 'two')); assert.ok(!x.t.has('a.txt'));
  await x.t.undo(); await x.t.undo();
  assert.equal(x.r('a.txt'), base.replace('2', 'two').replace('7', 'seven'));
  assert.equal((await x.t.hunks('a.txt')).length, 2);
});
test('created: reject deletes, undo restores; accept keeps', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('n/new.txt', 'hi\n'); await x.t.changed(['n/new.txt']); assert.equal(x.t.kind('n/new.txt'), 'created');
  await x.t.decide('reject'); assert.ok(!fs.existsSync(path.join(x.root, 'n/new.txt')));
  await x.t.undo(); assert.equal(x.r('n/new.txt'), 'hi\n'); assert.ok(x.t.has('n/new.txt'));
  await x.t.decide('accept'); assert.ok(!x.t.has('n/new.txt'));
  x.w('empty', ''); await x.t.changed(['empty']); assert.equal((await x.t.pending()).length, 1);
});
test('deleted: reject restores with mode, accept forgets', async () => {
  const x = await setup({ 'd/run.sh': 'x\n' }); fs.chmodSync(path.join(x.root, 'd/run.sh'), 0o755);
  x.t = new Tracker({ root: x.root, storeDir: x.storeDir + '2' }); await x.t.start();
  fs.rmSync(path.join(x.root, 'd'), { recursive: true }); await x.t.changed(['d/run.sh']); assert.equal(x.t.kind('d/run.sh'), 'deleted');
  await x.t.decide('reject'); assert.equal(x.r('d/run.sh'), 'x\n'); assert.equal(fs.statSync(path.join(x.root, 'd/run.sh')).mode & 0o777, 0o755);
  x.rm('d/run.sh'); await x.t.changed(['d/run.sh']); await x.t.decide('accept'); assert.equal((await x.t.pending()).length, 0);
});
test('user saves count as accepted, agent change stays pending', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', base.replace('1', 'me')); await x.t.userSaved('a.txt'); assert.ok(!x.t.has('a.txt'));
  const agent = x.r('a.txt').replace('7', 'agent'); x.w('a.txt', agent); await x.t.changed(['a.txt']);
  x.w('a.txt', agent.replace('3', 'mine')); await x.t.userSaved('a.txt');
  const hs = await x.t.hunks('a.txt'); assert.deepEqual(hs.map(h => h.newText), ['agent\n']);
  await x.t.decide('reject'); assert.equal(x.r('a.txt'), base.replace('1', 'me').replace('3', 'mine'));
});
test('pending changes survive a restart and edits made while closed show up', async () => {
  const x = await setup({ 'a.txt': base, 'b.txt': 'b\n' });
  x.w('a.txt', base + '9\n'); await x.t.changed(['a.txt']); x.w('b.txt', 'B\n'); x.w('c.txt', 'c\n');
  const t = await x.open(); assert.deepEqual(t.pendingPaths(), ['a.txt', 'b.txt', 'c.txt']);
  await t.decide('reject'); assert.equal(x.r('a.txt'), base); assert.equal(x.r('b.txt'), 'b\n');
});
test('git: ignored and secret files are never stored or shown', async () => {
  const x = await setup({ '.gitignore': 'out/\n*.log\n', 'a.txt': 'a\n', 'out/x': '1', '.env': 'K=1', 'k.pem': 'x' }, { git: true });
  x.w('out/x', '2'); x.w('z.log', 'l'); x.w('.env', 'K=2'); x.w('sub/.env.local', 'K'); x.w('ok.txt', 'o');
  await x.t.changed(['out/x', 'z.log', '.env', 'sub/.env.local', 'ok.txt']);
  assert.deepEqual(x.t.pendingPaths(), ['ok.txt']); assert.ok(!x.t.index.has('.env') && !x.t.index.has('k.pem'));
});
test('git: an agent commit does not count as review', async () => {
  const x = await setup({ 'a.txt': base }, { git: true });
  x.w('a.txt', base + 'agent\n'); x.g('commit', '-qam', 'agent'); await x.t.changed(['a.txt']);
  assert.deepEqual(x.t.pendingPaths(), ['a.txt']);
  const t = await x.open(); assert.deepEqual(t.pendingPaths(), ['a.txt']);
});
test('git: branch switch resets only the files it moved', async () => {
  const x = await setup({ 'a.txt': base, 'b.txt': 'b\n' }, { git: true });
  x.g('checkout', '-qb', 'f'); x.w('a.txt', 'branch\n'); x.w('n.txt', 'n\n'); x.g('add', '-A'); x.g('commit', '-qm', 'f'); x.g('checkout', '-q', 'main');
  const t = await x.open(); assert.deepEqual(t.pendingPaths(), []);
  x.w('b.txt', 'agent\n'); await t.changed(['b.txt']);
  x.g('checkout', '-q', 'f'); await t.changed(['a.txt', 'n.txt']);
  assert.deepEqual(t.pendingPaths(), ['b.txt']);
  x.g('checkout', '-q', 'main'); await t.changed(['a.txt', 'n.txt']); assert.deepEqual(t.pendingPaths(), ['b.txt']);
});
test('binary, large and symlinked files are skipped', async () => {
  const x = await setup({ 'a.txt': 'a\n' });
  fs.writeFileSync(path.join(x.root, 'b.bin'), Buffer.from([1, 0, 2])); x.w('big', 'x'.repeat(1100000)); fs.symlinkSync('/etc/hosts', path.join(x.root, 'ln'));
  await x.t.changed(['b.bin', 'big', 'ln', '../../etc/hosts']); assert.deepEqual(x.t.pendingPaths(), []);
});
test('restore refuses to write through a symlinked folder', async () => {
  const x = await setup({ 'd/a.txt': 'a\n' });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'out-')); fs.rmSync(path.join(x.root, 'd'), { recursive: true }); fs.symlinkSync(out, path.join(x.root, 'd'));
  await x.t.changed(['d/a.txt']); const r = await x.t.decide('reject');
  assert.equal(r.errors.length, 1); assert.deepEqual(fs.readdirSync(out), []);
});
test('rename and delete by the user in the editor are not agent changes', async () => {
  const x = await setup({ 'd/a.txt': 'a\n', 'd/b.txt': 'b\n' });
  fs.renameSync(path.join(x.root, 'd'), path.join(x.root, 'e')); await x.t.userRenamed('d', 'e'); await x.t.changed(['d/a.txt', 'e/a.txt', 'e/b.txt']);
  assert.deepEqual(x.t.pendingPaths(), []);
  fs.rmSync(path.join(x.root, 'e'), { recursive: true }); await x.t.userDeleted('e'); await x.t.changed(['e/a.txt']); assert.deepEqual(x.t.pendingPaths(), []);
});
test('undo leaves a file alone if it changed since', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', 'agent\n'); await x.t.changed(['a.txt']); await x.t.decide('reject'); x.w('a.txt', 'later\n');
  const r = await x.t.undo(); assert.equal(r.count, 0); assert.equal(x.r('a.txt'), 'later\n');
});
test('BOM and CRLF survive reject', async () => {
  const t0 = '﻿a\r\nb\r\n'; const x = await setup({ 'a.txt': t0 });
  x.w('a.txt', '﻿a\r\nB\r\n'); await x.t.changed(['a.txt']); await x.t.decide('reject'); assert.equal(x.r('a.txt'), t0);
});
test('git: branch, edit and commit in one go stays under review', async () => {
  const x = await setup({ 'a.txt': base, 'b.txt': 'b\n' }, { git: true });
  x.g('checkout', '-qb', 'f'); x.w('a.txt', 'agent\n'); x.g('commit', '-qam', 'agent'); await x.t.changed(['a.txt']);
  assert.deepEqual(x.t.pendingPaths(), ['a.txt']);
});
test('git: reset --hard and merge count as git moves', async () => {
  const x = await setup({ 'a.txt': base, 'b.txt': 'b\n' }, { git: true });
  x.g('checkout', '-qb', 'f'); x.w('b.txt', 'B\n'); x.g('commit', '-qam', 'f'); x.g('checkout', '-q', 'main');
  const t = await x.open(); x.g('merge', '-q', '--ff-only', 'f'); await t.changed(['b.txt']); assert.deepEqual(t.pendingPaths(), []);
  x.g('reset', '-q', '--hard', 'HEAD~1'); await t.changed(['b.txt']); assert.deepEqual(t.pendingPaths(), []);
});
test('a user save seen by the watcher first is still the user\'s', async () => {
  const x = await setup({ 'a.txt': base });
  const agent = base.replace('7', 'agent'); x.w('a.txt', agent); await x.t.changed(['a.txt']);
  x.t.saving.add('a.txt'); x.w('a.txt', 'mine\n' + agent); await x.t.changed(['a.txt']); await x.t.userSaved('a.txt');
  assert.deepEqual((await x.t.hunks('a.txt')).map(h => h.newText), ['agent\n']);
});
test('the first keystroke of a user edit is not taken for a reload', async () => {
  const x = await setup({ 'a.txt': base });
  await x.t.reloaded('a.txt', 'm' + base); assert.ok(!x.t.has('a.txt'));
});

const spyBase = t => { const real = t.base.bind(t), spy = { n: 0 }; t.base = p => { spy.n++; return real(p); }; return spy; };
const uncached = async (t, p) => t.has(p) ? diff(await t.base(p) ?? '', t.current.get(p) ?? '') : [];

test('a pending scan and two unchanged hunk reads cost one baseline read, with isolated copies', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', base.replace('2', 'two').replace('7', 'seven')); await x.t.changed(['a.txt']);
  const want = await uncached(x.t, 'a.txt'), spy = spyBase(x.t);
  const [row] = await x.t.pending();
  row.hunks[0].newText = 'mutated'; row.hunks.pop();
  const one = await x.t.hunks('a.txt'); assert.deepEqual(one, want);
  one[0].oldText = 'mutated'; one.pop();
  assert.deepEqual(await x.t.hunks('a.txt'), want);
  assert.equal(spy.n, 1);
});
test('cached hunks miss on any change of current text or baseline', async () => {
  const x = await setup({ 'a.txt': '\uFEFFa\r\nb\r\n', 'gone.txt': 'g\n', 'keep.txt': 'k\n' });
  const check = async (...paths) => { await x.t.pending(); for (const p of paths) assert.deepEqual(await x.t.hunks(p), await uncached(x.t, p), p); };
  const stale = async (p, change) => { await x.t.pending(); await change(); assert.deepEqual(await x.t.hunks(p), await uncached(x.t, p), p); };
  x.w('a.txt', '\uFEFFa\r\nB\r\n'); x.w('new.txt', ''); x.rm('gone.txt'); await x.t.changed(['a.txt', 'new.txt', 'gone.txt']);
  await check('a.txt', 'new.txt', 'gone.txt');
  await stale('a.txt', async () => { x.w('a.txt', '\uFEFFa\r\nC\r\n'); await x.t.changed(['a.txt']); }); // same length
  await stale('a.txt', () => x.t.setBase('a.txt', 'other\n')); // baseline only
  await stale('new.txt', async () => { x.w('new.txt', 'n\n'); await x.t.changed(['new.txt']); }); // empty creation, then text
  await stale('gone.txt', async () => { x.w('gone.txt', ''); await x.t.changed(['gone.txt']); }); // deleted (null) to empty
  await stale('a.txt', () => x.t.decide('accept', [{ path: 'a.txt' }]));
  await stale('a.txt', () => x.t.undo());
  await stale('a.txt', () => x.t.redo());
  await x.t.undo();
  await stale('a.txt', async () => { fs.renameSync(path.join(x.root, 'a.txt'), path.join(x.root, 'b.txt')); await x.t.userRenamed('a.txt', 'b.txt'); });
  await x.t.decide('accept'); await x.t.pending();
  assert.equal(x.t.reviewed.size, 0, 'removed paths are released by the next scan');
});
test('a scan retries a path that moves under its baseline read, and never caches an unsteady one', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', base.replace('2', 'two')); await x.t.changed(['a.txt']);
  const real = x.t.base.bind(x.t);
  let moves = 1, n = 0;
  x.t.base = async p => { const text = await real(p); if (n++ < moves) x.t.current.set(p, `${base}${n}\n`); return text; };
  let [row] = await x.t.pending();
  assert.equal(row.text, `${base}1\n`); assert.equal(n, 2); assert.equal(x.t.reviewed.size, 1);
  moves = Infinity;
  [row] = await x.t.pending();
  assert.equal(n, 5, 'two tries, then the uncached read'); assert.equal(row.text, `${base}5\n`); assert.equal(x.t.reviewed.size, 0);
  x.t.base = async p => { const text = await real(p); x.t.current.delete(p); return text; };
  assert.deepEqual(await x.t.pending(), []);
});
test('a scan recovers from a pruned baseline only when the baseline was replaced', async () => {
  const x = await setup({ 'a.txt': base });
  x.w('a.txt', base.replace('2', 'two')); await x.t.changed(['a.txt']);
  const real = x.t.base.bind(x.t), gone = () => Object.assign(new Error('gone'), { code: 'ENOENT' });
  let n = 0;
  x.t.base = async p => { if (n++) return real(p); await x.t.setBase(p, 'replaced\n'); throw gone(); };
  const [row] = await x.t.pending();
  assert.equal(row.removed, 1); assert.equal(n, 2);
  x.t.base = async () => { throw gone(); };
  await assert.rejects(x.t.pending(), /gone/);
});

test('a scan builds its row and cache from one read of the text, even if it moves right after', async () => {
  const x = await setup({ 'a.txt': base });
  const first = base.replace('2', 'two');
  x.w('a.txt', first); await x.t.changed(['a.txt']);
  const real = x.t.steadyBase.bind(x.t);
  x.t.steadyBase = async p => { const seen = await real(p); x.t.current.set(p, base.replace('7', 'seven')); return seen; };
  const [row] = await x.t.pending();
  assert.equal(row.text, first);
  x.t.current.set('a.txt', first);
  assert.deepEqual(await x.t.hunks('a.txt'), await uncached(x.t, 'a.txt'));
});

test("only Vetted's own two files are left out of .vetted", async () => {
  for (const git of [false, true]) {
    const own = ['.vetted/why.jsonl', '.vetted/.gitignore'], shown = ['.vetted/evil.sh', 'src/.vetted/why.jsonl'];
    const first = await setup(Object.fromEntries([...own, ...shown].map(p => [p, '# old\n'])), { git });
    assert.deepEqual([...first.t.index.keys()].sort(), shown.slice().sort(), `first scan, git ${git}`);
    const x = await setup({ 'a.txt': 'a\n' }, { git });
    for (const p of [...own, ...shown]) x.w(p, '# new\n');
    await x.t.changed([...own, ...shown]);
    assert.deepEqual(x.t.pendingPaths(), shown, `watcher, git ${git}`);
    assert.deepEqual((await x.open()).pendingPaths(), shown, `restart, git ${git}`);
  }
});
