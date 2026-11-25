'use strict';
// A file that was there before tracking must never look like one the agent created,
// because rejecting a created file deletes it.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const { Tracker } = require('../src/tracker');
async function setup(files, git) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))), root = path.join(dir, 'p'); fs.mkdirSync(root);
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  for (const [p, t] of Object.entries(files)) w(p, t);
  if (git) for (const a of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'x']]) execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' });
  await new Promise(r => setTimeout(r, 30));
  const t = new Tracker({ root, storeDir: path.join(dir, 's') }); await t.start();
  return { t, root, w, has: p => fs.existsSync(path.join(root, p)) };
}
test('large file that shrinks is not "created"', async () => {
  const x = await setup({ 'data.txt': 'x'.repeat(1100000) });
  x.w('data.txt', 'small\n'); await x.t.changed(['data.txt']); await x.t.decide('reject'); assert.ok(x.has('data.txt'));
});
test('binary file that becomes text is not "created"', async () => {
  const x = await setup({ 'b.dat': Buffer.from([1, 0, 2]) });
  x.w('b.dat', 'text\n'); await x.t.changed(['b.dat']); await x.t.decide('reject'); assert.ok(x.has('b.dat'));
});
test('gitignored file that stops being ignored is not "created"', async () => {
  const x = await setup({ '.gitignore': 'data/\n', 'data/keep.csv': 'mine\n' }, true);
  x.w('.gitignore', '\n'); await x.t.changed(['.gitignore', 'data/keep.csv']); await x.t.decide('reject'); assert.ok(x.has('data/keep.csv'));
});
test('a file inside a nested repository is left alone', async () => {
  const x = await setup({ 'a.txt': 'a\n' }, true);
  fs.mkdirSync(path.join(x.root, 'sub')); execFileSync('git', ['-C', path.join(x.root, 'sub'), 'init', '-q']);
  x.w('sub/f.txt', 'f\n'); await x.t.changed(['sub/f.txt']); assert.deepEqual(x.t.pendingPaths(), []);
});
test('a really new file can still be rejected', async () => {
  const x = await setup({ 'a.txt': 'a\n' });
  x.w('new.txt', 'n\n'); await x.t.changed(['new.txt']); assert.equal(x.t.kind('new.txt'), 'created'); await x.t.decide('reject'); assert.ok(!x.has('new.txt'));
});
test('an un-ignored file rewritten by temp-file-and-rename is not "created"', async () => {
  const x = await setup({ '.gitignore': 'data/\n*.csv\n', 'data/keep.txt': 'mine\n', 'one.csv': 'mine\n' }, true);
  x.w('.gitignore', '\n');
  for (const p of ['data/keep.txt', 'one.csv']) { x.w(p + '.tmp', 'agent\n'); fs.renameSync(path.join(x.root, p + '.tmp'), path.join(x.root, p)); }
  await x.t.changed(['.gitignore', 'data/keep.txt', 'one.csv']); await x.t.decide('reject');
  assert.ok(x.has('data/keep.txt')); assert.ok(x.has('one.csv')); assert.equal(x.t.notices.size, 2);
});
test('the same, done while the editor was closed', async () => {
  const x = await setup({ '.gitignore': '*.csv\n', 'one.csv': 'mine\n' }, true);
  x.w('.gitignore', '\n'); x.w('t', 'agent\n'); fs.renameSync(path.join(x.root, 't'), path.join(x.root, 'one.csv'));
  const t = new Tracker({ root: x.root, storeDir: x.t.storeDir }); await t.start(); await t.decide('reject'); assert.ok(x.has('one.csv'));
});
test('temp-file-and-rename on a tracked file is an ordinary change', async () => {
  const x = await setup({ 'a.txt': 'a\n' });
  x.w('t.tmp', 'agent\n'); fs.renameSync(path.join(x.root, 't.tmp'), path.join(x.root, 'a.txt')); await x.t.changed(['a.txt', 't.tmp']);
  assert.equal(x.t.kind('a.txt'), 'modified'); await x.t.decide('reject'); assert.equal(fs.readFileSync(path.join(x.root, 'a.txt'), 'utf8'), 'a\n');
});
test('a worktree inside the project is not taken for a separate repository', async () => {
  const x = await setup({ 'a.txt': 'a\n' }, true); execFileSync('git', ['-C', x.root, 'worktree', 'add', '-q', '-b', 'w', path.join(x.root, '.claude/worktrees/w')], { stdio: 'pipe' });
  await x.t.list(); assert.deepEqual(x.t.repos, []);
});
