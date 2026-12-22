// Runs the real git layer against a throwaway repository: diff/log parsing, ref validation and
// the hardening that stops repo config from running programs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, describe, test } from 'node:test';
import {
  defaultBranch,
  differsFromHead,
  LOG_FORMAT,
  mergeBase,
  NO_EXTERNAL,
  parseLog,
  parseUnifiedDiff,
  prRefs,
  runGit,
  untrackedFiles,
  validateRef,
} from '../src/git';

let repo: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2024-01-02T00:00:00Z', GIT_COMMITTER_DATE: '2024-01-02T00:00:00Z' } });
const write = (f: string, s: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
  fs.writeFileSync(path.join(repo, f), s);
};

before(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-git-')));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tess');
  git('config', 'commit.gpgsign', 'false');
  write('src/cart.ts', ['export function total(items) {', '  let sum = 0;', '  for (const i of items) sum += i.price;', '  return sum;', '}', ''].join('\n'));
  git('add', '.');
  git('commit', '-q', '-m', 'Add cart total');
  write('src/cart.ts', ['export function total(items) {', '  let sum = 0;', '  for (const i of items) sum += i.price * i.qty;', '  return sum;', '}', ''].join('\n'));
  git('commit', '-qam', 'Count quantities in total (#42)', '-m', 'Customers buying 2 of an item were charged once.');
  git('checkout', '-q', '-b', 'feature');
  write('src/cart.ts', ['export function total(items, discount = 0) {', '  let sum = 0;', '  for (const i of items) sum += i.price * i.qty;', '  return sum - discount;', '}', ''].join('\n'));
  git('commit', '-qam', 'Support discounts');
  write('src/new.ts', 'export const x = 1;\n');
  write('src/cart.ts', fs.readFileSync(path.join(repo, 'src/cart.ts'), 'utf8') + '// TODO: rounding\n');
});

describe('git layer', () => {
  test('validateRef accepts refs and rejects options, ranges and rev:path', () => {
    for (const ok of ['main', 'origin/main', 'HEAD~3', 'v1.2.0', 'abc1234', '@{u}', 'feature/x-y']) assert.equal(validateRef(ok), ok);
    for (const bad of ['--output=/tmp/x', '-p', 'main..feature', 'HEAD:secret.txt', '', 'a b', '$(id)']) assert.throws(() => validateRef(bad));
  });

  test('repo config cannot run an external diff program', async () => {
    const marker = path.join(repo, 'pwned');
    git('config', 'diff.external', `sh -c "touch ${marker}"`);
    try {
      const out = await runGit(repo, ['diff', ...NO_EXTERNAL, 'HEAD']);
      assert.match(out, /TODO: rounding/);
      assert.ok(!fs.existsSync(marker), 'diff.external must not run');
    } finally {
      git('config', '--unset', 'diff.external');
    }
  });

  test('working-tree diff vs merge-base parses into files and hunks with line numbers', async () => {
    assert.equal(await defaultBranch(repo), 'main');
    const base = await mergeBase(repo, 'main');
    const files = parseUnifiedDiff(await runGit(repo, ['diff', ...NO_EXTERNAL, '-U3', '--src-prefix=a/', '--dst-prefix=b/', '--end-of-options', base, '--']));
    assert.equal(files.length, 1);
    const f = files[0];
    assert.equal(f.newPath, 'src/cart.ts');
    assert.equal(f.status, 'modified');
    assert.equal(f.additions, 3);
    assert.equal(f.deletions, 2);
    assert.deepEqual(f.hunks.flatMap((h) => h.added), [1, 4, 6]);
    assert.deepEqual(await untrackedFiles(repo), ['src/new.ts']);
    assert.equal(await differsFromHead(repo, 'src/cart.ts'), true);
  });

  test('git log -L parses commits, messages and PR numbers for one function', async () => {
    const out = await runGit(repo, ['log', '-L1,5:src/cart.ts', ...NO_EXTERNAL, '-n5', LOG_FORMAT, '--end-of-options', 'HEAD']);
    const commits = parseLog(out);
    assert.deepEqual(commits.map((c) => c.subject), ['Support discounts', 'Count quantities in total (#42)', 'Add cart total']);
    assert.equal(commits[1].author, 'Tess');
    assert.equal(commits[1].date, '2024-01-02');
    assert.match(commits[1].body, /charged once/);
    assert.deepEqual(prRefs(`${commits[1].subject}\n${commits[1].body}`), ['#42']);
    assert.equal(commits[2].parents.length, 0);
    assert.equal(commits[2].files[0].status, 'added');
    const h = commits[1].files[0].hunks[0];
    assert.deepEqual(h.added, [3]);
    assert.deepEqual(h.removed, [3]);
  });

  test('parser handles renames, deletions, new files, binaries and "no newline" markers', () => {
    const diff = [
      'diff --git a/old name.ts b/new name.ts',
      'similarity index 90%',
      'rename from old name.ts',
      'rename to new name.ts',
      '--- a/old name.ts',
      '+++ b/new name.ts',
      '@@ -1,2 +1,2 @@ class A',
      ' keep',
      '-a',
      '+b',
      '\\ No newline at end of file',
      'diff --git a/gone.ts b/gone.ts',
      'deleted file mode 100644',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '--- not a header, a removed line starting with dashes',
      'diff --git a/img.png b/img.png',
      'new file mode 100644',
      'Binary files /dev/null and b/img.png differ',
    ].join('\n');
    const [ren, del, bin] = parseUnifiedDiff(diff);
    assert.equal(ren.status, 'renamed');
    assert.equal(ren.oldPath, 'old name.ts');
    assert.equal(ren.newPath, 'new name.ts');
    assert.equal(ren.hunks[0].context, 'class A');
    assert.deepEqual(ren.hunks[0].added, [2]);
    assert.equal(del.status, 'deleted');
    assert.equal(del.newPath, undefined);
    assert.equal(del.deletions, 1);
    assert.equal(bin.binary, true);
    assert.equal(bin.status, 'added');
  });
});
