'use strict';
// Whole-project scope: the file map, picking files, reading them within limits, and the rounds that tie them to a provider.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const { explain, changeRequest } = require('../src/explain/automatic');
const { createLedger } = require('../src/walkthrough/evidence');
const { buildWalkthroughRequest } = require('../src/walkthrough/agent');
const { listFiles, sourceTexts, projectMap, readPicks, newUsed, MAP_BYTES, LIMITS: P } = require('../src/walkthrough/project');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-proj-')));
const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
const gitIn = root => args => new Promise(resolve => execFile('git', ['-C', root, ...args], { maxBuffer: 64 << 20 }, (err, out) => resolve(err ? null : out)));
const sha = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);

// A repository with committed code, an untracked file and every kind of file that must never be listed.
function fixture() {
  const root = tmp(), outside = tmp();
  const git = (...a) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', '-C', root, ...a], { stdio: 'pipe' });
  git('init', '-q');
  put(root, '.gitignore', 'ignored.js\nbuild/\n');
  put(root, 'src/app.js', 'const { load } = require("./load");\n\nfunction main() {\n  return load();\n}\n\nmodule.exports = { main };\n');
  put(root, 'src/load.js', 'function load() {\n  return 42;\n}\nclass Loader {}\nmodule.exports = { load };\n');
  put(root, 'README.md', '# Demo\n\n## Usage\n');
  put(root, 'package.json', '{"name":"demo"}\n');
  put(root, 'package-lock.json', '{"lockfileVersion":3}\n');
  put(root, '.env', 'KEY=abc\n');
  put(root, 'deploy/secrets.pem', 'x\n');
  put(root, 'node_modules/dep/index.js', 'function dep() {}\n');
  put(root, 'media/vendor/lib.min.js', 'function a(){}\n');
  put(root, 'scripts/build/run.js', 'function run() {}\n'); // the project's own code, in a folder named like build output
  put(root, '.vetted/why.jsonl', '{"why":"private"}\n');
  put(root, 'big.js', 'x'.repeat(P.fileBytes + 1));
  put(root, 'bin.js', 'abc\0def\n');
  put(root, 'gone.js', 'function gone() {}\n');
  put(outside, 'leak.js', 'function leak() {}\n');
  fs.symlinkSync(path.join(outside, 'leak.js'), path.join(root, 'src/link.js'));
  fs.symlinkSync(path.join(root, 'src/load.js'), path.join(root, 'src/inner.js'));
  git('add', '-f', '.');
  git('commit', '-q', '-m', 'init');
  fs.rmSync(path.join(root, 'gone.js')); // still in the index, gone from disk
  put(root, 'ignored.js', 'function hidden() {}\n');
  put(root, 'dist/out.js', 'function built() {}\n'); // untracked build output
  put(root, 'build/gen.js', 'function gen() {}\n');
  put(root, 'src/fresh.js', 'function fresh() {}\n');
  return { root, outside, git: gitIn(root) };
}
const ids = files => files.map(f => f.id).sort();

test('files are listed from git, with committed and untracked code, and none of what must stay out', async () => {
  const { root, git } = fixture();
  const files = await listFiles([{ root, git }]);
  assert.deepEqual(ids(files), ['README.md', 'package.json', 'scripts/build/run.js', 'src/app.js', 'src/fresh.js', 'src/load.js']);
  const app = files.find(f => f.id === 'src/app.js');
  assert.equal(app.lines, 7);
  assert.deepEqual(app.names, ['main']);
  assert.deepEqual(files.find(f => f.id === 'src/load.js').names, ['load', 'Loader']);
  assert.deepEqual(files.find(f => f.id === 'README.md').names, ['Demo', 'Usage']);
});

test('copies of the project that agents check out inside it are never searched or listed', async () => {
  const { root, git } = fixture(), copy = '.claude/worktrees/agent-1';
  execFileSync('git', ['-C', root, 'worktree', 'add', '-q', '--detach', copy], { stdio: 'pipe' });
  put(root, '.tool/tmp/load.js', 'function load() {}\n'); // a tool's leftovers, in a hidden folder
  assert.ok(fs.existsSync(path.join(root, copy, 'src/load.js')));
  const rels = async src => (await sourceTexts([{ root, ...src }])).map(f => f.rel).sort();
  assert.deepEqual(await rels({ git }), ['scripts/build/run.js', 'src/app.js', 'src/fresh.js', 'src/load.js']);
  // The editor's finder knows nothing of git, so it does return the copy.
  const find = async () => ['src/load.js', `${copy}/src/load.js`, '.worktrees/b/src/load.js', '.tool/tmp/load.js'];
  assert.deepEqual(await rels({ find }), ['src/load.js']);
  assert.ok(!ids(await listFiles([{ root, git }])).some(id => id.includes('worktrees')));
  assert.ok(!ids(await listFiles([{ root, find }])).some(id => id.includes('worktrees')));
  // A worktree opened as the workspace is the project itself.
  assert.ok((await sourceTexts([{ root: path.join(root, copy), git: gitIn(path.join(root, copy)) }])).some(f => f.rel === 'src/load.js'));
});

test('outside git the supplied finder is used, and unsafe or secret names it returns are dropped', async () => {
  const root = tmp();
  put(root, 'a.py', 'def run():\n    pass\n');
  put(root, '.env.local', 'K=1\n');
  put(root, 'node_modules/x/i.js', 'function x() {}\n');
  const find = async () => ['a.py', '.env.local', '../a.py', '/etc/passwd', 'node_modules/x/i.js', 'a/../a.py', 'missing.py', ''];
  assert.deepEqual(ids(await listFiles([{ root, git: gitIn(root), find }])), ['a.py']); // not a repository, so git yields nothing
  assert.deepEqual(ids(await listFiles([{ root, find }])), ['a.py']);
});

test('a named pipe among the files neither hangs the listing nor is listed', { skip: process.platform === 'win32' }, async () => {
  const root = tmp();
  execFileSync('mkfifo', [path.join(root, 'pipe.js')]);
  put(root, 'ok.js', 'function ok() {}\n');
  assert.deepEqual(ids(await listFiles([{ root, find: async () => ['pipe.js', 'ok.js'] }])), ['ok.js']);
});

test('several roots get unambiguous ids', async () => {
  const [a, b] = [tmp(), tmp()];
  put(a, 'x.js', 'function one() {}\n'); put(b, 'x.js', 'function two() {}\n');
  const files = await listFiles([{ root: a, find: async () => ['x.js'] }, { root: b, find: async () => ['x.js'] }]);
  assert.equal(files.length, 2);
  assert.equal(new Set(files.map(f => f.id)).size, 2);
  assert.ok(files.every(f => f.id.endsWith('x.js') && f.id !== 'x.js'));
});

