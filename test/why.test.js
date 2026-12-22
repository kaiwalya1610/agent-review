'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const { parseJournal, whyFor, readJournal, codeStrip, WHY_INSTRUCTIONS } = require('../src/why');

const line = e => JSON.stringify(e) + '\n';
const change = (kind = 'modified', file = 'src/a.js') => ({ path: file, kind, hunk: { oldText: '  attempt < 3\n', newText: '  attempt < 5\n\n' } });

test('only an exact file and line match gives a reason, and the latest one wins', () => {
  const entries = parseJournal(line({ file: 'src/a.js', line: 'attempt < 5', why: 'first' })
    + line({ file: 'src/a.js', line: '   attempt < 5  ', why: 'latest' }) + line({ file: 'src/b.js', line: 'attempt < 5', why: 'other file' }));
  assert.equal(whyFor(entries, change()), 'latest');
  assert.equal(whyFor(parseJournal(line({ file: 'src/a.js', line: 'attempt < 3', why: 'removed' })), change()), 'removed');
  assert.equal(whyFor(entries, change('modified', 'a.js')), '');
  for (const near of ['attempt < 50', 'attempt < 5;', 'attempt<5', 'attempt']) assert.equal(whyFor([{ file: 'src/a.js', line: near, why: 'no' }], change()), '', near);
});

test('an entry without a line speaks only for a created or deleted file', () => {
  for (const extra of [{}, { line: '' }, { line: '  ' }]) {
    const entries = [{ file: 'src/a.js', why: 'whole file', ...extra }];
    assert.equal(whyFor(entries, change('modified')), '');
    assert.equal(whyFor(entries, change('created')), 'whole file');
    assert.equal(whyFor(entries, change('deleted')), 'whole file');
  }
  assert.equal(whyFor([{ file: 'src/a.js', line: 7, why: 'no' }], change('created')), '');
});

test('the reason is one plain line of at most 280 characters', () => {
  const out = whyFor([{ file: 'src/a.js', line: 'attempt < 5', why: ` two\nlines ${'x'.repeat(400)}` }], change());
  assert.equal(out.length, 280);
  assert.match(out, /^two lines x/);
});

test('lines that do not parse or lack a file or why are skipped, a half-written last one included', () => {
  const text = `${line({ file: 'a', why: 'ok' })}null\n[1]\n"s"\nnot json\n${line({ file: 1, why: 'x' })}${line({ file: 'a' })}{"file":"a","why":"half`;
  assert.deepEqual(parseJournal(text), [{ file: 'a', why: 'ok' }]);
});

test('the journal is read only when it changed, only its last 256 KB, and may be missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-why-')), file = path.join(dir, 'why.jsonl');
  assert.deepEqual((await readJournal(file)).entries, []);
  fs.writeFileSync(path.join(dir, 'plain'), 'x');
  assert.deepEqual((await readJournal(path.join(dir, 'plain', 'why.jsonl'))).entries, []);
  fs.writeFileSync(file, line({ file: 'a', why: 'small' }));
  const first = await readJournal(file);
  assert.deepEqual(first.entries.map(e => e.why), ['small']);
  assert.equal(await readJournal(file, first), first);
  const pad = i => line({ file: 'a', why: `entry ${String(i).padStart(5, '0')} ${'p'.repeat(1000)}` });
  fs.writeFileSync(file, Array.from({ length: 400 }, (_, i) => pad(i)).join(''));
  const big = await readJournal(file, first);
  assert.ok(big.entries.length > 200 && big.entries.length <= Math.floor(262144 / pad(0).length));
  assert.match(big.entries.at(-1).why, /^entry 00399/);
  assert.equal(big.entries.some(e => e.why.startsWith('entry 00000')), false);
});

test('a journal that is not a plain readable file gives no entries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-why-')), at = name => path.join(dir, name);
  fs.writeFileSync(at('real'), line({ file: 'a', why: 'linked' }));
  fs.symlinkSync(at('real'), at('link'));
  fs.symlinkSync('loop', at('loop'));
  fs.writeFileSync(at('locked'), line({ file: 'a', why: 'locked' }), { mode: 0 });
  const locked = process.getuid?.() === 0 ? [] : [at('locked')];
  for (const bad of [dir, at('link'), at('loop'), ...locked]) assert.deepEqual((await readJournal(bad)).entries, [], bad);
  if (process.platform === 'win32') return;
  // In a child process: opening a FIFO that nothing writes to never returns.
  execFileSync('mkfifo', [at('fifo')]);
  const code = `require(${JSON.stringify(require.resolve('../src/why'))}).readJournal(process.argv[1]).then(r => process.stdout.write(String(r.entries.length)))`;
  assert.equal(execFileSync(process.execPath, ['-e', code, at('fifo')], { timeout: 5000 }).toString(), '0');
});

test('the code strip is short, unindented and counts what it leaves out', () => {
  assert.deepEqual(codeStrip({ oldText: '    if (a) {\r\n      b();\r\n    }\r\n', newText: '' }), { removed: ['if (a) {', '  b();', '}'], added: [], more: 0 });
  const long = codeStrip({ oldText: '\told\n', newText: `\t\t${'y'.repeat(300)}\n\n\t1\n\t2\n\t3\n\t4\n` });
  assert.deepEqual(long.removed, ['old']);
  assert.equal(long.added.length, 4);
  assert.equal(long.added[0], '\t' + 'y'.repeat(159));
  assert.equal(long.more, 2);
  assert.deepEqual(codeStrip({ oldText: '', newText: '' }), { removed: [], added: [], more: 0 });
});

test('the instructions hide only the two files Vetted owns, never the folder', () => {
  assert.match(WHY_INSTRUCTIONS, /\.gitignore is missing, create it with two lines: why\.jsonl and \.gitignore\./);
});

test('the instructions name the journal and its fields', () => {
  for (const part of ['.vetted/why.jsonl', '"file"', '"line"', '"why"', '.vetted/.gitignore']) assert.ok(WHY_INSTRUCTIONS.includes(part), part);
});
