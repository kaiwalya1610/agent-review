'use strict';
// Multi-CLI provider tests (Antigravity, Codex, Claude Code) against fake executables,
// plus approve -> explain -> prefetch -> AI pane config/fallback flow against a stand-in editor API.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

const reply = JSON.stringify({
  requiresExplanation: true,
  sections: [{ title: 'Now', text: 'It adds.' }, { title: 'Example', text: '2 + 3 gives 5.' }, { title: 'Risk', text: 'None.' }],
  steps: ['Read', 'Add'],
  diagram: { type: 'sequence', actors: ['A', 'B'], messages: [{ from: 'A', to: 'B', text: 'call' }] },
  followUps: ['Why?'],
});

// Fake CLIs: log invocation details to FAKE_LOG, then emit each CLI's native JSON/file format.
// FAKE_MODE: ok | garbage | error | fail | hang | big. FAKE_DELAY: ms before answering.
function fakeDir(names = ['agy', 'codex', 'claude']) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-fake-')));
  const body = `#!${process.execPath}
const fs = require('fs'), path = require('path'), argv = process.argv.slice(2);
const tool = path.basename(process.argv[1]);
let stdin = '';
process.stdin.on('data', d => stdin += d).on('end', () => {
  fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ tool, argv, cwd: process.cwd(), entries: fs.readdirSync('.'), claudecode: process.env.CLAUDECODE || null, stdin, pid: process.pid }) + '\\n');
  const mode = process.env.FAKE_MODE || 'ok', text = mode === 'garbage' ? 'not json' : process.env.FAKE_REPLY;
  setTimeout(() => {
    if (mode === 'hang') return setInterval(() => {}, 1000);
    if (mode === 'big') return process.stdout.write('x'.repeat(300000));
    if (mode === 'fail') { process.stderr.write('warming up\\nERROR: You have hit your usage limit.\\n'); process.exit(1); }
    if (tool === 'agy') {
      return process.stdout.write(mode === 'garbage' ? text : JSON.stringify(mode === 'error' ? { status: 'ERROR', error: 'Not signed in' } : { status: 'SUCCESS', response: text }));
    }
    if (tool === 'codex') {
      if (mode === 'error') { process.stderr.write('ERROR: Auth required\\n'); process.exit(1); }
      const oi = argv.indexOf('-o');
      if (oi >= 0 && mode !== 'garbage') fs.writeFileSync(argv[oi + 1], text);
      if (mode === 'garbage') fs.writeFileSync(argv[oi + 1], 'not json');
      return process.exit(0);
    }
    if (argv.includes('stream-json')) {
      // Events as Claude Code writes them, cut inside a three-byte character (which is also inside a line).
      const events = [{ type: 'system' }, ...[text.slice(0, 5), text.slice(5)].map(t => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })), { type: 'result', is_error: false, result: text }];
      const all = Buffer.from(events.map(e => JSON.stringify(e) + '\\n').join('')), cut = all.indexOf('\u2615') + 1;
      process.stdout.write(all.subarray(0, cut));
      return setTimeout(() => process.stdout.write(all.subarray(cut)), 30);
    }
    process.stdout.write(mode === 'garbage' ? text : JSON.stringify({ is_error: mode === 'error', result: mode === 'error' ? 'Not logged in' : text }));
  }, Number(process.env.FAKE_DELAY || 0));
});`;
  for (const n of names) fs.writeFileSync(path.join(dir, n), body, { mode: 0o755 });
  return dir;
}
const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'art-faklog-')), 'log');
process.env.FAKE_LOG = log; process.env.FAKE_REPLY = reply;
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const reset = (mode = 'ok', delay = 0) => { fs.rmSync(log, { force: true }); process.env.FAKE_MODE = mode; process.env.FAKE_DELAY = String(delay); };
const until = async (fn, ms = 6000) => { const end = Date.now() + ms; while (!fn()) { assert.ok(Date.now() < end, 'timed out waiting'); await new Promise(r => setTimeout(r, 25)); } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

const bin = fakeDir();
process.env.PATH = bin + path.delimiter + process.env.PATH; // the real agy, codex and claude must never run in tests
const { findCli, findAllClis, runCli } = require('../src/explain/cli');
const { guidedOrder } = require('../src/insights');
const packet = { instructions: 'INSTRUCTIONS', question: 'Q?', evidence: [{ rel: 'sum.js', text: 'UNIQUE_CODE' }] };
const sig = () => new AbortController().signal;

test('findCli and findAllClis discover agy, codex, and claude, support custom paths, and ignore non-executables', () => {
  const all = fakeDir(), codexOnly = fakeDir(['codex']), none = fs.mkdtempSync(path.join(os.tmpdir(), 'art-none-'));
  assert.equal(findCli([none, all]).id, 'agy');
  assert.equal(findCli('claude', [none, all]).path, path.join(all, 'claude'));
  assert.equal(findCli('codex', [none, codexOnly]).path, path.join(codexOnly, 'codex'));
  assert.equal(findCli('agy', [none, codexOnly]), null);
  const custom = path.join(all, 'codex');
  assert.equal(findCli('codex', [none], custom).path, custom);
  const found = findAllClis([none, all]);
  assert.deepEqual(Object.keys(found).sort(), ['agy', 'claude', 'codex']);
  assert.ok(found.agy && found.codex && found.claude);
  fs.writeFileSync(path.join(none, 'claude'), 'x', { mode: 0o644 });
  assert.equal(findCli('claude', [none]), null);
});

test('claude gets the prompt on stdin, in an empty temp folder, without nested-session variables', async () => {
  reset(); process.env.CLAUDECODE = '1';
  const text = await runCli(findCli('claude', [bin]), packet, sig());
  delete process.env.CLAUDECODE;
  assert.equal(text, reply);
  const [c] = calls();
  assert.match(c.stdin, /UNIQUE_CODE/); assert.doesNotMatch(c.stdin, /INSTRUCTIONS/);
  assert.doesNotMatch(c.argv.join(' '), /UNIQUE_CODE|sum\.js/);
  assert.deepEqual(c.argv.slice(0, 9), ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json', '--model']);
  assert.equal(c.argv[9], 'haiku'); assert.equal(c.argv[c.argv.indexOf('--system-prompt') + 1], 'INSTRUCTIONS');
  assert.deepEqual(c.entries, []); assert.ok(c.cwd.startsWith(fs.realpathSync(os.tmpdir()))); assert.notEqual(c.cwd, process.cwd());
  assert.equal(c.claudecode, null);
  assert.equal(fs.existsSync(c.cwd), false);
  reset(); await runCli(findCli('claude', [bin]), packet, sig(), { deep: true });
  assert.equal(calls()[0].argv[9], 'sonnet');
  reset(); await runCli(findCli('claude', [bin]), packet, sig(), { model: 'opus' });
  assert.equal(calls()[0].argv[9], 'opus');
});

test('with onText claude streams: the reply is heard as it grows and the final result is returned', async t => {
  t.after(() => { process.env.FAKE_REPLY = reply; });
  const cli = findCli('claude', [bin]), whole = 'Tea \u2615 is ready';
  process.env.FAKE_REPLY = whole;
  const heard = [];
  reset();
  assert.equal(await runCli(cli, packet, sig(), { onText: text => heard.push(text) }), whole);
  assert.deepEqual(heard, [whole.slice(0, 5), whole]);
  const [streamed] = calls();
  reset(); await runCli(cli, packet, sig());
  const [plain] = calls();
  const args = format => ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', ...format, '--model', 'haiku', '--system-prompt', 'INSTRUCTIONS'];
  assert.deepEqual(plain.argv, args(['json']));
  assert.deepEqual(streamed.argv, args(['stream-json', '--verbose', '--include-partial-messages']));
  reset('big'); await assert.rejects(runCli(cli, packet, sig(), { onText() {} }), /too large/);
});

test('agy runs in plan mode with sandbox and -p= prompt, optional model, and parses status/response', async () => {
  reset();
  const text = await runCli(findCli('agy', [bin]), packet, sig(), { model: 'gemini-test' });
  assert.equal(text, reply);
  const [c] = calls();
  assert.ok(c.argv.includes('--mode') && c.argv[c.argv.indexOf('--mode') + 1] === 'plan');
  assert.ok(c.argv.includes('--sandbox'));
  assert.ok(c.argv.includes('--disable-slash-commands'));
  assert.equal(c.argv[c.argv.indexOf('--output-format') + 1], 'json');
  assert.equal(c.argv[c.argv.indexOf('--model') + 1], 'gemini-test');
  const pArg = c.argv.find(a => a.startsWith('-p='));
  assert.ok(pArg && pArg.includes('INSTRUCTIONS') && pArg.includes('UNIQUE_CODE'));
  assert.deepEqual(c.entries, []);
  assert.equal(fs.existsSync(c.cwd), false);
  reset('error'); await assert.rejects(runCli(findCli('agy', [bin]), packet, sig()), /Not signed in/);
});

test('codex runs read-only ephemeral exec with stdin prompt and outFile outside empty workDir', async () => {
  reset();
  const text = await runCli(findCli('codex', [bin]), packet, sig(), { model: 'o4-mini' });
  assert.equal(text, reply);
  const [c] = calls();
  assert.equal(c.argv[0], 'exec');
  assert.equal(c.argv[c.argv.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(c.argv.includes('--ephemeral'));
  assert.ok(c.argv.includes('--ignore-user-config'));
  assert.ok(c.argv.includes('--skip-git-repo-check'));
  assert.ok(c.argv.includes('--no-subagents'));
  assert.equal(c.argv[c.argv.indexOf('-m') + 1], 'o4-mini');
  assert.equal(c.argv.at(-1), '-');
  assert.match(c.stdin, /INSTRUCTIONS/); assert.match(c.stdin, /UNIQUE_CODE/);
  assert.doesNotMatch(c.argv.join(' '), /UNIQUE_CODE|sum\.js/);
  assert.deepEqual(c.entries, []); // output file lives in parent temp dir, never inside cwd
  const parent = path.dirname(c.cwd);
  assert.equal(fs.existsSync(parent), false);
  reset('error'); await assert.rejects(runCli(findCli('codex', [bin]), packet, sig()), /Auth required/);
});

test('failures reject with a short reason', async () => {
  const cli = findCli('claude', [bin]);
  reset('error'); await assert.rejects(runCli(cli, packet, sig()), /Not logged in/);
  reset('garbage'); await assert.rejects(runCli(cli, packet, sig()), Error);
  reset('fail'); await assert.rejects(runCli(cli, packet, sig()), /^Error: You have hit your usage limit\.$/);
  reset('big'); await assert.rejects(runCli(cli, packet, sig()), /too large/);
});

test('abort kills the child and removes the folder; an already aborted signal spawns nothing', async () => {
  reset('hang');
  const ac = new AbortController(), run = runCli(findCli('claude', [bin]), packet, ac.signal);
  await until(() => calls().length);
  const { pid, cwd } = calls()[0];
  assert.ok(alive(pid));
  ac.abort();
  await assert.rejects(run, /cancelled/);
  await until(() => !alive(pid));
  assert.equal(fs.existsSync(cwd), false);
  reset(); ac.abort();
  await assert.rejects(runCli(findCli('claude', [bin]), packet, ac.signal), /cancelled/);
  assert.equal(calls().length, 0);
});

test('each CLI gets the decision prompt, and its false is a success after one run', async t => {
  t.after(() => { process.env.FAKE_REPLY = reply; });
  const { changeRequest, explain } = require('../src/explain/automatic');
  const { request } = changeRequest({ root: '/p', path: 'sum.js', cid: 'c', kind: 'modified', hunk: { oldStart: 0, oldEnd: 1, newStart: 0, newEnd: 1, oldText: '// a', newText: '// b' } });
  process.env.FAKE_REPLY = '{"requiresExplanation":false}';
  for (const id of ['agy', 'codex', 'claude']) {
    reset();
    const out = await explain({ workspace: { isTrusted: true } }, {}, { chain: [id, 'claude'] }, request, sig(), false, { dirs: [bin] });
    assert.deepEqual([out.status, out.requiresExplanation, out.providerId, out.sections], ['ready', false, id, []]);
    assert.equal(calls().length, 1);
    assert.match(JSON.stringify(calls()[0]), /requiresExplanation first/);
  }
});

// ---- the extension: approve once, explain, prefetch, AI pane config & fallback ----
const h = { posts: [], settings: { notify: false, showActionHints: true, autoUpgradeActiveTab: false, openInlineDiff: false, autoNext: false, autoCleanup: true, 'explain.prompt': '', 'explain.contextLines': 5, 'explain.automatic': true } };
const disp = { dispose() {} }, on = () => disp;
class E { constructor() { this.event = on; } fire() {} dispose() {} }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}`; } });
const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
const vs = {
  Uri, Range, Selection: Range, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
  FileDecoration: class {}, RelativePattern: class {}, CodeLens: class {}, TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 }, QuickPickItemKind: { Separator: -1 },
  MarkdownString: class { appendMarkdown() {} appendCodeblock() {} }, env: { clipboard: { writeText: async () => {} } }, languages: { registerCodeLensProvider: on },
  commands: { registerCommand: () => disp, executeCommand: async () => {} },
  window: {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createTextEditorDecorationType: o => ({ o, dispose() {} }),
    registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on, setStatusBarMessage() {}, visibleTextEditors: [], activeTextEditor: undefined,
    tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true }, onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
    showInformationMessage: async () => {}, showErrorMessage: m => { throw new Error(m); }, showWarningMessage: async () => {}, showInputBox: async () => '',
    showQuickPick: async items => h.pick(items), showTextDocument: async () => {},
  },
  workspace: {
    isTrusted: true, workspaceFolders: [], textDocuments: [], getConfiguration: () => ({ get: k => h.settings[k], update: async () => {} }),
    createFileSystemWatcher: () => ({ onDidChange: on, onDidCreate: on, onDidDelete: on, dispose() {} }),
    registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
    onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on, onDidChangeConfiguration: on, openTextDocument: async o => o,
  },
};
const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? vs : load(n, ...a));
const { activate } = require('../src/extension');
test.after(() => { Module._load = load; });

let Review;
async function project(files) {
  if (!Review) Review = (await activate({ subscriptions: [], storageUri: uri(fs.mkdtempSync(path.join(os.tmpdir(), 'art-c0-'))) })).constructor;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-cli-'))), root = path.join(dir, 'p');
  fs.mkdirSync(root);
  const store = new Map(), wsStore = new Map(), secretsStore = new Map();
  const r = new Review({
    subscriptions: [],
    storageUri: uri(path.join(dir, 'store')),
    globalState: { get: k => store.get(k), update: async (k, v) => { store.set(k, v); } },
    workspaceState: { get: k => wsStore.get(k), update: async (k, v) => { if (v === undefined) wsStore.delete(k); else wsStore.set(k, v); } },
    secrets: { get: async k => secretsStore.get(k), store: async (k, v) => { secretsStore.set(k, v); }, delete: async k => { secretsStore.delete(k); } },
  });
  r.sidebar.ready = true;
  r.sidebar.view = { visible: true, webview: { postMessage: m => { h.posts.push(m); return true; } } };
  await r.addRoot(root, {});
  h.posts = [];
  const t = r.folders.get(root).tracker;
  for (const [rel, [before]] of Object.entries(files)) { fs.writeFileSync(path.join(root, rel), before); await t.userSaved(rel); }
  for (const [rel, [, after]] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), after);
  await t.changed(Object.keys(files)); await r.refresh();
  return { r, store, wsStore, secretsStore, state: () => r.state() };
}
const FILES = Object.fromEntries(['a', 'b', 'c'].map(n => [n + '.js', [`function ${n}() {\n  return 1;\n}\n`, `function ${n}() {\n  return 2 + ${n.charCodeAt(0)};\n}\n`]]));
const seen = (cid, status) => h.posts.filter(m => m.kind === 'explanation' && m.cid === cid && m.status === status);

test('an installed CLI is offered, nothing runs until approval, then one change ahead is prefetched', async () => {
  reset();
  const { r, store } = await project(FILES);
  const [first, second, third] = guidedOrder(r.changes);
  r.requestExplanation(first);
  await until(() => seen(first, 'offer').length);
  assert.deepEqual(seen(first, 'offer')[0].provider, { id: 'agy', label: 'Antigravity' });
  assert.deepEqual(seen(first, 'offer')[0].available.map(p => p.id), ['agy', 'codex', 'claude']);
  await new Promise(x => setTimeout(x, 100));
  assert.equal(calls().length, 0);

  await r.handleWalkthrough({ action: 'approveAI', cid: first, providerId: 'agy' });
  assert.equal(store.get('agentReview.cliApproved'), 'agy');
  await until(() => seen(first, 'ready').length);
  const ready = seen(first, 'ready')[0];
  assert.equal(ready.provider, 'Antigravity'); assert.equal(ready.diagram.type, 'sequence'); assert.deepEqual(ready.followUps, ['Why?']);
  await until(() => r.explanations.size === 2);
  await new Promise(x => setTimeout(x, 150));
  assert.equal(calls().length, 2);
  assert.ok(calls()[1].argv.find(a => a.startsWith('-p=')).includes(r.byCid.get(second).path));

  const posts = h.posts.length;
  r.requestExplanation(second);
  assert.equal(h.posts.length, posts + 1); assert.equal(h.posts.at(-1).status, 'ready');
  await until(() => r.explanations.size === 3);
  assert.equal(calls().length, 3);
  r.requestExplanation(third);
  assert.equal(h.posts.at(-1).cid, third); assert.equal(calls().length, 3);
});

test('asking for the change being prefetched reuses that process; cancelling stops it', async () => {
  reset('ok', 400);
  const { r } = await project({ 'a.js': FILES['a.js'], 'b.js': FILES['b.js'] });
  const [first, second] = guidedOrder(r.changes);
  await r.setCliApproval('claude', first);
  await until(() => seen(first, 'ready').length);
  await until(() => calls().length === 2 && r.prefetchJob);
  r.requestExplanation(second);
  await until(() => seen(second, 'ready').length);
  assert.equal(calls().length, 2);

  reset('hang');
  const other = await project({ 'a.js': FILES['a.js'], 'b.js': FILES['b.js'] });
  other.store.set('agentReview.cliApproved', 'claude');
  other.r.requestExplanation(other.r.changes[0].cid, false, true);
  await until(() => calls().length === 1);
  const { pid } = calls()[0];
  other.r.cancelExplanation();
  await until(() => !alive(pid));
  assert.equal(other.r.prefetchJob, null);
});

test('declining keeps the CLI from being offered again and from running', async () => {
  reset();
  const { r, store } = await project(FILES);
  await r.handleWalkthrough({ action: 'declineAI', cid: r.changes[0].cid });
  assert.equal(store.get('agentReview.cliApproved'), 'declined');
  await until(() => h.posts.some(m => m.kind === 'explanation' && m.status === 'local'));
  assert.equal(h.posts.some(m => m.status === 'offer'), false); assert.equal(calls().length, 0);
});

test('Explore: an offer shows on the question, approving answers it with the chosen CLI', async () => {
  reset();
  const { r } = await project(FILES);
  const c = r.changes[0];
  await r.act({ type: 'guidedStart' });
  await r.handleWalkthrough({ action: 'explore', question: 'What breaks?', cid: c.cid });
  await until(() => r.wt.status === 'preview');
  assert.equal(r.wt.view.question, 'What breaks?'); assert.deepEqual(r.wt.view.offer, { id: 'agy', label: 'Antigravity' });
  assert.equal(calls().length, 0);
  const revealed = [];
  r.runtime = { endTour() {}, actions: { tour: { start() {} }, goToStep: async i => revealed.push(i) } };
  const open = vs.workspace.openTextDocument;
  vs.workspace.openTextDocument = async () => ({ lineCount: 3, lineAt: i => ({ text: FILES[c.path][0].split('\n')[i] }) });
  await r.handleWalkthrough({ action: 'approveAI', providerId: 'claude' });
  vs.workspace.openTextDocument = open;
  assert.deepEqual(revealed, [0]);
  await until(() => r.wt.status === 'ready');
  assert.equal(r.wt.view.question, 'What breaks?'); assert.equal(r.wt.view.provider, 'Claude Code');
  assert.equal(r.wt.view.sections.length, 3); assert.equal(r.wt.view.diagram.type, 'sequence'); assert.deepEqual(r.wt.view.followUps, ['Why?']);
  assert.equal(calls()[0].argv[calls()[0].argv.indexOf('--model') + 1], 'sonnet');
});

test('handleAi manages default, fallback order, OpenAI SecretStorage without leaking keys, and clears stale cache', async () => {
  reset();
  const { r, secretsStore } = await project(FILES);
  await r.handleAi({ action: 'setDefault', id: 'codex' });
  let ai = await r.getAiState();
  assert.equal(ai.order[0], 'codex');
  assert.equal(ai.providers[0].enabled, true);

  await r.handleAi({ action: 'move', id: 'codex', delta: 1 });
  ai = await r.getAiState();
  assert.equal(ai.order[1], 'codex');

  await r.handleAi({ action: 'setFallback', enabled: false });
  ai = await r.getAiState();
  assert.equal(ai.fallback, false);

  await r.handleAi({ action: 'saveOpenAi', endpoint: 'https://api.example.test/v1/chat/completions', model: 'gpt-test', apiKey: 'sk-super-secret-value', authorizeWorkspace: true });
  ai = await r.getAiState();
  const oai = ai.providers.find(p => p.id === 'openai');
  assert.equal(oai.hasKey, true);
  assert.equal(oai.authorized, true);
  assert.equal(oai.enabled, true);
  assert.doesNotMatch(JSON.stringify(ai), /sk-super-secret-value/);
  assert.equal(secretsStore.get('agentReview.key:https://api.example.test/v1/chat/completions'), 'sk-super-secret-value');

  await r.handleAi({ action: 'clearOpenAiKey' });
  ai = await r.getAiState();
  assert.equal(ai.providers.find(p => p.id === 'openai').hasKey, false);

  // Invalid endpoint rejected without overwriting saved endpoint
  await r.handleAi({ action: 'saveOpenAi', endpoint: 'http://evil.example.com/v1/chat/completions', model: 'bad' });
  ai = await r.getAiState();
  assert.match(ai.notice, /HTTPS/);
  assert.equal(ai.providers.find(p => p.id === 'openai').endpoint, 'https://api.example.test/v1/chat/completions');
});

test('review and defer act on the files the sidebar selected', async () => {
  const { r, state } = await project(FILES);
  const [fa, fb] = [...new Set(r.changes.map(c => c.fileId))];
  await r.act({ type: 'reviewSelected', ids: [] });
  assert.equal(state().guide.active, false);
  await r.act({ type: 'reviewSelected', ids: [fb] });
  assert.equal(state().guide.active, true); assert.equal(state().guide.total, 1); assert.equal(state().card.fileId, fb);
  await r.refresh();
  assert.equal(state().guide.total, 1);
  await r.act({ type: 'guidedExit' });
  await r.act({ type: 'deferSelected', ids: [fa] });
  assert.deepEqual(r.summary.filter(f => f.deferred).map(f => f.id), [fa]);
});