test('the map names files and declarations but carries no file contents', async () => {
  const { root, git } = fixture();
  put(root, 'src/secretish.js', 'const API_KEY = "AKIAIOSFODNN7EXAMPLE";\nfunction use() {}\n');
  const map = projectMap(await listFiles([{ root, git }]), 'how does load work?');
  assert.match(map.text, /src\/load\.js \(5 lines\): load, Loader/);
  assert.match(map.text, /src\/app\.js \(7 lines\): main/);
  assert.doesNotMatch(map.text, /return 42|require\(|AKIAIOSFODNN7EXAMPLE|\.env|node_modules|why\.jsonl/);
  assert.equal(map.omitted, 0);
});

test('a 5,000-file project stays inside the map budget, keeps the files the question names, and says what it left out', async () => {
  const root = tmp(), rels = [];
  for (let i = 0; i < 5000; i++) {
    const rel = `pkg${i % 50}/module${i}/index.js`;
    rels.push(rel);
    put(root, rel, `function handler${i}() {\n  return ${i};\n}\n` + Array.from({ length: 150 }, (_, n) => `  const value${n} = compute(${n}) + ${i}; // keeps the file the size of real code`).join('\n') + '\n');
  }
  put(root, 'pkg7/billing/invoice.js', 'function createInvoice() {}\n');
  rels.push('pkg7/billing/invoice.js');
  const started = Date.now();
  const files = await listFiles([{ root, find: async () => rels }]);
  const map = projectMap(files, 'how is an invoice created?');
  const took = Date.now() - started;
  assert.equal(files.length, 5001);
  assert.ok(Buffer.byteLength(map.text) <= MAP_BYTES, `${Buffer.byteLength(map.text)} bytes`);
  assert.match(map.text, /pkg7\/billing\/invoice\.js \(1 line\): createInvoice/);
  console.log(`      5,001 files listed and mapped in ${took} ms, map ${Buffer.byteLength(map.text)} bytes`);
  assert.ok(map.omitted > 0);
  assert.match(map.text, new RegExp(`Left out.*${map.omitted} files`));
  assert.match(map.text, /pkg3\/ \d+ files/);
  assert.ok(took < 5000, `took ${took} ms`);
});

test('only listed files can be read: names that are not in the list are dropped, never joined to a path', async () => {
  const { root, outside, git } = fixture();
  const files = await listFiles([{ root, git }]), used = newUsed();
  const picks = [{ file: '.env' }, { file: '../x' }, { file: path.join(outside, 'leak.js') }, { file: 'ignored.js' }, { file: 'src/link.js' },
    { file: 'src/inner.js' }, { file: 'gone.js' }, { file: 'src/../src/app.js' }, { file: 'SRC/APP.JS' }, { file: 42 }, null, 'src/app.js', { file: 'src/load.js' }];
  const { reads, skipped } = await readPicks(picks, files, used);
  assert.deepEqual(reads.map(r => r.entry.id), ['src/load.js']);
  assert.equal(skipped.length, picks.length - 1);
});

test('a small file is read whole with its true line numbers; a range and a symbol give the lines around them', async () => {
  const root = tmp();
  const body = Array.from({ length: 300 }, (_, i) => `// line ${i + 1}`);
  body.splice(99, 0, 'function target() {', '  return 1;', '}');
  put(root, 'big.js', body.join('\n') + '\n');
  put(root, 'small.js', 'function s() {}\n');
  const files = await listFiles([{ root, find: async () => ['big.js', 'small.js'] }]);
  const used = () => (newUsed());
  let out = await readPicks([{ file: 'small.js' }], files, used());
  assert.deepEqual([out.reads[0].startLine, out.reads[0].endLine, out.reads[0].text], [1, 1, 'function s() {}']);
  out = await readPicks([{ file: 'big.js', lines: [150, 152] }], files, used());
  assert.deepEqual([out.reads[0].startLine, out.reads[0].endLine], [150, 152]);
  assert.equal(out.reads[0].text, body.slice(149, 152).join('\n'));
  out = await readPicks([{ file: 'big.js', symbol: 'target' }], files, used());
  assert.equal(out.reads[0].startLine, 100);
  assert.equal(out.reads[0].text, body.slice(99, out.reads[0].endLine).join('\n'));
  out = await readPicks([{ file: 'big.js', lines: [290, 9999] }], files, used());
  assert.deepEqual([out.reads[0].startLine, out.reads[0].endLine], [290, 303]);
});

test('a byte-order mark and CRLF endings leave line numbers and text as the editor shows them', async () => {
  const root = tmp();
  put(root, 'w.js', '\uFEFFfunction w() {\r\n  return 1;\r\n}\r\n');
  const files = await listFiles([{ root, find: async () => ['w.js'] }]);
  assert.equal(files[0].lines, 3);
  const { reads } = await readPicks([{ file: 'w.js' }], files, newUsed());
  assert.equal(reads[0].text, 'function w() {\n  return 1;\n}');
  assert.equal(reads[0].endLine, 3);
});

test('across rounds at most 10 files, 1,200 lines and 120 KB are read, and one file cannot take it all', async () => {
  const root = tmp(), names = [];
  for (let i = 0; i < 14; i++) { names.push(`f${i}.js`); put(root, `f${i}.js`, Array.from({ length: 500 }, (_, n) => `const v${n} = ${n};`).join('\n') + '\n'); }
  const files = await listFiles([{ root, find: async () => names }]);
  const all = names.map(file => ({ file }));
  // fourteen asked for at once: ten files, a share of the lines each, the rest named as not read
  let used = newUsed(), out = await readPicks(all, files, used);
  assert.equal(out.reads.length, 10);
  assert.equal(out.skipped.length, 4);
  for (const r of out.reads) assert.ok(r.endLine - r.startLine + 1 <= 120, 'a fair share each');
  assert.ok(used.lines <= P.lines);
  // three big files take at most 400 lines each, and a later request finds nothing left
  used = newUsed(); out = await readPicks(all.slice(0, 3), files, used);
  assert.deepEqual(out.reads.map(r => r.endLine - r.startLine + 1), [400, 400, 400]);
  out = await readPicks(all.slice(3, 5), files, used);
  assert.equal(out.reads.length, 0);
  assert.equal(out.skipped.length, 2);
  assert.ok(used.lines <= P.lines && used.files.size <= P.files);
  // long lines are held by the byte cap
  const wide = tmp(), wideNames = ['a.js', 'b.js', 'c.js'];
  for (const n of wideNames) put(wide, n, Array.from({ length: 300 }, (_, i) => `const w${i} = "${'x'.repeat(600)}";`).join('\n') + '\n');
  used = newUsed(); out = await readPicks(wideNames.map(file => ({ file })), await listFiles([{ root: wide, find: async () => wideNames }]), used);
  assert.equal(out.reads.length, 3);
  assert.ok(used.bytes <= P.bytes, `${used.bytes} bytes`);
  assert.ok(out.reads.every(r => Buffer.byteLength(r.text) <= P.bytes / 3));
});

test('the same lines are not read twice, and a file that grew past the limit or became a link is refused at read time', async () => {
  const root = tmp(), outside = tmp();
  put(root, 'a.js', 'function a() {}\nfunction b() {}\n'); put(root, 'b.js', 'function c() {}\n'); put(outside, 'x.js', 'function leak() {}\n');
  const files = await listFiles([{ root, find: async () => ['a.js', 'b.js'] }]);
  const used = newUsed();
  assert.equal((await readPicks([{ file: 'a.js' }], files, used)).reads.length, 1);
  assert.equal((await readPicks([{ file: 'a.js', lines: [1, 1] }], files, used)).reads.length, 0);
  fs.rmSync(path.join(root, 'b.js')); fs.symlinkSync(path.join(outside, 'x.js'), path.join(root, 'b.js'));
  const swapped = await readPicks([{ file: 'b.js' }], files, used);
  assert.equal(swapped.reads.length, 0);
  assert.equal(swapped.skipped.length, 1);
  put(root, 'a.js', 'y'.repeat(P.fileBytes + 1));
  assert.equal((await readPicks([{ file: 'a.js', lines: [1, 1] }], files, newUsed())).reads.length, 0);
});

// The first-scope packets must not move when this mode is added.
const change = { root: '/private/project', path: 'sum.js', cid: 'change', kind: 'modified', hunk: { oldStart: 2, oldEnd: 3, newStart: 2, newEnd: 3, oldText: 'return x-y;', newText: 'return x+y;' } };
function editorModel(replies) {
  const sent = [], queue = [...replies];
  const model = { sendRequest: async messages => { sent.push(messages[0]); const r = queue.length > 1 ? queue.shift() : queue[0]; return { text: [typeof r === 'string' ? r : JSON.stringify(r)] }; } };
  const vscode = { workspace: { isTrusted: true }, lm: { selectChatModels: async () => [model] }, LanguageModelChatMessage: { User: v => v }, CancellationTokenSource: class { cancel() {} dispose() {} } };
  const context = { languageModelAccessInformation: { canSendRequest: () => true } };
  return { sent, vscode, context };
}
test('packets for the existing scopes are byte-for-byte what they were', async () => {
  const ledger = createLedger();
  const e1 = ledger.issue({ id: 'e1', kind: 'source', root: '/private/project', rel: 'sum.js', side: 'new', startLine: 2, endLine: 3, text: 'return x+y;\n}' });
  const selection = buildWalkthroughRequest({ mode: 'selection', question: 'how does sum work?', targets: [{ targetId: 't', kind: 'selection', label: 'sum', evidenceIds: [e1.id] }], ledger }).request;
  const fromChange = changeRequest(change).request;
  for (const r of [selection, fromChange]) { r.requestId = 'r'; r.scopeId = 's'; }
  const packet = async (request, deep) => {
    const { sent, vscode, context } = editorModel(['{}']);
    await explain(vscode, context, {}, request, new AbortController().signal, true, { dirs: [], deep });
    return sha(sent[0]);
  };
  assert.deepEqual([await packet(fromChange, false), await packet(fromChange, true), await packet(selection, true), await packet(selection, false)],
    ['bc7854621b8e6576', 'cb89e18a501b3942', '9c6f170a04e806a6', '2baf05085c0e3485']);
});

// ---- the rounds ----
const { askProject, filesRead, pinFirst } = require('../src/walkthrough/project');
const { changeTarget } = require('../src/explain/automatic');
const { sourceStops, matchesSource } = require('../src/walkthrough/stops');

const ANSWER = (stops, extra = {}) => ({
  sections: [{ title: 'Loading', text: 'main calls load.' }, { title: 'Result', text: 'It returns 42.' }], steps: ['main', 'load'], stops, ...extra,
});
// A draft the way prepareExplore makes it: the question, plus whatever the user already pointed at.
function draftFor(question, root, selection) {
  const ledger = createLedger(), targets = [];
  if (selection) {
    const e = ledger.issue({ id: 'e1', kind: 'source', root, rel: selection.rel, side: 'new', startLine: selection.start, endLine: selection.end, text: selection.text });
    targets.push({ targetId: 't1', kind: 'selection', label: selection.rel, evidenceIds: [e.id] });
  }
  const { request } = buildWalkthroughRequest({ mode: selection ? 'selection' : 'feature', question, targets, ledger });
  return { request, ledger };
}
async function rounds({ replies, question = 'how does load work?', cfg = {}, trusted = true, selection, current, abortAfter, staleAfter, files = fixture() }) {
  const { root, git } = files, draft = draftFor(question, root, selection), ctl = new AbortController(), steps = [], calls = [];
  const m = editorModel(replies);
  m.vscode.workspace.isTrusted = trusted;
  const real = m.vscode.lm.selectChatModels;
  m.vscode.lm.selectChatModels = async () => (await real()).map(model => ({ ...model, sendRequest: async (...a) => { const r = await model.sendRequest(...a); if (m.sent.length === abortAfter) ctl.abort(); return r; } }));
  const ask = async ({ request, round, pin }) => { calls.push({ pin }); return explain(m.vscode, m.context, cfg, request, ctl.signal, true, { dirs: [], deep: true, round }); };
  const result = await askProject({ draft, sources: [{ root, git }], ask, current: current || (() => !ctl.signal.aborted && (staleAfter === undefined || m.sent.length < staleAfter)), progress: s => steps.push(s) });
  return { result, draft, sent: m.sent.map(s => JSON.parse(s)), calls, steps, root, ctl };
}
const LOAD_STOP = anchor => ({ anchor, startLine: 1, endLine: 3, title: 'load returns 42', explanation: 'load gives back the value.' });

test('the first packet has the question and the file names but no file contents; the next has only what was asked for', async () => {
  const { result, sent, steps, draft } = await rounds({ replies: [{ read: [{ file: 'src/load.js' }, { file: '.env' }, { file: '../x' }, { file: 'ignored.js' }] }, ANSWER([LOAD_STOP('p1')])] });
  assert.equal(result.status, 'ready');
  assert.equal(sent.length, 2);
  assert.match(sent[0].map, /src\/load\.js \(5 lines\): load, Loader/);
  assert.match(sent[0].map, /src\/app\.js/);
  assert.deepEqual(sent[0].evidence, []);
  assert.doesNotMatch(JSON.stringify(sent[0]), /return 42|require\(|KEY=abc|hidden/);
  assert.match(sent[0].instructions, /"read"/);
  assert.deepEqual(sent[1].evidence.map(e => [e.id, e.rel, e.startLine, e.endLine, e.side]), [['p1', 'src/load.js', 1, 5, 'new']]);
  assert.match(sent[1].evidence[0].text, /return 42/);
  assert.doesNotMatch(JSON.stringify(sent[1]), /KEY=abc|hidden|leak|require\(/);
  assert.match(sent[1].map, /src\/app\.js/); // the map travels with every round
  assert.match(sent[1].instructions, /stops/);
  assert.deepEqual(steps, ['Looking at the file list', 'Reading 1 file', 'Writing the walkthrough']);
  assert.deepEqual(result.reads.map(r => r.label), ['src/load.js:1–5']);
  assert.deepEqual(draft.request.evidence.map(e => e.id), ['p1']);
  assert.equal(draft.ledger.get('p1').text, fs.readFileSync(path.join(draft.ledger.get('p1').root, 'src/load.js'), 'utf8').trimEnd());
});

test('at most three provider calls: a second request for files is answered, a third is not allowed', async () => {
  const ask2 = { read: [{ file: 'src/app.js' }] };
  const { result, sent, calls } = await rounds({ replies: [{ read: [{ file: 'src/load.js' }] }, ask2, ANSWER([LOAD_STOP('p1')])] });
  assert.equal(result.status, 'ready');
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].evidence.map(e => e.rel), ['src/load.js', 'src/app.js']);
  assert.match(sent[1].instructions, /"read"/); // the second round may ask again
  assert.doesNotMatch(sent[2].instructions, /"read"/); // the third must answer
  const stuck = await rounds({ replies: [{ read: [{ file: 'src/load.js' }] }, ask2, ask2, ask2] });
  assert.equal(stuck.sent.length, 3);
  assert.notEqual(stuck.result.status, 'ready');
  assert.equal(calls.length, 3);
});

test('the rounds after the first stay with the provider that answered the first', async () => {
  const { calls } = await rounds({ replies: [{ read: [{ file: 'src/load.js' }] }, ANSWER([LOAD_STOP('p1')])] });
  assert.deepEqual(calls.map(c => c.pin), [undefined, 'editor']);
});

test('when the model names nothing usable the question is matched against the same listed files', async () => {
  const bad = { read: [{ file: '.env' }, { file: '../etc/passwd' }, { file: path.join(os.tmpdir(), 'x') }] };
  const { result, sent } = await rounds({ replies: [bad, ANSWER([LOAD_STOP('p1')])], question: 'how does Loader load work?' });
  assert.equal(result.status, 'ready');
  assert.equal(sent.length, 2); // no extra call for the fallback
  assert.ok(sent[1].evidence.length >= 1 && sent[1].evidence.every(e => ['src/load.js', 'src/app.js', 'README.md'].includes(e.rel)));
  assert.ok(sent[1].evidence.some(e => e.rel === 'src/load.js'));
  const nothing = await rounds({ replies: [{ read: [] }], question: 'zzzz qqqq' });
  assert.equal(nothing.sent.length, 1);
  assert.equal(nothing.result.status, 'local');
  assert.match(nothing.result.message, /could not find/i);
});

test('known secrets are removed from what is sent, while the ledger keeps the real lines for matching the editor', async () => {
  const files = fixture();
  put(files.root, 'src/conf.js', 'const a = 1;\nconst token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\nconst b = 2;\n');
  const { sent, draft } = await rounds({ files, replies: [{ read: [{ file: 'src/conf.js' }] }, ANSWER([])] });
  assert.doesNotMatch(JSON.stringify(sent), /ghp_abcdefghijklmnopqrstuvwxyz0123456789/);
  assert.match(sent[1].evidence[0].text, /REDACTED/);
  assert.equal(sent[1].evidence[0].text.split('\n').length, 3);
  assert.match(draft.ledger.get('p1').text, /ghp_abcdefghijklmnopqrstuvwxyz0123456789/);
});

test('code the user selected stays the first evidence and files are added around it', async () => {
  const files = fixture();
  const text = 'function load() {\n  return 42;\n}';
  const { result, sent, draft } = await rounds({ files, selection: { rel: 'src/load.js', start: 1, end: 3, text }, replies: [{ read: [{ file: 'src/app.js' }] }, ANSWER([LOAD_STOP('e1')])] });
  assert.equal(sent[0].evidence.map(e => e.id).join(), 'e1');
  assert.equal(sent[1].evidence.map(e => e.id).join(), 'e1,p1');
  assert.equal(result.status, 'ready');
  const stops = sourceStops(draft, result, new Set([fs.realpathSync(files.root)]));
  assert.equal(stops.length, 1);
  assert.equal(stops[0].ev.id, 'e1');
});

test('stops land on the right lines of committed code that has no pending change, in more than one file', async () => {
  const files = fixture();
  const { result, draft, root } = await rounds({ files, replies: [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER([
    { anchor: 'p1', startLine: 3, endLine: 5, title: 'main calls load', explanation: 'main returns what load gives.' },
    { anchor: 'p2', startLine: 1, endLine: 3, title: 'load returns 42', explanation: 'load gives back the value.' },
  ])] });
  const stops = sourceStops(draft, result, new Set([fs.realpathSync(root)]));
  assert.deepEqual(stops.map(s => [s.location, s.file === path.join(fs.realpathSync(root), s.ev.rel)]), [['src/app.js:3–5', true], ['src/load.js:1–3', true]]);
  const doc = rel => { const lines = fs.readFileSync(path.join(root, rel), 'utf8').split('\n'); return { lineCount: lines.length, lineAt: i => ({ text: lines[i] }) }; };
  for (const s of stops) assert.ok(matchesSource(doc(s.ev.rel), s.ev), s.location);
  fs.writeFileSync(path.join(root, 'src/load.js'), '// moved\n' + fs.readFileSync(path.join(root, 'src/load.js'), 'utf8'));
  assert.equal(matchesSource(doc('src/load.js'), stops[1].ev), false, 'a moved file is noticed');
});

test('a consent that is off or a workspace that is not trusted sends nothing, in any round', async () => {
  const reply = [{ read: [{ file: 'src/load.js' }] }, ANSWER([])];
  const untrusted = await rounds({ replies: reply, trusted: false });
  assert.equal(untrusted.sent.length, 0);
  assert.equal(untrusted.result.status, 'local');
  const off = await rounds({ replies: reply, cfg: { chain: [], hasSaved: true } });
  assert.equal(off.sent.length, 0);
  assert.equal(off.result.status, 'local');
});

test('a newer question or a cancel stops the older one before every round', async () => {
  const reply = [{ read: [{ file: 'src/load.js' }] }, { read: [{ file: 'src/app.js' }] }, ANSWER([])];
  for (const after of [1, 2]) {
    const { result, sent } = await rounds({ replies: reply, abortAfter: after });
    assert.equal(sent.length, after, `stopped after call ${after}`);
    assert.equal(result, null);
  }
  for (const staleAfter of [1, 2]) { // the window moved on without the provider noticing
    const late = await rounds({ replies: reply, staleAfter });
    assert.equal(late.sent.length, staleAfter);
    assert.equal(late.result, null);
  }
  const early = await rounds({ replies: reply, current: () => false }); // stale as soon as the listing is done
  assert.equal(early.sent.length, 0);
  assert.equal(early.result, null);
});

test('filesRead lists what was sent, in order, without the model-side label for unchanged code', () => {
  const ledger = createLedger();
  ledger.issue({ id: 'e1', kind: 'source', root: '/r', rel: 'a.js', side: 'old', startLine: 1, endLine: 2, text: 'x' });
  ledger.issue({ id: 'p1', kind: 'source', root: '/r', rel: 'b.js', side: 'new', startLine: 4, endLine: 9, text: 'y' });
  assert.deepEqual(filesRead(ledger), [{ root: '/r', rel: 'b.js', startLine: 4, endLine: 9, label: 'b.js:4–9' }]);
});

// ---- the host: the real review object with a fake editor and a fake model ----
const Module = require('module');
const h = { posts: [], packets: [], replies: [], delay: 0, shown: [], opened: [], goto: [], statuses: [] };
const disp = { dispose() {} }, on = () => disp;
class Ev { constructor() { this.event = on; } fire() {} dispose() {} }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? `?${this.query}` : ''}`; } });
const vs = {
  Uri: Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) }),
  Range, Selection: Range, MarkdownString: class { constructor(v = '') { this.value = v; } appendMarkdown() { return this; } appendCodeblock() { return this; } appendText() { return this; } },
  EventEmitter: Ev, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {}, FileDecoration: class {},
  RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } }, CodeLens: class {}, TreeItem: class {}, FileType: { Directory: 2 },
  ConfigurationTarget: { Global: 1 }, QuickPickItemKind: { Separator: -1 }, CommentMode: { Preview: 1 }, CommentThreadCollapsibleState: { Expanded: 1 },
  comments: { createCommentController: () => ({ createCommentThread: () => ({ dispose() {} }), dispose() {} }) },
  env: { clipboard: { writeText: async () => {} } },
  lm: { selectChatModels: async () => [{ name: 'Fake', sendRequest: async messages => {
    h.packets.push(JSON.parse(messages[0]));
    const reply = h.replies.length > 1 ? h.replies.shift() : h.replies[0];
    await new Promise(r => setTimeout(r, h.delay));
    return { text: [JSON.stringify(reply)] };
  } }] },
  LanguageModelChatMessage: { User: v => v }, CancellationTokenSource: class { cancel() {} dispose() {} },
  languages: { registerCodeLensProvider: on },
  commands: { registerCommand: () => disp, executeCommand: async () => {}, getCommands: async () => [] },
  window: {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createTextEditorDecorationType: o => ({ o, dispose() {} }),
    registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
    setStatusBarMessage: m => { h.statuses.push(m); }, visibleTextEditors: [], activeTextEditor: undefined,
    tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
    onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
    showInformationMessage: async () => {}, showErrorMessage: m => { throw new Error(m); }, showWarningMessage: async () => undefined,
    showInputBox: async () => '', showQuickPick: async items => items[0], showTextDocument: async (d, o) => { h.shown.push({ d, o }); },
  },
  workspace: {
    isTrusted: true, workspaceFolders: [], textDocuments: [],
    getConfiguration: () => ({ get: () => false, update: async () => {} }),
    createFileSystemWatcher: () => ({ onDidChange: () => disp, onDidCreate: on, onDidDelete: on, dispose() {} }),
    registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
    onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on, onDidChangeConfiguration: on,
    findFiles: async () => [],
    // The editor document as the page's matching sees it: the file as it is on disk, line by line.
    openTextDocument: async u => {
      h.opened.push(u.fsPath);
      const lines = fs.readFileSync(u.fsPath, 'utf8').split('\n');
      return { uri: u, version: 1, getText: () => lines.join('\n'), lineCount: lines.length, lineAt: i => ({ text: lines[i] }) };
    },
  },
};
const loadModule = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? vs : loadModule(n, ...a));
const { activate } = require('../src/extension');
test.after(() => { Module._load = loadModule; });

const until = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('timed out'); };
let Review;
async function host({ git = true } = {}) {
  if (!Review) Review = (await activate({ subscriptions: [], storageUri: uri(tmp()) })).constructor;
  Object.assign(h, { posts: [], packets: [], replies: [], delay: 0, shown: [], opened: [], goto: [], statuses: [] });
  vs.workspace.isTrusted = true;
  const dir = tmp(), root = path.join(dir, 'p');
  fs.mkdirSync(root);
  put(root, 'src/app.js', 'const { load } = require("./load");\n\nfunction main() {\n  return load();\n}\n\nmodule.exports = { main };\n');
  put(root, 'src/load.js', 'function load() {\n  return 42;\n}\nmodule.exports = { load };\n');
  put(root, '.env', 'KEY=abc\n');
  put(root, '.gitignore', 'ignored.js\n');
  put(root, 'ignored.js', 'function hidden() {}\n');
  if (git) {
    const run = (...a) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', '-C', root, ...a], { stdio: 'pipe' });
    run('init', '-q'); run('add', '.'); run('commit', '-q', '-m', 'init');
  }
  const mem = new Map([['agentReview.aiProviders', { order: ['editor'], fallback: true, providers: { editor: { enabled: true } } }]]);
  const memento = m => ({ get: k => m.get(k), update: async (k, v) => { m.set(k, v); } });
  const context = { subscriptions: [], storageUri: uri(path.join(dir, 'store')), globalState: memento(mem), workspaceState: memento(new Map()),
    secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} }, languageModelAccessInformation: { canSendRequest: () => true } };
  const r = new Review(context);
  r.sidebar.ready = true;
  r.sidebar.view = { visible: true, webview: { postMessage: m => { h.posts.push(JSON.parse(JSON.stringify(m))); return true; } } };
  await r.addRoot(root, {});
  r.runtime = { endTour() {}, actions: { tour: { start() {} }, goToStep: async i => { h.goto.push(i); } } };
  const canon = fs.realpathSync(root);
  return { r, root: canon, view: () => r.wt.view, status: () => r.wt.status };
}
const ask = (p, question, extra = {}) => p.r.handleWalkthrough({ action: 'explore', question, scope: 'project', ...extra });
const STOPS = [
  { anchor: 'p1', startLine: 3, endLine: 5, title: 'main calls load', explanation: 'main returns what load gives.' },
  { anchor: 'p2', startLine: 1, endLine: 3, title: 'load returns 42', explanation: 'load gives back the value.' },
];

test('whole-project question: map first, then the picked committed code, stops in both files, Next and Previous cross files', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }, { file: '.env' }] }, ANSWER(STOPS)];
  await ask(p, 'How does main get its value?');
  await until(() => p.status() === 'ready');
  assert.equal(h.packets.length, 2);
  assert.match(h.packets[0].map, /src\/app\.js \(7 lines\): main/);
  assert.doesNotMatch(JSON.stringify(h.packets), /KEY=abc|hidden/);
  assert.deepEqual(h.packets[1].evidence.map(e => e.rel), ['src/app.js', 'src/load.js']);
  const seen = h.posts.filter(m => m.status === 'waiting').map(m => m.view?.explanation).filter((t, i, a) => t && t !== a[i - 1]);
  assert.deepEqual(seen, ['Looking at the file list', 'Reading 2 files', 'Writing the walkthrough']);
  assert.equal(p.view().location, 'src/app.js:3–5');
  assert.deepEqual(p.view().filesRead, ['src/app.js:1–7', 'src/load.js:1–4']);
  assert.deepEqual([p.view().stopIndex, p.view().stopTotal], [0, 2]);
  await p.r.handleWalkthrough({ action: 'answerStep', delta: 1 });
  assert.equal(p.view().location, 'src/load.js:1–3');
  assert.deepEqual(h.goto, [0, 1]);
  await p.r.handleWalkthrough({ action: 'answerStep', delta: -1 });
  assert.equal(p.view().location, 'src/app.js:3–5');
  assert.deepEqual(h.goto, [0, 1, 0]);
});

test('a file in the answer list opens at its range from an index, and anything else is refused', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/load.js', lines: [2, 3] }] }, ANSWER([{ anchor: 'p1', startLine: 1, endLine: 2, title: 't', explanation: 'e' }])];
  await ask(p, 'What does load return?');
  await until(() => p.status() === 'ready');
  assert.deepEqual(p.view().filesRead, ['src/load.js:2–3']);
  for (const bad of [-1, 1, 0.5, '0', null, {}, [0], 'constructor']) await p.r.handleWalkthrough({ action: 'openRead', index: bad });
  assert.equal(h.shown.length, 0);
  await p.r.handleWalkthrough({ action: 'openRead', index: 0 });
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].d.uri.fsPath, path.join(p.root, 'src/load.js'));
  assert.deepEqual([h.shown[0].o.selection.start.line, h.shown[0].o.selection.end.line], [1, 2]);
});

test('the page may only ask for the project scope by name; any other value keeps the old behaviour', async () => {
  const p = await host();
  for (const scope of ['files', 'Project', true, {}, ['project'], undefined]) {
    h.packets = []; h.replies = [ANSWER([])];
    await p.r.handleWalkthrough({ action: 'explore', question: 'how does load work?', scope });
    assert.deepEqual(h.packets.map(k => k.map), [undefined], `scope ${JSON.stringify(scope)} sent no file list`);
    assert.equal(p.r.draftRequest.scope, undefined);
  }
  h.replies = [{ read: [{ file: 'src/load.js' }] }, ANSWER([])];
  await p.r.handleWalkthrough({ action: 'explore', question: 'how does load work?', scope: 'project' });
  await until(() => p.status() === 'ready');
  assert.equal(p.r.draftRequest.scope, 'project');
});

test('outside a repository the editor finder lists the files', async () => {
  const p = await host({ git: false });
  const seen = [];
  vs.workspace.findFiles = async (pattern, exclude, max) => { seen.push([pattern.pattern, exclude, max]); return ['src/app.js', 'src/load.js', '.env'].map(r => uri(path.join(p.root, r))); };
  h.replies = [{ read: [{ file: 'src/load.js' }] }, ANSWER([])];
  await ask(p, 'How does load work?');
  await until(() => p.status() === 'ready');
  vs.workspace.findFiles = async () => [];
  assert.equal(seen.length, 1);
  assert.match(seen[0][1], /node_modules/);
  assert.match(h.packets[0].map, /src\/load\.js/);
  assert.doesNotMatch(h.packets[0].map, /\.env/);
});

test('an untrusted workspace sends nothing and says why', async () => {
  const p = await host();
  vs.workspace.isTrusted = false;
  h.replies = [{ read: [{ file: 'src/load.js' }] }, ANSWER([])];
  await ask(p, 'How does load work?');
  await until(() => p.view()?.explanation === 'AI needs a trusted workspace.');
  assert.equal(h.packets.length, 0);
  assert.equal(p.view().scopePreview, undefined);
});

test('cancel and a newer question both stop the older question before its next round', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/load.js' }] }, ANSWER([{ anchor: 'p1', startLine: 1, endLine: 2, title: 't', explanation: 'e' }])];
  h.delay = 80;
  const first = ask(p, 'first question about load');
  await until(() => h.packets.length === 1);
  await p.r.handleWalkthrough({ action: 'cancel' });
  await first;
  await new Promise(r => setTimeout(r, 250));
  assert.equal(h.packets.length, 1, 'no second round after cancel');
  assert.notEqual(p.status(), 'ready');
  assert.equal(p.view().scopePreview, undefined, 'cancel does not bring back the send-once buttons');
  h.packets = [];
  const pick = { read: [{ file: 'src/load.js' }] };
  h.replies = [pick, pick, ANSWER([{ anchor: 'p1', startLine: 1, endLine: 2, title: 't', explanation: 'e' }])];
  const older = ask(p, 'older question about load');
  await until(() => h.packets.length === 1);
  const newer = ask(p, 'newer question about main');
  await until(() => h.packets.length === 2);
  await Promise.all([older, newer]);
  await until(() => p.status() === 'ready' && p.view().question === 'newer question about main');
  await new Promise(r => setTimeout(r, 250));
  assert.deepEqual(h.packets.map(x => /older/.test(x.question) ? 'older' : 'newer'), ['older', 'newer', 'newer']);
});

const leave = p => p.r.handleWalkthrough({ action: 'setMode', mode: 'inbox' });
const comeBack = p => p.r.handleWalkthrough({ action: 'setMode', mode: 'explore' });

test('leaving the pane while a walkthrough is written keeps it going, and coming back shows it', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  h.delay = 60;
  const asked = ask(p, 'How does main get its value?');
  await until(() => h.packets.length === 1);
  await leave(p);
  const n = h.posts.length;
  await asked;
  assert.equal(h.packets.length, 2, 'the second round was still sent');
  assert.deepEqual(h.goto, [], 'the editor is not moved while the reader is elsewhere');
  assert.ok(h.posts.slice(n).filter(m => m.kind === 'walkthrough').every(m => m.mode === 'inbox'), 'nor is the pane');
  assert.ok(h.statuses.some(s => /Walkthrough ready/.test(s)));
  await comeBack(p);
  assert.equal(p.status(), 'ready');
  assert.equal(p.view().question, 'How does main get its value?');
  assert.equal(p.view().location, 'src/app.js:3–5');
  assert.deepEqual(h.goto, [0]);
});

test('hiding the whole sidebar while a walkthrough is written loses neither the question nor the answer', async () => {
  const p = await host(), sent = [], on = {};
  const view = { visible: true, webview: { postMessage: m => { sent.push(m); return true; }, onDidReceiveMessage: f => { on.msg = f; } }, onDidDispose() {}, onDidChangeVisibility: f => { on.vis = f; } };
  p.r.sidebar.resolveWebviewView(view);
  await on.msg({ type: 'ready' });
  await on.msg({ type: 'walkthrough', action: 'setMode', mode: 'explore' });
  await on.msg({ type: 'walkthrough', action: 'savePresentation', draftSeq: 1, questionDraft: 'How does main get its value?' });
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  h.delay = 60;
  const asked = on.msg({ type: 'walkthrough', action: 'explore', question: 'How does main get its value?', scope: 'project' });
  await until(() => h.packets.length === 1);
  view.visible = false; on.vis();
  await asked;
  const n = sent.length;
  view.visible = true; on.vis();
  await on.msg({ type: 'ready' });
  const back = sent.slice(n).find(m => m.kind === 'walkthrough');
  assert.equal(back.mode, 'explore');
  assert.equal(back.status, 'ready');
  assert.equal(back.view.location, 'src/app.js:3–5');
  assert.equal(back.presentation.questionDraft, 'How does main get its value?');
});

test('leaving a walkthrough part way clears the editor and coming back opens the same stop', async () => {
  const p = await host();
  let cleared = 0, started = 0;
  p.r.runtime.endTour = () => { cleared++; };
  p.r.runtime.actions.tour.start = () => { started++; };
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  await ask(p, 'How does main get its value?');
  await p.r.handleWalkthrough({ action: 'answerStep', delta: 1 });
  for (const go of [leave, q => q.r.handleWalkthrough({ action: 'resumeReview' })]) {
    const before = [cleared, started];
    await go(p);
    assert.equal(p.r.inExplore(), false);
    assert.equal(cleared, before[0] + 1);
    assert.equal(p.r.tourThread, null);
    await comeBack(p);
    assert.equal(started, before[1] + 1);
    assert.equal(p.view().location, 'src/load.js:1–3');
  }
});

test('leaving while a stop is being opened does not put it back in the editor', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  await ask(p, 'How does main get its value?');
  p.r.runtime.actions.goToStep = () => leave(p);
  await p.r.handleWalkthrough({ action: 'answerStep', delta: 1 });
  assert.equal(p.r.tourThread, null);
  assert.equal(p.r.wt.mode, 'inbox');
});

test('leaving while the files are searched does not pull the reader back', async () => {
  const p = await host({ git: false }); // so the search waits for the editor's finder
  let found;
  vs.workspace.findFiles = () => new Promise(r => { found = r; });
  const asked = p.r.handleWalkthrough({ action: 'explore', question: 'how does load work?' });
  await until(() => found);
  await leave(p);
  found([uri(path.join(p.root, 'src/load.js'))]);
  h.replies = [ANSWER([])];
  await asked;
  vs.workspace.findFiles = async () => [];
  assert.equal(p.r.wt.mode, 'inbox');
  assert.equal(h.packets.length, 1);
});

test('Finish ends the walkthrough and stops what is still being written', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/load.js' }] }, ANSWER(STOPS)];
  h.delay = 60;
  const asked = ask(p, 'first question about load');
  await until(() => h.packets.length === 1);
  await p.r.handleWalkthrough({ action: 'resumeReview', end: true });
  await asked;
  assert.equal(h.packets.length, 1);
  assert.equal(p.view(), null);
  assert.equal(p.r.draftRequest, null);
  h.packets = []; h.delay = 0;
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  await ask(p, 'How does main get its value?');
  await p.r.tourNav('end');
  await comeBack(p);
  assert.equal(p.view(), null);
});

test('saving an AI connection in the AI pane does not lose the walkthrough being written', async () => {
  const p = await host();
  h.replies = [{ read: [{ file: 'src/app.js' }, { file: 'src/load.js' }] }, ANSWER(STOPS)];
  h.delay = 60;
  const asked = ask(p, 'How does main get its value?');
  await until(() => h.packets.length === 1);
  await leave(p);
  await p.r.handleAi({ type: 'ai', action: 'saveOpenAi', endpoint: 'https://api.example.com/v1', model: 'm' });
  await asked;
  await comeBack(p);
  assert.equal(p.status(), 'ready');
  assert.equal(p.view().location, 'src/app.js:3–5');
});

test('a question from the user selection keeps the selection as the first evidence in this scope too', async () => {
  const p = await host();
  const text = 'function load() {\n  return 42;\n}';
  p.r.wt.target = { kind: 'selection', targetId: 't1', root: p.root, rel: 'src/load.js', side: 'new', startLine: 1, endLine: 3, selectedText: text, start: { line: 0, character: 0 }, end: { line: 2, character: 1 }, label: 'load' };
  h.replies = [{ read: [{ file: 'src/app.js' }] }, ANSWER([{ anchor: 'e1', startLine: 2, endLine: 2, title: 'returns', explanation: 'the value' }])];
  await ask(p, 'Where is this used?');
  await until(() => p.status() === 'ready');
  assert.deepEqual(h.packets[0].evidence.map(e => e.id), ['e1']);
  assert.deepEqual(h.packets[1].evidence.map(e => e.id), ['e1', 'p1']);
  assert.equal(p.view().location, 'src/load.js:2');
  assert.deepEqual(p.view().filesRead, ['src/load.js:1–3', 'src/app.js:1–7']);
});

test('a later round tries the provider that answered first, then the rest of the chain as configured', () => {
  const cfg = { chain: ['openai', 'editor', 'claude'], fallback: true };
  assert.deepEqual(pinFirst(cfg, 'editor').chain, ['editor', 'openai', 'claude']);
  assert.deepEqual(pinFirst(cfg, 'openai').chain, ['openai', 'editor', 'claude']);
  assert.equal(pinFirst(cfg, 'codex'), cfg); // not in the chain: unchanged
  assert.equal(pinFirst(cfg, undefined), cfg);
  assert.deepEqual(cfg.chain, ['openai', 'editor', 'claude']); // the saved setting is not touched
  const legacy = { endpoint: 'https://x.test', model: 'm', authorized: true };
  assert.equal(pinFirst(legacy, 'openai'), legacy);
});

test('a question from a change keeps the old and new side as the first evidence; only the new side is listed as read', async () => {
  const files = fixture(), ledger = createLedger();
  const c = { root: files.root, path: 'src/load.js', cid: 'c1', kind: 'modified', hunk: { oldStart: 1, oldEnd: 2, newStart: 1, newEnd: 2, oldText: 'return 41;', newText: 'return 42;' } };
  const target = changeTarget(c, ledger);
  const { request } = buildWalkthroughRequest({ mode: 'change', question: 'Why 42?', targets: [target], ledger });
  const draft = { cid: 'c1', request, ledger };
  const m = editorModel([{ read: [{ file: 'src/app.js' }] }, ANSWER([])]);
  const ctl = new AbortController();
  const result = await askProject({ draft, sources: [{ root: files.root, git: files.git }], current: () => true, progress() {},
    ask: ({ request: r, round }) => explain(m.vscode, m.context, {}, r, ctl.signal, true, { dirs: [], deep: true, round }) });
  const sent = m.sent.map(x => JSON.parse(x));
  assert.deepEqual(sent[0].evidence.map(e => [e.id, e.side]), [['e1', 'old'], ['e2', 'new']]);
  assert.deepEqual(sent[1].evidence.map(e => e.id), ['e1', 'e2', 'p1']);
  assert.deepEqual(result.reads.map(r => r.label), ['src/load.js:2–2', 'src/app.js:1–7']);
});

test('the biggest request still fits the CLI that takes its prompt as an argument', () => {
  const { MAP_BYTES, LIMITS } = require('../src/walkthrough/project');
  assert.ok((MAP_BYTES + LIMITS.bytes) * 1.1 < 120 * 1024);
});
test('an HTTP provider gets the round instructions as its system message', async () => {
  const { generateWalkthrough } = require('../src/walkthrough/agent');
  let sent;
  await generateWalkthrough({ endpoint: 'https://x.test/v1', model: 'm', request: {}, brief: 'pick files', maxCalls: 1, validate: () => ({ ok: true }),
    fetchFn: async (u, o) => { sent = JSON.parse(o.body); return { status: 200, ok: true, text: async () => '{"choices":[{"message":{"content":"{}"}}]}' }; } });
  assert.equal(sent.messages[0].content, 'pick files');
});

test('a custom writer gets its instructions and onText on the writing round only, and its data travels with it', async () => {
  const { root, git } = fixture(), seen = [], onText = () => {};
  const writer = { instructions: again => `WRITE ${again}`, reply: () => raw => raw, data: { results: 'PROFILE' }, onText, mapBytes: MAP_BYTES, timeoutMs: 1234, progress: 'Telling it' };
  const replies = [{ status: 'ready', read: [{ file: 'src/load.js' }], providerId: 'editor' }, { status: 'ready', payload: 'done' }];
  const result = await askProject({ draft: draftFor('how does load work?', root), sources: [{ root, git }], writer, current: () => true, progress() {},
    ask: async ({ round, timeoutMs }) => { seen.push({ ...round, timeoutMs }); return replies.shift(); } });
  const [pick, write] = seen;
  assert.equal(result.payload, 'done');
  assert.equal(seen.length, 2);
  assert.doesNotMatch(pick.instructions, /WRITE/);
  assert.equal(pick.onText, undefined);
  assert.equal(write.instructions, 'WRITE true');
  assert.equal(write.onText, onText);
  assert.equal(write.data.results, 'PROFILE');
  assert.equal(write.timeoutMs, 1234);
});

test('2.7: askProject counts previous toward the byte budget and falls back to previous question words when picks fail', async () => {
  const { root, git } = fixture();
  const ledger = createLedger();
  const previous = { question: 'how does load work?', answer: 'x'.repeat(4000) };
  const built = buildWalkthroughRequest({ mode: 'feature', question: 'why is that?', targets: [], ledger, previous });
  const draft = { request: built.request, ledger };
  const m = editorModel([{ read: [{ file: 'missing.js' }] }, ANSWER([])]);
  const ctl = new AbortController();
  const result = await askProject({
    draft, sources: [{ root, git }], current: () => true, progress() {},
    ask: ({ request: r, round }) => explain(m.vscode, m.context, {}, r, ctl.signal, true, { dirs: [], deep: true, round }),
  });
  assert.equal(result.status, 'ready');
  assert.ok(result.reads.some(r => r.rel === 'src/load.js'), 'fallback localPicks used previous.question');
  const sent = m.sent.map(x => JSON.parse(x));
  assert.equal(sent[0].previous.question, 'how does load work?');
  assert.equal(sent[1].previous.question, 'how does load work?');
  assert.match(sent[0].instructions, /previous/i);
  assert.match(sent[1].instructions, /previous/i);
});

test('3.1: askProject redacts whole file before slicing lines from the middle of a private key while keeping real lines in the ledger', async () => {
  const { root, git } = fixture();
  const pem = [
    'const KEY = `',
    '-----BEGIN PRIVATE KEY-----',
    ...Array.from({ length: 12 }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${i}`),
    '-----END PRIVATE KEY-----`;',
  ].join('\n') + '\n';
  put(root, 'src/pem.js', pem);
  const ledger = createLedger();
  const draft = { ledger, request: { question: 'what is in pem?', evidence: [], mode: 'feature' } };
  const m = editorModel([{ read: [{ file: 'src/pem.js', lines: [5, 10] }] }, ANSWER([])]);
  const ctl = new AbortController();
  const res = await askProject({
    draft, sources: [{ root, git }], current: () => true, progress() {},
    ask: ({ request: r, round }) => explain(m.vscode, m.context, {}, r, ctl.signal, true, { dirs: [], deep: true, round }),
  });
  assert.equal(res.status, 'ready');
  const sentPkt = JSON.parse(m.sent[1]);
  assert.equal(JSON.stringify(sentPkt).includes('MIIEv'), false);
  assert.equal(sentPkt.evidence[0].text.split('\n').length, 6);
  // Ledger keeps the real lines so anchors can still match the editor.
  assert.match(ledger.all()[0].text, /MIIEvQIBADANBgkqhkiG9w0BAQEFAASC2/);
});

