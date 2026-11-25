'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const { Tracker } = require('../src/tracker'), { flags, groups } = require('../src/summary');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-')));
const git = (root, ...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' }).toString();
async function setup(files, isGit) {
  const dir = tmp(), root = path.join(dir, 'p'), storeDir = path.join(dir, 's'); fs.mkdirSync(root);
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  for (const [p, t] of Object.entries(files)) w(p, t);
  if (isGit) { git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'one'); }
  const open = async o => { const t = new Tracker({ root, storeDir }); await t.start(o); return t; };
  return { dir, root, storeDir, w, open, r: p => fs.readFileSync(path.join(root, p), 'utf8'), t: await open() };
}
const wait = ms => new Promise(r => setTimeout(r, ms));

test('undo works after a reload', async () => {
  const x = await setup({ 'a.txt': 'a\n' });
  x.w('a.txt', 'agent\n'); await x.t.changed(['a.txt']); await x.t.decide('reject'); assert.equal(x.r('a.txt'), 'a\n');
  const t = await x.open(); assert.equal(t.undoStack.length, 1); await t.undo(); assert.equal(x.r('a.txt'), 'agent\n'); assert.ok(t.has('a.txt'));
});
test('undo file is private and capped', async () => {
  const x = await setup({ 'a.txt': 'a\n' });
  for (let i = 0; i < 8; i++) { x.w('a.txt', String(i).repeat(900000)); await x.t.changed(['a.txt']); await x.t.decide('accept'); }
  const st = fs.statSync(path.join(x.storeDir, 'undo.json')); assert.equal(st.mode & 0o777, 0o600); assert.ok(st.size <= 5 * 1024 * 1024, String(st.size));
});
test('ignored files are accepted quietly and do not come back later', async () => {
  const x = await setup({ 'log.txt': 'a\n' });
  x.w('log.txt', 'b\n'); await x.t.changed(['log.txt']); await x.t.ignore('log.txt', true); assert.ok(!x.t.has('log.txt'));
  x.w('log.txt', 'c\n'); await x.t.changed(['log.txt']); assert.ok(!x.t.has('log.txt'));
  const t = await x.open(); assert.ok(t.ignored.has('log.txt')); await t.ignore('log.txt', false); assert.ok(!t.has('log.txt'));
  x.w('log.txt', 'd\n'); await t.changed(['log.txt']); assert.ok(t.has('log.txt'));
});
test('progress counts decisions and starts over with new work', async () => {
  const x = await setup({ 'a.txt': '1\n2\n3\n4\n5\n' });
  x.w('a.txt', 'x\n2\n3\n4\ny\n'); await x.t.changed(['a.txt']); const [h] = await x.t.hunks('a.txt');
  await x.t.decide('accept', [{ path: 'a.txt', key: h }]); assert.equal(x.t.decided, 1);
  await x.t.undo(); assert.equal(x.t.decided, 0); await x.t.decide('accept'); assert.equal(x.t.decided, 2);
  x.w('a.txt', 'z\n'); await x.t.changed(['a.txt']); assert.equal(x.t.decided, 0);
});
test('write times survive a reload', async () => {
  const x = await setup({ 'a.txt': 'a\n' }); x.w('a.txt', 'b\n'); await x.t.changed(['a.txt']);
  const when = x.t.times.get('a.txt'); assert.ok(when); await wait(20); const t = await x.open(); assert.equal(t.times.get('a.txt'), when);
});
test('changes that cannot be reviewed are named, never read or pending', async () => {
  const x = await setup({ '.gitignore': '*.log\n', 'big.csv': 'x'.repeat(1100000) }, true); await wait(10);
  x.w('big.csv', 'y'.repeat(1200000)); x.w('.env', 'K=1'); x.w('n.bin', Buffer.from([0, 1])); x.w('x.log', 'l');
  await x.t.changed(['big.csv', '.env', 'n.bin', 'x.log']);
  assert.deepEqual([...x.t.notices.keys()].sort(), ['.env', 'big.csv', 'n.bin']); assert.deepEqual(x.t.pendingPaths(), []);
  assert.ok(!fs.readFileSync(path.join(x.storeDir, 'index.json'), 'utf8').includes('K=1'));
  const t = await x.open(); await t.dismissNotices(); const t2 = await x.open(); assert.equal(t2.notices.size, 0); // dismissed stays dismissed
});
test('a git move is reported', async () => {
  const x = await setup({ 'a.txt': 'a\n' }, true); git(x.root, 'checkout', '-qb', 'f'); x.w('a.txt', 'b\n'); git(x.root, 'commit', '-qam', 'f'); git(x.root, 'checkout', '-q', 'main');
  const t = await x.open(); git(x.root, 'merge', '-q', '--ff-only', 'f'); await t.changed(['a.txt']);
  assert.equal(t.lastMove.count, 1); assert.match(t.lastMove.what, /^merge/);
});
test('a new worktree shows everything done since it was made, and reject restores it', async () => {
  const x = await setup({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' }, true), wt = path.join(x.dir, 'wt');
  git(x.root, 'worktree', 'add', '-q', '-b', 'agent', wt); const ref = git(wt, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(wt, 'a.txt'), 'A\n'); git(wt, 'commit', '-qam', 'agent'); fs.writeFileSync(path.join(wt, 'b.txt'), 'B\n'); fs.unlinkSync(path.join(wt, 'c.txt')); fs.writeFileSync(path.join(wt, 'n.txt'), 'n\n');
  const o = { root: wt, storeDir: path.join(x.dir, 's2') }; let t = new Tracker(o); await t.start({ ref, since: fs.statSync(wt).birthtimeMs });
  assert.deepEqual(t.pendingPaths(), ['a.txt', 'b.txt', 'c.txt', 'n.txt']);
  t = new Tracker(o); await t.start(); assert.deepEqual(t.pendingPaths(), ['a.txt', 'b.txt', 'c.txt', 'n.txt']);
  await t.decide('reject'); assert.equal(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8'), 'a\n'); assert.equal(fs.readFileSync(path.join(wt, 'c.txt'), 'utf8'), 'c\n'); assert.ok(!fs.existsSync(path.join(wt, 'n.txt')));
});
test('repositories inside a folder are found and left to their own tracker', async () => {
  const dir = tmp(); fs.mkdirSync(path.join(dir, 'one/src'), { recursive: true }); fs.writeFileSync(path.join(dir, 'one/src/a.txt'), 'a'); fs.writeFileSync(path.join(dir, 'top.txt'), 't'); git(path.join(dir, 'one'), 'init', '-q');
  const t = new Tracker({ root: dir, storeDir: tmp() }); await t.start(); assert.deepEqual(t.repos, ['one']); assert.deepEqual([...t.index.keys()], ['top.txt']);
});
test('an older saved record is upgraded without inventing new files', async () => {
  const x = await setup({ 'a.txt': 'a\n', 'b.bin': Buffer.from([0]) }); const f = path.join(x.storeDir, 'index.json'), d = JSON.parse(fs.readFileSync(f));
  fs.writeFileSync(f, JSON.stringify({ root: d.root, head: d.head, files: d.files })); const t = await x.open(); assert.deepEqual(t.pendingPaths(), []); assert.ok(t.others.has('b.bin'));
});
test('a lost copy is not shown as a new file', async () => {
  const x = await setup({ 'a.txt': 'a\n' }); fs.rmSync(path.join(x.storeDir, 'objects'), { recursive: true }); const t = await x.open(); assert.deepEqual(t.pendingPaths(), []);
});
test('flags name the matched word on added lines only', () => {
  assert.deepEqual(flags([{ oldText: 'token = 1\n', newText: 'x\n' }]), []);
  assert.deepEqual(flags([{ oldText: '', newText: 'cur.execute("DROP TABLE x")\n# TODO later\n' }]), ['DROP TABLE', 'TODO']);
});
test('groups split on a quiet gap, newest first', () => {
  const g = groups([{ path: 'b', time: 1000 }, { path: 'a', time: 2000 }, { path: 'c', time: 500000 }]);
  assert.deepEqual(g.map(x => x.files.map(f => f.path)), [['c'], ['a', 'b']]);
});