test('3.4: askProject usedBy and filesRead count only draft.request.evidence, not unsent or clipped ledger lines', async () => {
  const { root, git } = fixture();
  const lines = Array.from({ length: 1000 }, (_, i) => `const n${i + 1} = ${i + 1};`).join('\n') + '\n';
  put(root, 'src/big.js', lines);

  // Case 1: Ledger has 1000 lines, but none were sent in draft.request.evidence.
  const l1 = createLedger();
  l1.issue({ kind: 'source', root, rel: 'src/big.js', side: 'new', startLine: 1, endLine: 1000, text: lines.trimEnd() });
  const d1 = { ledger: l1, request: { question: 'what is around 550?', evidence: [], mode: 'selection' } };
  const m1 = editorModel([{ read: [{ file: 'src/big.js', lines: [500, 600] }] }, ANSWER([])]);
  const r1 = await askProject({
    draft: d1, sources: [{ root, git }], current: () => true, progress() {},
    ask: ({ request: r, round }) => explain(m1.vscode, m1.context, {}, r, new AbortController().signal, true, { dirs: [], deep: true, round }),
  });
  assert.equal(r1.status, 'ready');
  assert.deepEqual(r1.reads.map(x => x.label), ['src/big.js:500–600']);

  // Case 2: Ledger has 1000 lines, draft.request.evidence only sent clipped 1..400 -> 500..600 can still be read, and reads lists 1..400 + 500..600.
  const l2 = createLedger();
  const e1 = l2.issue({ kind: 'source', root, rel: 'src/big.js', side: 'new', startLine: 1, endLine: 1000, text: lines.trimEnd() });
  const clipped = { ...l2.toPublic()[0], endLine: 400, text: lines.split('\n').slice(0, 400).join('\n') };
  const d2 = { ledger: l2, request: { question: 'what is around 550?', evidence: [clipped], mode: 'selection' } };
  const m2 = editorModel([{ read: [{ file: 'src/big.js', lines: [500, 600] }] }, ANSWER([])]);
  const r2 = await askProject({
    draft: d2, sources: [{ root, git }], current: () => true, progress() {},
    ask: ({ request: r, round }) => explain(m2.vscode, m2.context, {}, r, new AbortController().signal, true, { dirs: [], deep: true, round }),
  });
  assert.equal(r2.status, 'ready');
  assert.deepEqual(r2.reads.map(x => x.label), ['src/big.js:1–400', 'src/big.js:500–600']);
  assert.ok(e1.id);
});
