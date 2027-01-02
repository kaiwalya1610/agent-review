'use strict';
// Staying on par, host side: the why journal, the learning ledger, reading beside the code and explanation reset.
const test = require('node:test'), assert = require('node:assert/strict'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

const h = { watchers: [], posts: [], statuses: [], shown: [], commands: {}, threads: [], packets: [], reply: null, delay: 0, clip: '' };
const disp = { dispose() {} }, on = () => disp;
class E { constructor() { this.event = on; this.fired = 0; } fire() { this.fired++; } dispose() {} }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = { line: c, character: d || 0 }; this.isEmpty = a === c && (b || 0) === (d || 0); } }
// appendText escapes as Cursor's extension host does.
class MarkdownString {
  constructor(v = '') { this.value = v; this.trusted = ''; }
  appendMarkdown(s) { this.value += s; this.trusted += s; return this; }
  appendCodeblock(s) { this.value += `\n\`\`\`\n${s}\n\`\`\`\n`; return this; }
  appendText(t) {
    this.value += t.replace(/(\\)?\$\([A-Za-z0-9-]+(?:~[A-Za-z]+)?\)/g, (m, esc) => esc ? m : `\\${m}`)
      .replace(/[\\`*_{}[\]()#+\-!~]/g, '\\$&').replace(/([ \t]+)/g, (m, s) => '&nbsp;'.repeat(s.length))
      .replace(/\>/gm, '\\>').replace(/\n/g, '\n\n');
    return this;
  }
}
const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? `?${this.query}` : ''}`; } });
const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
const vs = {
  Uri, Range, Selection, MarkdownString, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
  FileDecoration: class {}, RelativePattern: class { constructor(base, pattern) { this.pattern = pattern; } }, CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
  TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 }, QuickPickItemKind: { Separator: -1 },
  CommentMode: { Preview: 1 }, CommentThreadCollapsibleState: { Expanded: 1 },
  comments: {
    createCommentController: () => ({
      createCommentThread: (u, range, comments) => { const t = { uri: u, range, comments, disposed: false, dispose() { this.disposed = true; } }; h.threads.push(t); return t; },
      dispose() {},
    }),
  },
  env: { clipboard: { writeText: async t => { h.clip = t; } } },
  lm: {
    selectChatModels: async () => [{
      name: 'Fake', sendRequest: async messages => {
        h.packets.push(messages[0]);
        const reply = await (typeof h.reply === 'function' ? h.reply(JSON.parse(messages[0])) : h.reply);
        await new Promise(r => setTimeout(r, h.delay));
        return { text: [typeof reply === 'string' ? reply : JSON.stringify(reply)] };
      },
    }],
  },
  LanguageModelChatMessage: { User: v => v }, CancellationTokenSource: class { cancel() {} dispose() {} },
  languages: { registerCodeLensProvider: on },
  commands: { registerCommand: (k, f) => { h.commands[k] = f; return disp; }, executeCommand: async () => {}, getCommands: async () => ['workbench.action.chat.open'] },
  ViewColumn: { Active: -1, Beside: -2 },
  window: {
    createWebviewPanel: () => {
      const tab = { posted: [], disposed: false, title: '' };
      let receive, closed;
      const webview = { cspSource: 'x:', asWebviewUri: u => u, postMessage: m => tab.posted.push(m.host), onDidReceiveMessage: f => { receive = f; } };
      Object.assign(tab, { webview, reveal() {}, onDidDispose: f => { closed = f; }, dispose() { if (!tab.disposed) { tab.disposed = true; closed(); } }, say: m => receive(m) });
      h.panels.push(tab);
      return tab;
    },
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createTextEditorDecorationType: o => ({ o, dispose() {} }),
    registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
    setStatusBarMessage: m => { h.statuses.push(m); }, visibleTextEditors: [], activeTextEditor: undefined,
    tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
    onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
    showInformationMessage: async () => {}, showErrorMessage: m => { throw new Error(m); },
    showWarningMessage: async (m, o, button) => button, showInputBox: async () => '',
    showQuickPick: async items => items[0], showTextDocument: async (u, o) => { h.shown.push({ u, o }); },
  },
  workspace: {
    isTrusted: true, workspaceFolders: [], textDocuments: [],
    getConfiguration: () => ({ get: k => ({ notify: false, autoNext: false, openInlineDiff: false, autoUpgradeActiveTab: false }[k]), update: async () => {} }),
    createFileSystemWatcher: p => ({ onDidChange: f => (h.watchers.push({ pattern: p.pattern, fire: f }), disp), onDidCreate: on, onDidDelete: on, dispose() {} }),
    registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
    onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on,
    onDidChangeConfiguration: on, openTextDocument: async o => ({ ...o, uri: o, getText: () => fs.readFileSync(o.fsPath, 'utf8') }), findFiles: async () => [],
  },
};
const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? vs : load(n, ...a));
const { activate } = require('../src/extension');
test.after(() => { Module._load = load; });

const PROVIDERS = { order: ['editor'], fallback: true, providers: { editor: { enabled: true } } };
const ANSWER = {
  requiresExplanation: true,
  sections: [{ title: 'Retries stop at five', text: 'The loop now gives up later.' }, { title: 'Example', text: 'Attempt 4 runs.' }],
  steps: ['Read attempt', 'Compare'],
  quiz: [{ question: 'When does it stop?', options: ['at 3', 'at 5', 'never'], correct: 1, explanation: 'The limit is five.' }],
};
const until = async fn => { for (let i = 0; i < 300; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('timed out'); };
const src = (name, n) => `function ${name}(attempt) {\n  return attempt < ${n};\n}\n`;
const FILES = Object.fromEntries(['a', 'b', 'c'].map(n => [`${n}.js`, [src(n, 3), src(n, 5)]]));

let Review, last;
async function project(files = FILES, { git } = {}) {
  if (!Review) Review = (await activate({ subscriptions: [], storageUri: uri(fs.mkdtempSync(path.join(os.tmpdir(), 'art-op0-'))) })).constructor;
  Object.assign(h, { posts: [], statuses: [], shown: [], threads: [], packets: [], reply: ANSWER, delay: 0, clip: '', panels: [] });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-onpar-'))), root = path.join(dir, 'p');
  fs.mkdirSync(root);
  if (git) execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'pipe' });
  const global = new Map([['agentReview.aiProviders', PROVIDERS]]), workspace = new Map(), secrets = new Map();
  const memento = m => ({ get: k => m.get(k), update: async (k, v) => { m.set(k, v); } });
  const context = {
    subscriptions: [], storageUri: uri(path.join(dir, 'store')), globalState: memento(global), workspaceState: memento(workspace),
    secrets: { get: async k => secrets.get(k), store: async (k, v) => { secrets.set(k, v); }, delete: async k => { secrets.delete(k); } },
    languageModelAccessInformation: { canSendRequest: () => true },
  };
  // Packets and posts are shared, so the project before this one goes quiet, and no briefing starts unless a test wants one.
  if (last) { last.sidebar.view = undefined; last.dropBriefing(); }
  const r = last = new Review(context);
  r.briefSettle = 1e8;
  r.sidebar.ready = true;
  r.sidebar.view = { visible: true, webview: { postMessage: m => { h.posts.push(m); return true; } } };
  await r.addRoot(root, {});
  const t = r.folders.get(root).tracker;
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  for (const [rel, [before]] of Object.entries(files)) { write(rel, before); await t.userSaved(rel); }
  for (const [rel, [, after]] of Object.entries(files)) write(rel, after);
  await t.changed(Object.keys(files)); await r.refresh();
  const change = rel => r.changes.find(c => c.path === rel);
  const journal = (...entries) => { write('.vetted/why.jsonl', entries.map(e => `${JSON.stringify(e)}\n`).join('')); return r.refresh(); };
  // What a finished request leaves behind, without running one.
  const answer = (rel, over = {}) => { const c = change(rel); r.cacheExplanation(r.explanationKey(c), { cid: c.cid, at: at(c), status: 'ready', ...ANSWER, ...over }); return c; };
  const doc = rel => {
    const text = fs.readFileSync(path.join(root, rel), 'utf8'), lines = text.split('\n');
    return { uri: uri(path.join(root, rel)), isDirty: false, lineCount: lines.length, getText: () => text, lineAt: i => ({ text: lines[i] || '' }) };
  };
  return { r, t, root, global, workspace, context, write, change, journal, answer, doc };
}
const at = c => c.kind === 'deleted' ? c.hunk.oldStart : c.hunk.newStart;
const ledger = p => p.workspace.get('agentReview.learning') || [];
const open = () => h.threads.filter(t => !t.disposed);

test('the why reaches the card and hover but never a provider, and the journal is never a change', async () => {
  for (const git of [false, true]) {
    const p = await project(FILES, { git }), { r } = p;
    const secret = 'ZEBRA the server drops the first two';
    await p.journal({ file: 'a.js', line: 'return attempt < 5;', why: secret });
    await p.t.changed(['.vetted/why.jsonl']); await r.refresh();
    assert.deepEqual(r.summary.map(f => f.path), ['a.js', 'b.js', 'c.js']);
    const card = r.card(p.change('a.js').cid);
    assert.equal(card.why, secret);
    assert.deepEqual(card.code, { removed: ['return attempt < 3;'], added: ['return attempt < 5;'], more: 0 });
    assert.equal(r.card(p.change('b.js').cid).why, '');
    r.requestExplanation(p.change('a.js').cid, false, true);
    await until(() => h.packets.length && r.explanations.size);
    await r.explainChange(p.change('a.js').uri, p.change('a.js').ann.key);
    await r.prepareExplore('why attempt?', { cid: p.change('a.js').cid });
    for (const sent of [...h.packets, h.clip, JSON.stringify(r.draftRequest.request)]) assert.doesNotMatch(sent, /ZEBRA/);
    assert.match(h.packets[0], /attempt < 5/);
  }
});

test('changing the provider resets the page, and a late answer from before fills neither cache nor page', async () => {
  const p = await project(), { r } = p;
  h.delay = 80;
  r.requestExplanation(p.change('a.js').cid, false, true);
  await until(() => h.packets.length);
  await r.handleAi({ action: 'setFallback', enabled: false });
  assert.equal(h.posts.filter(m => m.kind === 'explanationReset').length, 1);
  assert.deepEqual(h.posts.find(m => m.kind === 'explanationReset'), { kind: 'explanationReset' });
  await new Promise(x => setTimeout(x, 150));
  assert.equal(r.explanations.size, 0);
  assert.equal(h.posts.some(m => m.status === 'ready'), false);
  for (const reset of [() => r.handleAi({ action: 'clearOpenAiKey' }), () => r.setCliApproval('declined')]) {
    p.global.delete('agentReview.aiProviders');
    p.answer('a.js'); h.posts = [];
    await reset();
    assert.equal(r.explanations.size, 0);
    assert.equal(h.posts.filter(m => m.kind === 'explanationReset').length, 1);
  }
  h.posts = []; r.sidebar.view.visible = false;
  r.resetExplanations();
  assert.deepEqual(h.posts, []);
});

test('accepting by card, lens, file and all records what was explained; rejecting and minor edits record nothing', async () => {
  const files = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map(n => [`${n}.js`, [src(n, 3), src(n, 5)]]));
  const p = await project(files), { r } = p;
  for (const n of ['a', 'b', 'c', 'd', 'e']) {
    const c = p.answer(`${n}.js`, { quiz: [{ ...ANSWER.quiz[0], question: `${n}?` }], ...(n === 'e' ? { requiresExplanation: false, quiz: [], sections: [] } : {}) });
    r.markSeen(c.cid);
  }
  const b = p.change('b.js');
  await r.act({ type: 'changeAccept', cid: p.change('a.js').cid, at: at(p.change('a.js')) });
  await h.commands['agentReview.acceptChange'] && await r.change('accept', b.uri, b.ann.key);
  await r.act({ type: 'reject', id: p.change('d.js').fileId });
  await r.file('accept', p.change('c.js').uri);
  await r.all('accept');
  assert.deepEqual(ledger(p).map(e => e.path).sort(), ['a.js', 'b.js', 'c.js']);
  const entry = ledger(p).find(e => e.path === 'a.js');
  assert.deepEqual(Object.keys(entry).sort(), ['got', 'id', 'path', 'quiz', 'root', 'time', 'title']);
  assert.deepEqual([entry.root, entry.got, entry.quiz[0].question], [p.root, false, 'a?']);
  const state = r.state();
  assert.deepEqual([state.learning.got, state.learning.total, state.learning.fuzzy.length], [0, 3, 3]);
  assert.equal(state.recap.learned.length, 3);
  assert.deepEqual(Object.keys(state.recap.learned[0]).sort(), ['got', 'path', 'title']);
  assert.equal(state.recap.unread, 1); // f.js was never looked at
  assert.equal(h.posts.filter(m => m.groups).at(-1).recap.learned.length, 3);
});

test('the host grades picks, ignores a stale position, and undo then accept does not duplicate', async () => {
  const p = await project(), { r } = p;
  const a = p.answer('a.js'), b = p.answer('b.js'), c = p.answer('c.js');
  await r.act({ type: 'quiz', cid: a.cid, at: at(a), index: 0, pick: 1 });
  await r.act({ type: 'quiz', cid: b.cid, at: at(b) + 1, index: 0, pick: 1 });
  await r.act({ type: 'quiz', cid: c.cid, at: at(c), index: 0, pick: 0 });
  await r.all('accept');
  const got = () => Object.fromEntries(ledger(p).map(e => [e.path, e.got]));
  // b.js was never read: the stale pick did not count.
  assert.deepEqual(got(), { 'a.js': true, 'c.js': false });
  assert.equal(r.state().recap.unread, 1);
  await r.undo(); await r.all('accept');
  assert.equal(ledger(p).length, 2);
  assert.deepEqual([r.state().recap.learned.length, r.state().recap.unread], [2, 1]);
  const fuzzy = r.state().learning.fuzzy[0];
  await r.act({ type: 'rematch', id: fuzzy.id, pick: 0 });
  assert.equal(got()['c.js'], false);
  await r.act({ type: 'rematch', id: fuzzy.id, pick: 1 });
  assert.equal(got()['c.js'], true);
  assert.deepEqual([r.state().learning.got, r.state().learning.fuzzy], [2, []]);
  h.shown = [];
  await r.act({ type: 'openLearned', id: fuzzy.id });
  assert.equal(h.shown[0].u.fsPath, path.join(p.root, 'c.js'));
  fs.unlinkSync(path.join(p.root, 'c.js')); h.shown = [];
  await r.act({ type: 'openLearned', id: fuzzy.id });
  assert.equal(h.shown.length, 0);
  // A new window reads the same ledger back.
  assert.equal(new Review(p.context).learning.length, 2);
});

test('following waits for the answer even when there is a reason, and opening survives a change that leaves', async () => {
  const p = await project(), { r } = p;
  const a = p.answer('a.js'), b = p.change('b.js');
  await p.journal({ file: 'b.js', line: 'return attempt < 5;', why: 'b reason' });
  await r.readHere(a.cid, at(a));
  await r.act({ type: 'openChange', cid: b.cid });
  assert.equal(open().length, 0);
  p.answer('b.js');
  assert.equal(open().length, 1);
  r.closeReading();
  const openAt = r.openAt.bind(r);
  r.openAt = async () => { p.write('a.js', src('a', 3)); await p.t.changed(['a.js']); await r.refresh(); };
  await r.act({ type: 'readHere', cid: a.cid, at: at(a) });
  assert.equal(open().length, 0);
  r.openAt = openAt;
});

test('accepting closes the thread and the next change shown opens its own', async () => {
  const p = await project(), { r } = p;
  const a = p.answer('a.js'), b = p.answer('b.js');
  await r.readHere(a.cid, at(a));
  await r.act({ type: 'changeAccept', cid: a.cid, at: at(a) });
  assert.equal(open().some(t => t.uri.fsPath === a.uri.fsPath), false);
  await r.act({ type: 'openChange', cid: b.cid });
  assert.deepEqual(open().map(t => t.uri.fsPath), [b.uri.fsPath]);
  assert.equal(r.learning[0].title, 'Retries stop at five'); // the recap speaks plain words, not line numbers
  r.closeReading();
});
test('the sidebar button brings the change into view even when its file is already open', async () => {
  const p = await project(), { r } = p;
  const a = p.answer('a.js');
  let moved = 0; r.openAt = async () => { moved++; };
  vs.window.visibleTextEditors = [{ document: { uri: a.uri }, setDecorations() {}, selection: new Selection(0, 0, 0, 0), viewColumn: undefined }];
  r.decorateAll = async () => {};
  try {
    await h.commands['agentReview.readHere'] && await r.readHere(a.cid, at(a));
    assert.equal(moved, 0);
    await r.act({ type: 'readHere', cid: a.cid, at: at(a) });
    assert.equal(moved, 1);
  } finally { vs.window.visibleTextEditors = []; }
});

test('a change seen only in the editor stays seen after undo', async () => {
  const p = await project(), { r } = p;
  r.markSeen(p.answer('a.js').cid);
  await r.file('accept', p.change('a.js').uri);
  await r.undo();
  await r.file('accept', p.change('a.js').uri);
  assert.deepEqual([ledger(p).length, r.state().recap, r.session.unread.size], [1, null, 0]);
});

test('the journal is watched, and nothing is scanned when there is nothing to show', async () => {
  const p = await project(), { r } = p;
  r.changeAt = () => assert.fail('nothing cached and no journal');
  await r.lenses(p.doc('a.js'));
  r.hunkHover(p.change('a.js').uri, p.change('a.js').ann.key, []);
  delete r.changeAt;
  p.write('.vetted/why.jsonl', '');
  await r.refresh();
  assert.equal(r.card(p.change('a.js').cid).why, '');
  p.write('.vetted/why.jsonl', `${JSON.stringify({ file: 'a.js', line: 'return attempt < 5;', why: 'watched' })}\n`);
  h.watchers.findLast(w => w.pattern === '.vetted/why.jsonl').fire();
  await until(() => r.card(p.change('a.js').cid).why === 'watched');
  p.answer('a.js', { sections: [{ title: '', text: 'x' }] });
  assert.ok((await r.lenses(p.doc('a.js'))).some(l => l.command.title === '$(sparkle) Why?'));
});

test('accepting only part of a change records nothing', async () => {
  const p = await project({ 'a.js': ['x\ny\n', 'X\nY\n'] }), { r } = p;
  const c = p.answer('a.js'); r.markSeen(c.cid);
  const d = p.doc('a.js');
  vs.workspace.textDocuments = [d];
  vs.window.activeTextEditor = { document: d, selection: new Selection(0, 0, 0, 1) };
  try { await r.selection('accept', d.uri); } finally { vs.workspace.textDocuments = []; vs.window.activeTextEditor = undefined; }
  assert.equal(r.changes.length, 1);
  assert.deepEqual(ledger(p), []);
});

test('clearing history or resetting review history forgets what those projects taught', async () => {
  for (const clear of ['clearHistory', 'resetHistory']) {
    const p = await project(), { r } = p;
    r.learning = [{ id: 'other', root: '/elsewhere', path: 'z.js', title: 'z', time: Date.now(), quiz: [ANSWER.quiz[0]], got: false }];
    r.markSeen(p.answer('a.js').cid);
    await r.file('accept', p.change('a.js').uri);
    assert.equal(ledger(p).length, 2);
    await r[clear]();
    assert.deepEqual(ledger(p), [], clear);
  }
});

const entry = (id, over) => ({ id, root: '/elsewhere', path: 'z.js', title: id, time: Date.now(), quiz: [ANSWER.quiz[0]], got: false, ...over });

test('old entries leave the saved ledger on load', async () => {
  const p = await project();
  p.workspace.set('agentReview.learning', [entry('new'), entry('old', { time: Date.now() - 31 * 86400000 })]);
  const again = new Review(p.context);
  assert.deepEqual([ledger(p).map(e => e.id), again.learning.map(e => e.id)], [['new'], ['new']]);
});

test('resetting one project keeps what other open projects taught', async () => {
  const p = await project(), { r } = p;
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-other-')));
  await r.addRoot(other, {});
  r.learning = [entry('mine', { root: p.root }), entry('other', { root: other }), entry('gone')];
  const pick = vs.window.showQuickPick;
  vs.window.showQuickPick = async items => items.find(i => i.description === p.root);
  try { await r.resetHistory(); } finally { vs.window.showQuickPick = pick; }
  assert.deepEqual(ledger(p).map(e => e.id), ['other']);
});

test('a bare URL in the hover cannot autolink', async () => {
  const p = await project(), { r } = p;
  await p.journal({ file: 'a.js', line: 'return attempt < 5;', why: 'see https://evil.example/x and WWW.evil.example' });
  const c = p.change('a.js'), md = r.hunkHover(c.uri, c.ann.key, []);
  assert.match(md.value, /https:\u200b\/\//);
  assert.match(md.value, /WWW\.\u200bevil/);
  assert.doesNotMatch(md.value, /https?:\/\/|www\.(?!\u200b)/i);
});

// Runs `run` with `selection` set in the file's editor.
async function selecting(p, rel, [a, b, c, d], run) {
  const doc = p.doc(rel);
  vs.workspace.textDocuments = [doc];
  vs.window.activeTextEditor = { document: doc, selection: new Selection(a, b, c, d) };
  try { await run(doc.uri); } finally { vs.workspace.textDocuments = []; vs.window.activeTextEditor = undefined; }
}
const PAD = '//1\n//2\n//3\n//4\n//5\n//6\n//7\n//8\n';
const TWO = { 'a.js': [`let x = 1;\n${PAD}let y = 1;\n`, `let x = 2;\nlet extra = 3;\n${PAD}let y = 2;\n`] };
const [first, second] = [r => r.changes[0], r => r.changes[1]];
const ask = (p, c, question) => {
  p.r.cacheExplanation(p.r.explanationKey(c), { cid: c.cid, at: at(c), status: 'ready', ...ANSWER, quiz: [{ ...ANSWER.quiz[0], question }] });
  p.r.markSeen(c.cid);
};

test('lines picked on the accepted side are refused once that side has moved', async () => {
  const p = await project(), { r } = p, uri = p.change('a.js').uri;
  const old = p.t.index.has('a.js') && await p.t.base('a.js'), now = () => fs.readFileSync(uri.fsPath, 'utf8'), before = now();
  const side = text => ({ uri: { ...uri, scheme: 'agent-review', fsPath: uri.fsPath, query: '' }, getText: () => text });
  const reject = async text => {
    vs.window.activeTextEditor = { document: side(text), selection: new Selection(0, 0, 2, 1) };
    try { await r.selection('reject', uri); } finally { vs.window.activeTextEditor = undefined; }
  };
  await reject('typed\n' + old); // what was on screen when the lines were picked, before saving moved them
  assert.equal(now(), before);
  await reject(old);
  assert.equal(now(), before.replace('  return attempt < 5;', '  return attempt < 3;\n  return attempt < 5;')); // brings back the picked line only
});
test('accepting selected lines records the changes that are completely gone', async () => {
  const p = await project(TWO), { r } = p;
  ask(p, first(r), 'x?'); ask(p, second(r), 'y?');
  await selecting(p, 'a.js', [0, 0, 1, 1], uri => r.selection('accept', uri));
  assert.equal(r.changes.length, 1);
  assert.deepEqual(ledger(p).map(e => e.quiz[0].question), ['x?']);
  await selecting(p, 'a.js', [10, 0, 10, 1], uri => r.selection('accept', uri));
  assert.deepEqual(ledger(p).map(e => e.quiz[0].question).sort(), ['x?', 'y?']);
  assert.equal(h.posts.filter(m => m.groups).at(-1).recap.learned.length, 2);
});

test('a right answer survives an earlier decision that moves the change', async () => {
  const p = await project(TWO), { r } = p;
  const A = first(r), B = second(r);
  ask(p, B, 'y?');
  await r.act({ type: 'quiz', cid: B.cid, at: at(B), index: 0, pick: 1 });
  await r.act({ type: 'rejectHunk', cid: A.cid, at: at(A) });
  const moved = r.byCid.get(B.cid);
  assert.notEqual(at(moved), at(B));
  assert.equal(r.answerFor(moved), null); // its text quotes line numbers, so it is not shown
  ask(p, moved, 'y?'); // the page asks again for the new position; nothing has been answered on that copy
  await r.file('accept', moved.uri);
  assert.deepEqual(ledger(p).map(e => e.got), [true]);
});

const ROUTES = {
  card: (p, c) => p.r.act({ type: 'rejectHunk', cid: c.cid, at: at(c) }),
  lens: (p, c) => p.r.change('reject', c.uri, c.ann.key),
  note: (p, c) => p.r.rejectWithNote(c.uri, c.ann.key),
  file: (p, c) => p.r.file('reject', c.uri),
  group: (p, c) => p.r.batchAction('reject', [c.fileId], 'group'),
  all: p => p.r.all('reject'),
  selection: p => selecting(p, 'a.js', [0, 0, 1, 1], uri => p.r.selection('reject', uri)),
};

test('rejecting what was accepted and undone removes it from the ledger and recap', async () => {
  for (const [route, reject] of Object.entries(ROUTES)) {
    const p = await project(), { r } = p;
    p.answer('a.js', { quiz: [{ ...ANSWER.quiz[0], question: 'a?' }] });
    r.markSeen(p.change('a.js').cid);
    await r.file('accept', p.change('a.js').uri);
    await r.undo();
    r.explanations.clear(); // the answer may be gone by now
    await reject(p, p.change('a.js'));
    assert.equal(p.change('a.js'), undefined, route);
    assert.deepEqual(ledger(p), [], route);
    await r.all('accept');
    assert.deepEqual(r.state().recap.learned, [], route);
  }
});

test('rejecting what was accepted unread and undone no longer counts it as unread', async () => {
  const p = await project(), { r } = p;
  await r.file('accept', p.change('a.js').uri);
  assert.equal(r.session.unread.size, 1);
  await r.undo();
  await r.file('reject', p.change('a.js').uri);
  assert.equal(r.session.unread.size, 0);
});

test('undo and redo keep the recap; new changes after a finished review start a new one', async () => {
  const p = await project({ ...FILES, 'd.js': ['let d = 1;\n', 'eval(input);\n'] }), { r } = p;
  for (const [i, c] of [...r.changes].entries()) ask(p, c, `q${i}?`);
  const risky = p.change('d.js');
  await r.toggleCheck(risky.cid, 'r0');
  const recap = () => r.state().recap;
  for (const rel of ['a.js', 'b.js', 'c.js', 'd.js']) await r.file('accept', p.change(rel).uri);
  const before = recap();
  assert.ok(before.openChecks > 0);
  await r.undo();
  r.markSeen(p.change('d.js').cid);
  await r.file('accept', p.change('d.js').uri);
  assert.deepEqual(recap(), before, 'accept, undo last, accept again');
  await r.undo();
  r.markSeen(p.change('d.js').cid);
  await r.toggleCheck(p.change('d.js').cid, 'c0');
  await r.file('accept', p.change('d.js').uri);
  assert.equal(recap().openChecks, before.openChecks - 1, 'ticked after the undo');
  await r.undo(); await r.redo();
  await r.all('accept'); await r.undo(); await r.redo();
  assert.equal(recap().openChecks, before.openChecks - 1, 'undo, redo');
  p.write('a.js', src('a', 9)); await p.t.changed(['a.js']); await r.refresh();
  await r.all('accept');
  assert.deepEqual([recap().filesReviewed, recap().learned.length, recap().openChecks], [1, 0, 0]);
});

test('accept all, undo, redo leaves the recap as it was', async () => {
  const p = await project(), { r } = p;
  for (const [i, c] of [...r.changes].entries()) ask(p, c, `q${i}?`);
  await r.all('accept');
  const before = r.state().recap;
  await r.undo(); await r.redo();
  assert.deepEqual(r.state().recap, before);
});

test('accepting while an explanation is on its way does not stop it being asked for after undo', async () => {
  for (const immediate of [true, false]) { // false: accepted before the request was even sent
    const p = await project(), { r } = p;
    h.delay = 100;
    const c = p.change('a.js');
    r.requestExplanation(c.cid, false, immediate);
    if (immediate) await until(() => h.packets.length);
    await r.file('accept', c.uri);
    await new Promise(x => setTimeout(x, 700));
    assert.equal(r.explanationJob, null, `immediate ${immediate}`);
    await r.undo();
    r.requestExplanation(c.cid);
    // Everything it starts, the look ahead included, ends here rather than in the next test.
    await until(() => r.explanations.size && !r.explanationJob && !r.prefetchJob);
  }
});

test('with automatic explanations off, a card the sidebar shows counts as read', async () => {
  const p = await project(), { r } = p, shown = p.change('a.js').cid, other = p.change('b.js').cid;
  r.cfg = (key, fallback) => key === 'explain.automatic' ? false : fallback;
  r.sidebar.ready = false;
  r.sidebar.update();
  assert.equal(r.read.size, 0);
  r.sidebar.ready = true;
  r.sidebar.update();
  assert.equal(r.read.size, 0); // a briefing names the changes, it does not show them
  r.sidebar.postFocus(r.card(shown));
  assert.deepEqual([...r.read], [shown]);
  r.sidebar.postFocus(r.card(other));
  r.sidebar.reveal(p.change('c.js').cid);
  assert.deepEqual([...r.read], [shown, other, p.change('c.js').cid]);
  await r.file('accept', p.change('a.js').uri);
  assert.equal(r.session.unread.size, 0);
});

test('the copy button puts the instructions on the clipboard', async () => {
  const { r } = await project();
  await r.act({ type: 'copyWhyInstructions' });
  assert.match(h.clip, /\.vetted\/why\.jsonl/);
});

test('lens and hover speak only from cached answers, and untrusted text stays inert', async () => {
  const p = await project(), { r } = p;
  const titles = async () => (await r.lenses(p.doc('a.js'))).map(l => l.command);
  const c = p.change('a.js'), hover = () => r.hunkHover(c.uri, c.ann.key, []);
  assert.ok((await titles()).some(x => x.title === '$(sparkle) Why?'));
  assert.equal((await titles()).some(x => x.command === 'agentReview.readHere'), false);
  hover();
  assert.equal(h.packets.length, 0);
  assert.equal(h.posts.some(m => m.kind === 'explanation'), false);
  const evil = '$$(trash) [run](command:agentReview.acceptAll) <command:agentReview.acceptAll> <a href="command:x">x</a>';
  await p.journal({ file: 'a.js', line: 'return attempt < 5;', why: evil });
  const fired = r.lensChanged.fired;
  p.answer('a.js', { sections: [{ title: `${evil} ${'t'.repeat(90)}`, text: evil }] });
  assert.ok(r.lensChanged.fired > fired);
  const lenses = await titles();
  const headline = lenses.find(x => x.command === 'agentReview.visualizeChange').title;
  assert.equal(headline.lastIndexOf('$('), 0);
  assert.equal(headline.length, '$(sparkle) '.length + 60);
  const read = lenses.find(x => x.command === 'agentReview.readHere');
  assert.deepEqual([read.title, read.arguments], ['$(book) Read here', [c.cid, at(c)]]);
  const md = hover();
  assert.match(md.value, /Why, from your agent/);
  assert.doesNotMatch(md.trusted, /run|acceptAll\)|trash|<a/);
  assert.doesNotMatch(md.value, /(?<!\\)\$\(trash\)|\]\(command:agentReview\.acceptAll\)|<command|<a/);
  p.answer('a.js', { requiresExplanation: false, sections: [], quiz: [] });
  assert.equal((await titles()).some(x => x.command === 'agentReview.readHere'), false);
  assert.equal(h.packets.length, 0);
});

test('Read here opens one literal thread, follows to the next change and closes when it should', async () => {
  const p = await project(), { r } = p;
  const a = p.answer('a.js'), b = p.change('b.js');
  await p.journal({ file: 'a.js', line: 'return attempt < 5;', why: 'the server needed it' });
  await h.commands['agentReview.readHere'] && await r.act({ type: 'readHere', cid: a.cid, at: at(a) });
  assert.equal(open().length, 1);
  const [thread] = open();
  assert.equal(thread.uri.fsPath, a.uri.fsPath);
  const bodies = thread.comments.slice(0, -1);
  assert.deepEqual(bodies.map(x => x.body), ['the server needed it', 'The loop now gives up later.', 'Attempt 4 runs.', '1. Read attempt\n2. Compare']);
  const controls = thread.comments.at(-1).body;
  assert.deepEqual(controls.isTrusted, { enabledCommands: ['agentReview.visualizeChange', 'agentReview.closeReading'] });
  assert.match(controls.value, /Quiz in sidebar\]\(command:agentReview\.visualizeChange\?[^()\s]+\).*Close\]\(command:agentReview\.closeReading\)/);
  // Moving on waits for that change's answer, then reopens there.
  await r.act({ type: 'openChange', cid: b.cid });
  assert.equal(open().length, 0);
  p.answer('b.js');
  assert.deepEqual(open().map(t => t.uri.fsPath), [b.uri.fsPath]);
  // Another change being cached ahead of time does not move it.
  p.answer('c.js');
  assert.deepEqual(open().map(t => t.uri.fsPath), [b.uri.fsPath]);
  // A minor change is passed over, and reading resumes at the next one.
  p.answer('c.js', { requiresExplanation: false, sections: [], quiz: [] });
  await r.act({ type: 'openChange', cid: p.change('c.js').cid });
  assert.equal(open().length, 0);
  await r.act({ type: 'openChange', cid: a.cid });
  assert.deepEqual(open().map(t => t.uri.fsPath), [a.uri.fsPath]);

  const read = () => r.readHere(a.cid, at(a));
  for (const close of [() => r.closeReading(), () => r.guideExit(), () => r.enterExplore()]) {
    r.paneMode = 'inbox'; r.wt.mode = 'inbox';
    await read(); assert.equal(open().length, 1);
    await close(); assert.equal(open().length, 0);
    await r.act({ type: 'openChange', cid: b.cid });
    assert.equal(open().length, 0);
  }
  r.paneMode = 'inbox'; r.wt.mode = 'inbox';
  await r.prepareExplore('what changed?', { cid: a.cid });
  r.paneMode = 'inbox'; r.wt.mode = 'inbox';
  await read(); assert.equal(open().length, 1);
  let started = 0;
  r.runtime = { endTour() {}, actions: { tour: { start() { started++; } }, goToStep: async () => {} } };
  const openDoc = vs.workspace.openTextDocument;
  vs.workspace.openTextDocument = async () => { throw new Error('stop after the start'); };
  await r.startAnswerTour(r.draftRequest, { ...ANSWER, title: 'q' });
  assert.deepEqual([started, open().length], [0, 1]); // the reader is in Inbox: the answer waits and what they read stays open
  await r.returnToExplore();
  vs.workspace.openTextDocument = openDoc;
  assert.deepEqual([started, r.reading, thread.disposed], [1, null, true]);
  assert.equal(h.threads.filter(t => !t.disposed && t.label.startsWith('Reading')).length, 0);
  r.runtime = null; r.clearTour(); r.paneMode = 'inbox'; r.wt.mode = 'inbox';
  await read();
  await r.act({ type: 'changeAccept', cid: a.cid, at: at(a) });
  assert.equal(open().length, 0);
  await r.undo();
  assert.equal(open().length, 0);
});

test('refresh requests made while a pass is reading still pick up the journal written meanwhile', async () => {
  const p = await project(), { r, t } = p;
  await r.refreshing;
  const real = t.pending.bind(t);
  let release, entered;
  const held = new Promise(resolve => { entered = resolve; });
  t.pending = async () => { t.pending = real; entered(); await new Promise(resolve => { release = resolve; }); return real(); };
  const first = r.refresh(); await held; // this pass has already read the journal
  p.write('.vetted/why.jsonl', `${JSON.stringify({ file: 'a.js', line: 'return attempt < 5;', why: 'written meanwhile' })}\n`);
  const burst = [r.refresh(), r.refresh(), r.refresh()];
  release(); await Promise.all([first, ...burst]);
  assert.equal(r.card(p.change('a.js').cid).why, 'written meanwhile');
});

// A tour of the three files, with a fake voice that holds each clip until the test ends it.
async function voiceTour(settings = {}) {
  const p = await project(), { r, root } = p;
  const said = [], clips = [], prepared = [];
  let stops = 0;
  r.paneMode = 'explore';
  r.voice = {
    cut() { for (const c of clips.splice(0)) c.end(false); },
    stop() { stops++; this.cut(); },
    prepare(texts) { prepared.push(texts); },
    speak(text) { said.push(text); return new Promise(resolve => clips.push({ text, end: resolve })); },
  };
  const conf = { 'voice.enabled': true, 'voice.autoplay': false, 'voice.engine': 'local', ...settings };
  r.cfg = (key, fallback) => key in conf ? conf[key] : fallback;
  const shown = [];
  r.runtime = { endTour() {}, actions: { tour: { start() {} }, goToStep: async i => { shown.push(i); } } };
  const docs = {};
  vs.workspace.openTextDocument = async u => docs[u.fsPath];
  const stopsOf = ['a.js', 'b.js', 'c.js'].map((rel, i) => {
    const d = docs[path.join(root, rel)] = p.doc(rel);
    return { file: path.join(root, rel), start: 1, end: 3, title: `Stop ${i + 1}`, location: `${rel}:1-3`, explanation: `**${rel}** returns early.`,
      ev: { root: canonicalRoot(root), rel, side: 'new', startLine: 1, endLine: 3, text: d.getText().split('\n').slice(0, 3).join('\n') } };
  });
  r.activeTour = { answer: { title: 'q' }, stops: stopsOf, steps: stopsOf.map(st => ({ uri: uri(st.file).toString() })), index: 0 };
  const settle = () => new Promise(res => setTimeout(res, 0));
  const end = async () => { clips.splice(0).forEach(c => c.end(true)); await settle(); await settle(); };
  return { r, conf, said, clips, prepared, shown, settle, end, stopCount: () => stops, thread: () => open().find(t => t.label.startsWith('Step')) };
}
const { canonicalRoot } = require('../src/walkthrough/evidence');

test('voice: each stop is read aloud, and moving or ending the tour cuts it off', async () => {
  const v = await voiceTour(), { r } = v;
  await r.showAnswerStop(0); await v.settle();
  assert.deepEqual(v.said, ['Stop 1. **a.js** returns early.']);
  assert.equal(v.clips.length, 1);
  await r.tourNav('next'); await v.settle();
  assert.equal(r.activeTour.index, 1);
  assert.deepEqual(v.said.slice(1), ['Stop 2. **b.js** returns early.']);
  assert.equal(v.clips.length, 1, 'the clip for stop 1 was cut off');
  await v.end();
  assert.equal(r.activeTour.index, 1, 'without autoplay the tour waits at the stop');
  await r.tourNav('prev'); await v.settle();
  assert.equal(v.said.at(-1), 'Stop 1. **a.js** returns early.');
  const before = v.stopCount();
  r.clearTour();
  assert.ok(v.stopCount() > before);
  assert.equal(v.clips.length, 0);
});

test('voice: the next two stops are made ready while one is read', async () => {
  const v = await voiceTour(), { r } = v;
  await r.showAnswerStop(0); await v.settle();
  await r.tourNav('next'); await v.settle();
  assert.deepEqual(v.prepared, [['Stop 2. **b.js** returns early.', 'Stop 3. **c.js** returns early.'], ['Stop 3. **c.js** returns early.']]);
});

test('voice: leaving the Ask pane stops it, and coming back reads the stop again unless it was paused', async () => {
  const v = await voiceTour(), { r } = v;
  await r.showAnswerStop(1); await v.settle();
  r.leaveExplore(); await v.settle();
  assert.equal(v.clips.length, 0, 'silent once the tour is out of sight');
  await r.returnToExplore(); await v.settle();
  assert.deepEqual([r.activeTour.index, v.said.length, v.clips.length], [1, 2, 1]);
  await r.tourPause();
  r.leaveExplore();
  await r.returnToExplore(); await v.settle();
  assert.deepEqual([r.activeTour.paused, v.said.length], [true, 2]);
});

test('voice: the old clip is cut before the next stop is opened, not after', async () => {
  const v = await voiceTour(), { r } = v;
  await r.showAnswerStop(0); await v.settle();
  let release;
  r.runtime.actions.goToStep = () => new Promise(res => { release = res; });
  const moving = r.tourNav('next');
  assert.equal(v.clips.length, 0);
  await v.settle(); release(); await moving;
});

test('voice: the sidebar location link shows the stop without unpausing or restarting it', async () => {
  const v = await voiceTour(), { r } = v;
  const click = async () => { await r.handleWalkthrough({ action: 'showStop' }); await v.settle(); };
  await r.showAnswerStop(1); await v.settle();
  await click();
  assert.deepEqual([v.said.length, v.clips.length], [1, 1], 'the voice reads on');
  await r.tourPause();
  await click();
  assert.deepEqual([r.activeTour.paused, v.said.length, v.shown.at(-1)], [true, 1, 1]);
  assert.match(v.thread().comments[1].body.value, /Resume/);
});

test('voice: a key that cannot be read falls back to the local voice', async () => {
  const v = await voiceTour({ 'voice.engine': 'openrouter' }), { r } = v;
  r.context.secrets.get = async () => { throw new Error('keyring locked'); };
  await r.showAnswerStop(0); await v.settle();
  assert.equal(v.said.length, 1);
});

test('voice: pause leaves you free to look around, resume replays the same stop', async () => {
  const v = await voiceTour(), { r } = v;
  await r.showAnswerStop(1); await v.settle();
  assert.match(v.thread().comments[1].body.value, /Pause\]\(command:agentReview\.tourPause\)/);
  assert.ok(v.thread().comments[1].body.isTrusted.enabledCommands.includes('agentReview.tourPause'));
  const shownBefore = v.shown.length;
  await r.tourPause();
  assert.equal(r.activeTour.paused, true);
  assert.equal(v.clips.length, 0, 'pause cuts the audio');
  assert.equal(v.shown.length, shownBefore, 'pause does not move the editor');
  assert.match(v.thread().comments[1].body.value, /Resume\]\(command:agentReview\.tourPause\)/);
  await v.end();
  assert.equal(r.activeTour.index, 1);
  assert.equal(v.said.length, 1);
  await r.tourPause(); await v.settle();
  assert.equal(r.activeTour.paused, false);
  assert.equal(r.activeTour.index, 1);
  assert.equal(v.shown.at(-1), 1, 'resume shows the paused stop again');
  assert.deepEqual(v.said, ['Stop 2. **b.js** returns early.', 'Stop 2. **b.js** returns early.']);
  // Next while paused moves on and plays again.
  await r.tourPause();
  await r.tourNav('next'); await v.settle();
  assert.equal(r.activeTour.paused, false);
  assert.equal(v.said.at(-1), 'Stop 3. **c.js** returns early.');
});

test('voice: a pause during the move to a stop keeps it silent', async () => {
  const v = await voiceTour(), { r } = v;
  let release;
  r.runtime.actions.goToStep = () => new Promise(res => { release = res; });
  const moving = r.showAnswerStop(0);
  await v.settle();
  r.activeTour.paused = true; // what tourPause does, while goToStep is pending
  release(); await moving; await v.settle();
  assert.deepEqual(v.said, []);
});

test('voice: autoplay moves on only after a clip is heard to the end, and stops at the last stop', async () => {
  const v = await voiceTour({ 'voice.autoplay': true }), { r } = v;
  await r.showAnswerStop(0); await v.settle();
  v.clips[0].end(false); await v.settle(); // cut off or failed
  assert.equal(r.activeTour.index, 0);
  await r.showAnswerStop(0); await v.settle();
  await v.end();
  assert.equal(r.activeTour.index, 1);
  await v.end();
  assert.equal(r.activeTour.index, 2);
  await v.end();
  assert.equal(r.activeTour.index, 2, 'the last stop stays on screen');
  assert.equal(v.said.length, 4);
  // Paused, a finished clip does not advance.
  await r.showAnswerStop(1); await v.settle();
  const clip = v.clips[0];
  r.activeTour.paused = true; clip.end(true); await v.settle(); await v.settle();
  assert.equal(r.activeTour.index, 1);
});

test('voice: off means silent, and no Pause link', async () => {
  const v = await voiceTour({ 'voice.enabled': false }), { r } = v;
  await r.showAnswerStop(0); await v.settle();
  assert.deepEqual(v.said, []);
  assert.doesNotMatch(v.thread().comments[1].body.value, /tourPause/);
});

test('voice settings: OpenRouter needs a key and consent, and the key never reaches the page', async t => {
  const { r } = await project(), KEY = 'agentReview.voice.openRouterKey', secrets = r.context.secrets;
  const conf = { 'voice.enabled': true, 'voice.engine': 'local' };
  r.cfg = (key, fallback) => conf[key] ?? fallback;
  const { getConfiguration } = vs.workspace, warn = vs.window.showWarningMessage;
  t.after(() => { vs.workspace.getConfiguration = getConfiguration; vs.window.showWarningMessage = warn; });
  vs.workspace.getConfiguration = () => ({ get: k => conf[k], update: async (k, v) => { if (v === undefined) delete conf[k]; else conf[k] = v; } });
  let asked = 0, answer;
  vs.window.showWarningMessage = async () => { asked++; return answer; };
  const save = o => r.handleAi({ action: 'saveVoice', engine: 'openrouter', localVoice: '', model: 'm', voice: 'v', apiKey: '', ...o });

  await save();
  assert.deepEqual([asked, conf['voice.engine']], [0, 'local'], 'no key, no change');
  await save({ apiKey: 'sk-or-private' });
  assert.deepEqual([asked, conf['voice.engine'], await secrets.get(KEY)], [1, 'local', undefined], 'declined: nothing is stored');
  answer = 'Use OpenRouter';
  await save({ apiKey: ' sk-or-private ' });
  assert.deepEqual([asked, conf['voice.engine'], conf['voice.openRouterModel'], await secrets.get(KEY)], [2, 'openrouter', 'm', 'sk-or-private']);
  await save({ model: 'no/voices', voice: '' });
  assert.equal(conf['voice.openRouterVoice'], '', 'a model may have no voice');
  await save({ model: '', voice: '' });
  assert.equal('voice.openRouterVoice' in conf, false);
  assert.equal(asked, 2, 'asked once, when it is turned on');
  assert.equal('voice.openRouterModel' in conf, false, 'blank goes back to the default');
  const ai = await r.getAiState();
  assert.equal(ai.voice.hasKey, true);
  assert.doesNotMatch(JSON.stringify(ai), /sk-or-private/);

  const said = [];
  r.voice = { stop() {}, cut() {}, prepare() {}, speak: async (text, opts) => { said.push([text, opts.apiKey]); opts.onError('HTTP 402'); return false; } };
  await r.handleAi({ action: 'playVoice', engine: 'openrouter', model: 'm', voice: 'v' });
  assert.deepEqual(said, [['This is how your walkthroughs will sound.', 'sk-or-private']]);
  assert.deepEqual([(await r.getAiState()).notice, r.voiceSample], ['HTTP 402', null]);
  await r.handleAi({ action: 'clearVoiceKey' });
  assert.deepEqual([conf['voice.engine'], await secrets.get(KEY)], [undefined, undefined]);
  await r.handleAi({ action: 'setVoice', name: 'autoplay', on: true });
  await r.handleAi({ action: 'setVoice', name: 'engine', on: true });
  assert.deepEqual([conf['voice.autoplay'], conf['voice.engine']], [true, undefined]);
});

test('voice speed: a change re-reads the stop being read, and leaves a finished or paused one quiet', async () => {
  const v = await voiceTour({ 'voice.speed': 1.5, 'voice.autoplay': true }), { r, conf } = v;
  const speeds = [], speak = r.voice.speak;
  r.voice.speak = (text, opts) => { r.voice.cut(); speeds.push(opts.speed); return speak(text); }; // the real one stops first too
  await r.showAnswerStop(1); await v.settle();
  assert.match(v.thread().comments[1].body.value, /1\.5x\]\(command:agentReview\.voiceSpeed\)/);
  assert.ok(v.thread().comments[1].body.isTrusted.enabledCommands.includes('agentReview.voiceSpeed'));
  conf['voice.speed'] = 2; r.voiceSpeedChanged(); await v.settle();
  assert.deepEqual([speeds, v.clips.length, r.activeTour.index], [[1.5, 2], 1, 1], 'the cut clip does not advance the tour');
  assert.match(v.thread().comments[1].body.value, / 2x\]/);
  await r.tourPause();
  conf['voice.speed'] = 3; r.voiceSpeedChanged(); await v.settle();
  assert.deepEqual([speeds.length, r.activeTour.paused], [2, true]);
  await r.showAnswerStop(2); await v.settle(); await v.end(); // read to the end
  conf['voice.speed'] = 1; r.voiceSpeedChanged(); await v.settle();
  assert.deepEqual(speeds, [1.5, 2, 3]);
  for (const [set, used] of [[99, 3], [0.1, 0.5], ['fast', 1], [undefined, 1]]) { conf['voice.speed'] = set; assert.equal(r.voiceSpeed(), used); }
});

// ---- Stories ----
const { artist, writer } = require('../src/story/prompts');
const STORY = {
  title: 'Why five tries', opening: ['A request fails.'], ideas: ['What about zero?'],
  pages: [1, 2, 3, 4, 5, 6, 7, 8].map(n => ({ title: `Page ${n}`, beats: [{ say: `beat ${n}` }], draw: 'x', uses: [] })),
};
const storyReply = packet => packet.instructions === writer(false) ? STORY : packet.instructions === artist ? `<p>page ${packet.page}</p>` : ANSWER;
const sentWith = instructions => h.packets.map(x => JSON.parse(x)).filter(x => x.instructions === instructions);
const got = (tab, type) => tab.posted.filter(m => m.type === type);
const askStory = (p, over = {}) => p.r.handleWalkthrough({ action: 'explore', question: 'why five?', cid: p.change('a.js').cid, format: 'story', ...over });
async function storyHost() {
  const p = await project();
  h.reply = storyReply;
  return p;
}
async function told() {
  const p = await storyHost();
  await askStory(p);
  const tab = h.panels[0];
  tab.say({ type: 'ready' });
  await until(() => got(tab, 'page').length === 5);
  return { ...p, tab };
}

test('a story question opens one tab, which gets status, story and pages, and leaves a story card with ideas', async () => {
  const { r, tab } = await told();
  assert.equal(h.panels.length, 1);
  const types = tab.posted.map(m => m.type);
  assert.ok(types.indexOf('status') >= 0 && types.indexOf('status') < types.indexOf('story') && types.indexOf('story') < types.indexOf('page'), types.join());
  assert.equal(tab.title, 'Why five tries');
  const { view } = r.wt.project();
  assert.deepEqual([view.story, view.title, view.followUps], [true, 'Why five tries', ['What about zero?']]);
});

test('a story needs the same consent as an answer: with no provider it is an offer, and nothing is sent', async t => {
  const p = await storyHost(), { r } = p, bin = fs.mkdtempSync(path.join(os.tmpdir(), 'art-story-bin-')), ran = path.join(bin, 'ran'), before = process.env.PATH;
  fs.writeFileSync(path.join(bin, 'agy'), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
  process.env.PATH = bin + path.delimiter + before;
  const models = vs.lm.selectChatModels;
  vs.lm.selectChatModels = async () => [];
  t.after(() => { process.env.PATH = before; vs.lm.selectChatModels = models; });
  p.global.delete('agentReview.aiProviders');
  await askStory(p);
  assert.ok(r.wt.view.offer);
  assert.equal(r.story, null);
  assert.ok(h.panels.every(x => x.disposed));
  assert.deepEqual(h.packets, []);
  assert.equal(fs.existsSync(ran), false);
});

test('a page drawn after the provider is switched off is not sent to it', async () => {
  const { r, tab, global } = await told();
  tab.say({ type: 'at', scene: 'p1', beat: 0 });
  await until(() => got(tab, 'page').length === 6);
  global.set('agentReview.aiProviders', { ...PROVIDERS, providers: { editor: { enabled: false } } });
  const sent = sentWith(artist).length;
  tab.say({ type: 'at', scene: 'p2', beat: 0 });
  await until(() => got(tab, 'page').length === 7);
  assert.equal(sentWith(artist).length, sent);
  assert.match(got(tab, 'page').at(-1).html, /beat 7/); // the plain page, made here
  assert.ok(r.story);
});

test('a failed script says so in the tab, shows the scope in the sidebar, and retry asks again', async () => {
  const p = await storyHost(), { r } = p;
  h.reply = 'not a story';
  await askStory(p);
  const tab = h.panels[0];
  tab.say({ type: 'ready' });
  assert.equal(got(tab, 'failed').length, 1);
  assert.equal(r.wt.status, 'preview');
  assert.equal(r.wt.view.title, 'Scope preview');
  assert.equal(r.wt.view.question, 'why five?');
  h.reply = storyReply;
  tab.say({ type: 'retry' });
  await until(() => sentWith(writer(false)).length === 2);
  assert.deepEqual(sentWith(writer(false)).map(x => x.question), ['why five?', 'why five?']);
  tab.say({ type: 'ready' }); // the retry empties the notebook, which loads again
  await until(() => got(tab, 'story').length === 1);
  assert.equal(h.panels.length, 1);
});

test('a question that is not a story closes the story', async () => {
  const p = await told(), { r, tab } = p, story = r.story;
  h.reply = ANSWER;
  await askStory(p, { format: undefined });
  assert.equal(r.story, null);
  assert.equal(story.signal.aborted, true);
  assert.equal(tab.disposed, true);
});

test('cancelling ends the story being written', async () => {
  const p = await storyHost(), { r } = p;
  let answer;
  h.reply = () => new Promise(resolve => { answer = resolve; }); // the script stays unwritten until after the cancel
  const asking = askStory(p);
  await until(() => sentWith(writer(false)).length);
  const story = r.story;
  await r.handleWalkthrough({ action: 'cancel' });
  answer(STORY);
  await asking;
  assert.equal(story.signal.aborted, true);
  assert.equal(r.story, null);
  assert.equal(h.panels[0].disposed, true);
});

test('closing the tab keeps the story, and it opens again where the reader was', async () => {
  const { r, tab } = await told();
  tab.say({ type: 'at', scene: 'p2', beat: 0 });
  tab.dispose();
  assert.equal(r.storyTab, null);
  assert.equal(r.story.signal.aborted, false);
  await r.handleWalkthrough({ action: 'showStory' });
  const again = h.panels[1];
  again.say({ type: 'ready' });
  assert.deepEqual(got(again, 'story')[0].at, { scene: 'p2', beat: 0 });
  assert.ok(got(again, 'page').length >= 5);
  assert.equal(sentWith(writer(false)).length, 1);
});

test('a story uses and opens the real source, never the copy in an agent worktree', async t => {
  const p = await project(FILES, { git: true }), { r } = p, { openTextDocument } = vs.workspace;
  t.after(() => Object.assign(vs.workspace, { openTextDocument }));
  const git = (...a) => execFileSync('git', ['-c', 'user.email=a@b.c', '-c', 'user.name=t', '-C', p.root, ...a], { stdio: 'pipe' });
  git('add', '.'); git('commit', '-q', '-m', 'init'); git('worktree', 'add', '-q', '--detach', '.claude/worktrees/agent-1');
  assert.ok(fs.existsSync(path.join(p.root, '.claude/worktrees/agent-1/a.js')));
  h.reply = storyReply;
  await r.handleWalkthrough({ action: 'explore', question: 'how does attempt work?', format: 'story' });
  const { evidence } = r.draftRequest.request, tab = h.panels[0];
  assert.ok(evidence.length);
  assert.deepEqual(evidence.filter(e => e.rel?.startsWith('.') || e.label?.includes('worktrees')), []);
  vs.workspace.openTextDocument = async u => p.doc(path.relative(p.root, u.fsPath));
  tab.say({ type: 'ready' });
  tab.say({ type: 'open', ref: evidence[0].id, startLine: 1, endLine: 1 });
  await until(() => h.shown.length);
  assert.ok(['a.js', 'b.js'].map(f => path.join(p.root, f)).includes(h.shown[0].u.uri.fsPath), h.shown[0].u.uri.fsPath);
});

// The agent is a stand-in for Codex that logs one search and hands in notes; the editor model writes and draws.
const AGENT_NOTES = { facts: [{ fact: 'It fell.', from: ['s1'] }], example: 'BH', sources: [{ id: 's1', title: 'Report', url: 'https://esa.int/r' }, { id: 's2', title: 'Never seen', url: 'https://made.up/' }], read: [{ file: 'b.js', lines: [1, 2] }, { file: '.env' }], open: [] };
async function researchHost(t, { chain = ['codex', 'editor'], fail = false } = {}) {
  const p = await project(FILES, { git: true }), bin = fs.mkdtempSync(path.join(os.tmpdir(), 'art-agent-bin-')), codex = path.join(bin, 'codex'), ran = path.join(bin, 'ran');
  fs.writeFileSync(codex, `#!${process.execPath}
const fs = require('fs'), argv = process.argv.slice(2); let stdin = '';
process.stdin.on('data', d => stdin += d).on('end', () => {
  const agent = argv.includes('--json');
  fs.appendFileSync(${JSON.stringify(ran)}, JSON.stringify({ agent, cwd: process.cwd(), stdin }) + '\\n');
  if (!agent || ${fail}) { console.log(JSON.stringify({ type: 'turn.failed', error: { message: 'usage limit' } })); process.exit(1); }
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'web_search', action: { query: 'ariane' }, results: [{ url: 'https://esa.int/r' }] } }));
  fs.writeFileSync(argv[argv.indexOf('-o') + 1], ${JSON.stringify(JSON.stringify(AGENT_NOTES))});
});`, { mode: 0o755 });
  p.global.set('agentReview.aiProviders', { order: chain, fallback: true, providers: Object.fromEntries(chain.map(id => [id, { enabled: true, ...(id === 'codex' ? { binaryPath: codex } : {}) }])) });
  h.reply = packet => (packet.instructions === writer(false, null, true) ? STORY : storyReply(packet));
  const opened = [];
  vs.env.openExternal = async u => { opened.push(u); };
  t.after(() => { delete vs.env.openExternal; });
  return { ...p, opened, runs: () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []) };
}
const askTopic = (p, over = {}) => p.r.handleWalkthrough({ action: 'explore', question: 'how did ariane 5 fail?', format: 'story', research: true, ...over });

test('a researched story about a topic that is not in the code is told from the notes, with the real lines they point at and the sources that were seen', async t => {
  const p = await researchHost(t), { r } = p;
  await askTopic(p);
  const [run] = p.runs(), sent = sentWith(writer(false, null, true));
  assert.deepEqual([run.agent, run.cwd], [true, fs.realpathSync(p.root)]);
  assert.match(run.stdin, /how did ariane 5 fail/);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].research.sources.map(s => s.title), ['Report']);
  assert.deepEqual(sent[0].evidence.map(e => e.rel), ['b.js']); // never the secret file
  const { view } = r.wt.project();
  assert.deepEqual([view.story, view.sources, view.unresearched], [true, [{ title: 'Report', site: 'esa.int' }], undefined]);
  await r.handleWalkthrough({ action: 'openWebSource', index: 0 });
  for (const index of [1, -1, '0', 'sources']) await r.handleWalkthrough({ action: 'openWebSource', index });
  assert.equal(p.opened.length, 1);
  const tab = h.panels[0];
  tab.say({ type: 'ready' });
  assert.ok(got(tab, 'status').some(m => m.text === 'Searching the web: ariane'), JSON.stringify(got(tab, 'status')));
});

test('when research fails a question about a change is still told from its code, and says so; a topic with nothing else says why not', async t => {
  const p = await researchHost(t, { fail: true }), { r } = p;
  await askStory(p, { research: true });
  assert.equal(r.wt.project().view.story, true);
  assert.match(r.wt.project().view.unresearched, /usage limit/);
  assert.equal(sentWith(writer(false)).length, 1);
  h.packets.length = 0;
  await askTopic(p);
  assert.match(JSON.stringify(r.wt.project().view), /usage limit/);
  assert.deepEqual(h.packets, []);
});

test('research is only what the page asks for by name, and only a coding agent does it', async t => {
  const p = await researchHost(t);
  await askStory(p, { research: 'yes' });
  assert.deepEqual(p.runs().filter(x => x.agent), []);
  const q = await researchHost(t, { chain: ['editor'] });
  await askTopic(q);
  assert.match(JSON.stringify(q.r.wt.project().view), /Research needs Antigravity, Codex or Claude Code/);
  assert.deepEqual(h.packets, []);
});

test('the page can open only code that is evidence, and set only known speeds', async t => {
  const p = await told(), { r, tab } = p, { getConfiguration, openTextDocument } = vs.workspace, updates = [];
  t.after(() => Object.assign(vs.workspace, { getConfiguration, openTextDocument }));
  vs.workspace.openTextDocument = async u => p.doc(path.relative(p.root, u.fsPath));
  vs.workspace.getConfiguration = () => ({ ...getConfiguration(), update: async (k, v) => { updates.push([k, v]); } });
  tab.say({ type: 'open', ref: 'nope', startLine: 1, endLine: 2, rel: 'b.js', path: '/etc/hosts' });
  tab.say({ type: 'open', ref: r.draftRequest.request.evidence[0].id, startLine: 1, endLine: 999 });
  await until(() => h.shown.length);
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].u.uri.fsPath, path.join(p.root, 'a.js'));
  for (const rate of [7, '2', -1, 1.5]) tab.say({ type: 'rate', rate });
  await until(() => updates.length);
  assert.deepEqual(updates, [['voice.speed', 1.5]]);
});

test('a change of voice settings reaches the open story', async () => {
  const { r, tab } = await told();
  r.cfg = (key, fallback) => (key === 'voice.speed' ? 2 : fallback);
  await r.storyVoice();
  const last = got(tab, 'voice').at(-1);
  assert.deepEqual([last.voice.rate, last.voice.on, last.fresh], [2, false, false]);
});

test('an attached result is listed by a short name and profiled for the writer without its path, and can be removed', async () => {
  const p = await storyHost(), { r } = p, dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-results-'))), file = path.join(dir, 'run.csv');
  fs.writeFileSync(file, 'step,equity\n1,100\n2,90\n');
  await r.addResults([uri(file)]);
  assert.deepEqual(r.wt.project().attachments, [`${path.basename(dir)}/run.csv`]);
  await askStory(p);
  const [packet] = sentWith(writer(false));
  assert.deepEqual(packet.results.datasets.map(d => [d.name, d.rowCount]), [['run.csv', 2]]);
  assert.ok(!JSON.stringify(packet).includes(dir));
  assert.deepEqual(r.wt.project().view.resultsRead, ['run.csv']);
  await r.handleWalkthrough({ action: 'removeResult', index: 0 });
  assert.deepEqual(r.wt.project().attachments, []);
});

test('code on a page is pinned in the real file, and the story can be finished, opened again and deleted', async t => {
  const p = await told(), { r, tab } = p, { openTextDocument } = vs.workspace, warn = vs.window.showWarningMessage;
  t.after(() => { vs.workspace.openTextDocument = openTextDocument; vs.window.showWarningMessage = warn; vs.window.tabGroups.all = undefined; });
  vs.workspace.openTextDocument = async u => p.doc(path.relative(p.root, u.fsPath));
  vs.window.tabGroups.all = [];
  const e = r.draftRequest.request.evidence.find(x => x.side !== 'old'), from = h.threads.length;
  tab.say({ type: 'code', scene: 'p1', beat: 0, cards: [{ ref: e.id, startLine: e.startLine, endLine: e.startLine }] });
  await until(() => got(tab, 'pin').length);
  assert.match(got(tab, 'pin')[0].label, /^a\.js:\d+$/);
  const [thread] = h.threads.slice(from);
  assert.equal(thread.uri.fsPath, path.join(p.root, 'a.js'));
  assert.equal(thread.comments[0].body, 'beat 1');
  assert.deepEqual(thread.comments[1].body.isTrusted.enabledCommands, ['agentReview.hearPin']);
  assert.equal(h.shown.length, 0); // nothing is opened over what the reader has
  assert.equal(r.wt.project().view.pins.length, 1);
  // The words move with their code, and go when it changes.
  const [pin] = r.story.pins, text = p.doc('a.js').getText().split('\n'), shows = lines => r.paintPins({ document: { uri: thread.uri, lineCount: lines.length, lineAt: i => ({ text: lines[i] }) }, setDecorations() {} });
  shows(['// one', '// two', ...text]);
  assert.equal(thread.range.start.line, pin.start + 1);
  shows(text.map((l, i) => (i === pin.start - 1 ? `${l} // new` : l)));
  assert.equal(thread.disposed, true);
  shows(text);
  assert.equal(h.threads.at(-1).disposed, false);
  // A save that fails does not stop the next one.
  Object.defineProperty(r, 'shelf', { configurable: true, get: () => ({ save: async () => { throw new Error('disk full'); } }) });
  await assert.rejects(r.saveStory(r.story), /disk full/);
  delete r.shelf;
  await r.saveStory(r.story);
  await until(() => r.wt.project().saved.length === 1);
  const [{ id, title }] = r.wt.project().saved, calls = h.packets.length;
  assert.equal(title, 'Why five tries');

  await r.handleWalkthrough({ action: 'resumeReview', end: true });
  assert.equal(r.story, null);
  assert.equal(thread.disposed, true);
  await r.handleWalkthrough({ action: 'openSaved', id });
  const again = h.panels.at(-1);
  again.say({ type: 'ready' });
  assert.notEqual(again, tab);
  assert.equal(got(again, 'story')[0].story.title, 'Why five tries');
  assert.equal(got(again, 'page').length, 5);
  assert.equal(h.packets.length, calls);
  assert.equal(h.threads.at(-1).disposed, false);
  assert.equal(r.pinned.size, 1);

  vs.window.showWarningMessage = async () => undefined;
  await r.handleWalkthrough({ action: 'deleteSaved', id });
  assert.equal(r.wt.project().saved.length, 1);
  vs.window.showWarningMessage = async () => 'Delete';
  await r.handleWalkthrough({ action: 'deleteSaved', id });
  r.closeStory();
  await new Promise(done => setTimeout(done, 700));
  assert.deepEqual([r.wt.project().saved, await r.shelf.list()], [[], []]);
});

test('2.1: editing code aborts a tour being written and posts stale once, while a story outlives the edit', async () => {
  const p = await project(), { r } = p;
  let resolveTour;
  h.reply = () => new Promise(res => { resolveTour = res; });
  const target = { targetId: 't1', kind: 'selection', root: p.root, rel: 'a.js', side: 'new', label: 'a.js:1-3', startLine: 1, endLine: 3, start: { line: 0, character: 0 }, end: { line: 2, character: 1 }, selectedText: src('a', 5).trimEnd() };
  r.enterExplore({ fresh: true, target });
  const tourAsk = r.handleWalkthrough({ action: 'explore', question: 'what is this?' });
  await until(() => h.packets.length === 1);
  const wtPosts = () => h.posts.filter(m => m.kind === 'walkthrough');
  const before = wtPosts().length;
  const ac = r.genAbort;
  assert.ok(ac);

  // First edit aborts the tour and posts stale once; second edit while already stale does not repost.
  try {
    r.envChanged({ kind: 'buffer', root: p.root, rel: 'a.js', version: 2 });
    assert.equal(ac.signal.aborted, true);
    assert.equal(r.genAbort, null);
    assert.equal(wtPosts().length, before + 1);
    assert.equal(wtPosts().at(-1).status, 'stale');
    r.envChanged({ kind: 'buffer', root: p.root, rel: 'a.js', version: 3 });
    assert.equal(wtPosts().length, before + 1);
  } finally { resolveTour(ANSWER); }
  await tourAsk;
  assert.equal(wtPosts().at(-1).status, 'stale');

  // Story outlives an edit made while it is being written: waiting card stays up and story finishes.
  let resolveStory;
  h.reply = packet => packet.instructions === writer(false) ? new Promise(res => { resolveStory = res; }) : `<p>page ${packet.page}</p>`;
  const storyAsk = askStory(p);
  await until(() => resolveStory);
  try {
    assert.equal(r.wt.status, 'waiting');
    r.envChanged({ kind: 'buffer', root: p.root, rel: 'a.js', version: 4 });
    assert.equal(r.wt.status, 'waiting');
    assert.ok(r.genAbort && !r.genAbort.signal.aborted);
  } finally { resolveStory(STORY); }
  await storyAsk;
  assert.equal(r.wt.status, 'ready');
  assert.equal(r.wt.view.story, true);
  r.closeStory();
});

const picked = (p, selectedText, over = {}) => ({ targetId: 't1', kind: 'selection', root: p.root, rel: 'a.js', side: 'new', label: 'a.js:1-3', startLine: 1, endLine: 3, start: { line: 0, character: 0 }, end: { line: 2, character: 1 }, selectedText, ...over });

test('a selection is read again for every question: edited in place, moved, and moved among twins', async t => {
  const p = await project(), { r } = p, { openTextDocument } = vs.workspace, now = src('a', 5).trimEnd();
  t.after(() => { vs.workspace.openTextDocument = openTextDocument; });
  vs.workspace.openTextDocument = async u => p.doc(path.relative(p.root, u.fsPath));
  const sent = () => { const { evidence: [e] } = JSON.parse(h.packets.at(-1)); return [e.startLine, e.endLine, e.text]; };
  r.enterExplore({ fresh: true, target: picked(p, now) });
  await r.handleWalkthrough({ action: 'explore', question: 'what is this?' });
  assert.deepEqual(sent(), [1, 3, now]);

  p.write('a.js', src('a', 7));
  await r.handleWalkthrough({ action: 'retry' });
  assert.deepEqual(sent(), [1, 3, src('a', 7).trimEnd()]);

  // Two lines above it: the same words are found again, also by a question typed next.
  p.write('a.js', `// one\n// two\n${src('a', 7)}`);
  await r.handleWalkthrough({ action: 'explore', question: 'and why seven?' });
  assert.deepEqual(sent(), [3, 5, src('a', 7).trimEnd()]);

  // The same line stands in two functions: the nearer one is meant.
  const twin = '  return attempt < 5;';
  p.write('a.js', src('a', 5) + src('b', 5));
  r.enterExplore({ fresh: true, target: picked(p, twin, { startLine: 5, endLine: 5, start: { line: 4, character: 0 }, end: { line: 4, character: twin.length } }) });
  p.write('a.js', `// one\n${src('a', 5)}${src('b', 5)}`);
  await r.handleWalkthrough({ action: 'explore', question: 'what does this line do?' });
  assert.deepEqual(sent(), [6, 6, twin]);

  // A deleted file leaves only the words that were picked.
  fs.rmSync(path.join(p.root, 'a.js'));
  await r.handleWalkthrough({ action: 'explore', question: 'what did it do?' });
  assert.deepEqual(sent(), [6, 6, twin]);
});

test('an edit leaves the card of a finished story, and a finished answer that only read that file, where they are', async t => {
  const { r, tab, root, change } = await told();
  r.wt.target = picked({ root }, 'x');
  assert.equal(r.envChanged({ kind: 'buffer', root, rel: 'a.js', version: 2 }), false);
  assert.deepEqual([r.wt.status, r.wt.view.story], ['ready', true]);
  r.wt.target = null;
  assert.equal(tab.disposed, false);

  // The walkthrough stops in a.js, but a.js and nothing else is what an edit there can spoil.
  h.reply = ANSWER;
  await r.handleWalkthrough({ action: 'explore', question: 'explain b', cid: change('b.js').cid });
  const { status, view } = r.wt;
  assert.equal(r.envChanged({ kind: 'buffer', root, rel: 'b.js', version: 3 }), false);
  assert.deepEqual([r.wt.status, r.wt.view], [status, view]);
});

test('a question typed under an answer is still asked once its change is accepted, in both scopes', async t => {
  const { findFiles } = vs.workspace;
  t.after(() => { vs.workspace.findFiles = findFiles; });
  for (const scope of [undefined, 'project']) {
    const p = await project(), { r } = p, { cid } = p.change('a.js');
    vs.workspace.findFiles = async () => [uri(path.join(p.root, 'a.js'))];
    await r.handleWalkthrough({ action: 'explore', cid, question: 'How many attempts?' });
    r.wt.status = 'ready'; r.wt.view = { ...r.wt.view, cid, question: 'How many attempts?', sections: ANSWER.sections }; // as the tour leaves it
    await r.file('accept', p.change('a.js').uri);
    h.packets = [];
    await r.handleWalkthrough({ action: 'explore', cid, question: 'Where is attempt used?', ...(scope ? { scope } : {}) });
    assert.notEqual(r.wt.view.title, 'Change updated', scope);
    const sent = JSON.parse(h.packets[0]);
    assert.deepEqual([sent.question, sent.previous.question], ['Where is attempt used?', 'How many attempts?']);
  }
});

test('the change a question is about stays on the view while it is looked for, written and cancelled', async () => {
  const p = await project(), { r } = p, { cid } = p.change('a.js');
  let answer;
  h.reply = () => new Promise(res => { answer = res; });
  const asking = r.handleWalkthrough({ action: 'explore', question: 'explain a', cid });
  await until(() => answer);
  assert.equal(r.wt.view.cid, cid);
  await r.handleWalkthrough({ action: 'cancel' });
  answer(ANSWER); await asking;
  assert.deepEqual([r.wt.view.title, r.wt.view.cid], ['Cancelled', cid]);
});

test('2.6: returning from Ask keeps a guided review scoped to chosen files', async () => {
  const p = await project(), { r } = p;
  assert.ok(r.changes.length >= 2);
  const chosen = r.changes[0];
  r.guide = { active: true, order: [chosen.cid], cid: chosen.cid, view: null, done: false, returnStack: [], only: new Set([chosen.fileId]) };
  await r.returnToExplore();
  await r.resumeReview();
  assert.deepEqual(r.guide.order, [chosen.cid]);
  assert.deepEqual([...r.guide.only], [chosen.fileId]);
});

test('2.3 & 2.4: searching shows Looking for the code, cancel works during search and answers, retry re-asks and handles gone cid', async t => {
  const p = await project(), { r } = p;
  const origFind = vs.workspace.findFiles;
  t.after(() => { vs.workspace.findFiles = origFind; });

  // 2.4 + 2.3: Show an earlier answer, then start a search that pauses inside findFiles -> old answer is replaced at once by "Looking for the code", and cancel works while searchId is active (genAbort null).
  r.wt.status = 'ready';
  r.wt.view = { title: 'Old answer', question: 'old?', sections: ANSWER.sections };
  let finishFind;
  vs.workspace.findFiles = () => new Promise(res => { finishFind = res; });
  const searching = r.handleWalkthrough({ action: 'explore', question: 'how does retry work?' });
  await until(() => finishFind);
  assert.equal(r.genAbort, null);
  assert.equal(r.wt.status, 'waiting');
  assert.equal(r.wt.view.explanation, 'Looking for the code');
  await r.handleWalkthrough({ action: 'cancel' });
  finishFind([]);
  await searching;
  assert.equal(r.wt.view.title, 'Cancelled');
  assert.equal(r.wt.view.question, 'how does retry work?');
  assert.equal(r.wt.view.canRetry, true);
  vs.workspace.findFiles = origFind;

  // 2.3: Cancelling a story shows "Cancelled" with question and Ask again (no scope preview), and retry re-asks it.
  let resolveStory;
  h.reply = packet => packet.instructions === writer(false) ? new Promise(res => { resolveStory = res; }) : `<p>page ${packet.page}</p>`;
  const storyAsk = askStory(p);
  await until(() => resolveStory);
  await r.handleWalkthrough({ action: 'cancel' });
  resolveStory(STORY);
  await storyAsk;
  assert.equal(r.wt.view.title, 'Cancelled');
  assert.equal(r.wt.view.question, 'why five?');
  assert.equal(r.wt.view.scopePreview, undefined);
  assert.equal(r.wt.view.canRetry, true);

  // Retry succeeds with original cid + format.
  h.reply = storyReply;
  await r.handleWalkthrough({ action: 'retry' });
  assert.equal(r.wt.status, 'ready');
  assert.equal(r.wt.view.story, true);
  r.closeStory();

  // Cancelling a change tour keeps scopePreview alongside Cancelled + canRetry.
  let resolveTour;
  h.reply = () => new Promise(res => { resolveTour = res; });
  const tourAsk = r.handleWalkthrough({ action: 'explore', cid: p.change('a.js').cid, question: 'explain a?' });
  await until(() => resolveTour);
  await r.handleWalkthrough({ action: 'cancel' });
  resolveTour(ANSWER);
  await tourAsk;
  assert.equal(r.wt.view.title, 'Cancelled');
  assert.ok(r.wt.view.scopePreview, 'single-packet cancel keeps scopePreview');
  assert.equal(r.wt.view.canRetry, true);

  // Retry after the change is gone shows "Change updated" instead of doing nothing.
  await r.file('accept', p.change('a.js').uri);
  await r.handleWalkthrough({ action: 'retry' });
  assert.equal(r.wt.status, 'stale');
  assert.equal(r.wt.view.title, 'Change updated');
});

test('2.7: follow-up questions carry previous for tours, stories and whole-project, search with previous words when needed, and clear on new target or session end', async t => {
  const p = await project(), { r } = p;
  const origFind = vs.workspace.findFiles;
  t.after(() => { vs.workspace.findFiles = origFind; });
  const cidA = p.change('a.js').cid, cidB = p.change('b.js').cid;

  // 1. Tour follow-up on same change carries previous; different change drops it.
  h.reply = { ...ANSWER, sections: [{ title: 'Retries', text: 'Stops after five tries with token sk-1234567890abcdefghijklmnop.' }, { title: 'Effect', text: 'Returns false.' }] };
  await r.handleWalkthrough({ action: 'explore', cid: cidA, question: 'What happens after five tries?' });
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', cid: cidA, question: 'And before that?' });
  const followTour = JSON.parse(h.packets[0]);
  assert.equal(followTour.previous.question, 'What happens after five tries?');
  assert.match(followTour.previous.answer, /Stops after five tries/);
  assert.equal(followTour.previous.answer.includes('sk-1234567890'), false);
  assert.match(followTour.instructions, /previous/i);

  // Follow-up as a story on the same change also receives previous, and a follow-up after the story carries the story's text.
  h.packets = [];
  h.reply = packet => packet.instructions.startsWith(writer(false)) ? STORY : `<p>page ${packet.page}</p>`;
  await r.handleWalkthrough({ action: 'explore', cid: cidA, question: 'Draw that as a story', format: 'story' });
  const storyPkt = JSON.parse(h.packets[0]);
  assert.equal(storyPkt.previous.question, 'And before that?');
  assert.match(storyPkt.instructions, /previous/i);
  h.packets = [];
  h.reply = ANSWER;
  await r.handleWalkthrough({ action: 'explore', cid: cidA, question: 'What did the story mean by retries?' });
  const afterStory = JSON.parse(h.packets[0]);
  assert.equal(afterStory.previous.question, 'Draw that as a story');
  assert.match(afterStory.previous.answer, /A request fails/);

  // Different target (cidB) must NOT include previous.
  h.packets = [];
  h.reply = ANSWER;
  await r.handleWalkthrough({ action: 'explore', cid: cidB, question: 'What does b do?' });
  assert.equal('previous' in JSON.parse(h.packets[0]), false);

  // Ending the session clears previous even for the same target.
  await r.handleWalkthrough({ action: 'end' });
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', cid: cidB, question: 'Ask again after end' });
  assert.equal('previous' in JSON.parse(h.packets[0]), false);

  // Feature follow-up ("why is that?") searches again with previous question words when initial search finds nothing.
  await r.handleWalkthrough({ action: 'end' });
  vs.workspace.findFiles = async () => [p.change('a.js').uri];
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', question: 'how does attempt work?' });
  assert.equal(h.packets.length, 1);
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', question: 'why is that?' });
  assert.equal(h.packets.length, 1);
  const featFollow = JSON.parse(h.packets[0]);
  assert.equal(featFollow.previous.question, 'how does attempt work?');
  assert.ok(featFollow.evidence.length > 0, 'fallback search with previous question words found code');

  // Whole-project follow-up receives previous in round 1 (pick) and round 2 (answer).
  await r.handleWalkthrough({ action: 'end' });
  h.packets = [];
  let round = 0;
  h.reply = () => (++round % 2 === 1 ? { read: [{ file: 'a.js' }] } : ANSWER);
  await r.handleWalkthrough({ action: 'explore', scope: 'project', question: 'how does attempt work?' });
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', scope: 'project', question: 'why is that?' });
  assert.equal(h.packets.length, 2);
  for (const raw of h.packets) {
    const pkt = JSON.parse(raw);
    assert.equal(pkt.previous.question, 'how does attempt work?');
    assert.match(pkt.instructions, /previous/i);
  }
});

test('2.9d: clicking different project map nodes focuses each clicked node instead of reopening the same default view', async () => {
  const p = await project(), { r } = p;
  let shows = 0;
  const views = {
    'a.js': { focusId: 'a.js', totalNodes: 2, hasCycle: false, nodes: [{ id: 'a.js', label: 'a.js' }, { id: 'b.js', label: 'b.js' }], edges: [{ from: 'a.js', to: 'b.js', label: 'imports' }] },
    'b.js': { focusId: 'b.js', totalNodes: 2, hasCycle: false, nodes: [{ id: 'b.js', label: 'b.js' }, { id: 'c.js', label: 'c.js' }], edges: [{ from: 'b.js', to: 'c.js', label: 'imports' }] },
  };
  let loaded = false;
  r.runtime = {
    endTour() {},
    map: {
      async show() { shows++; loaded = true; },
      scopedView(id) { return loaded ? (views[id] || views['a.js']) : null; },
    },
  };
  await r.handleWalkthrough({ action: 'mapFocus' });
  assert.equal(r.wt.view.currentStopId, 'a.js');
  assert.equal(shows, 1);
  await r.handleWalkthrough({ action: 'mapFocus', nodeId: 'b.js' });
  assert.equal(r.wt.view.currentStopId, 'b.js');
  assert.deepEqual(r.wt.view.blocks[0].nodes.map(n => n.id), ['b.js', 'c.js']);
  assert.equal(shows, 1, 'focusing a node on an already-built map does not rebuild from scratch');
});

test('3.1: search, selection, and story context redact whole files before slicing while keeping real lines in the ledger', async t => {
  const pemLines = [
    'const KEY = `',
    '-----BEGIN PRIVATE KEY-----',
    ...Array.from({ length: 16 }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${i}`),
    '-----END PRIVATE KEY-----`;',
    'const afterKey = process.env.API_KEY;',
    'const keep = tokens[i + 1];',
    'function useSecret(x) { return x + 1; }',
  ];
  const pemText = pemLines.join('\n') + '\n';
  const before = pemText;
  const after = pemText.replace('return x + 1;', 'return x + 2;');
  const p = await project({ 'keyed.js': [before, after] }), { r } = p;
  const origOpen = vs.workspace.openTextDocument, origFind = vs.workspace.findFiles;
  t.after(() => { vs.workspace.openTextDocument = origOpen; vs.workspace.findFiles = origFind; });
  vs.workspace.openTextDocument = async u => {
    const text = fs.readFileSync(u.fsPath, 'utf8'), lines = text.split('\n');
    return { uri: u, version: 1, isDirty: false, lineCount: lines.length, getText: () => text, lineAt: i => ({ text: lines[i] || '' }) };
  };

  // 1. Selection from the middle of the private key (lines 5..10, partial columns).
  r.enterExplore({
    fresh: true,
    target: {
      kind: 'selection', targetId: 'sel-pem', root: p.root, rel: 'keyed.js', side: 'new',
      label: 'keyed.js:6-10', startLine: 6, endLine: 10,
      start: { line: 5, character: 4 }, end: { line: 9, character: 12 },
      selectedText: pemLines.slice(5, 10).map((l, i, a) => i === 0 ? l.slice(4) : i === a.length - 1 ? l.slice(0, 12) : l).join('\n'),
    },
  });
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', question: 'what is selected?' });
  const selPkt = JSON.parse(h.packets[0]);
  assert.equal(JSON.stringify(selPkt).includes('MIIEv'), false);
  assert.equal(selPkt.evidence[0].text.split('\n').length, 5);
  assert.match(r.draftRequest.ledger.all()[0].text, /MIIEv/);

  // 2. Partial-line selection after a secret on the same line sends only the selected code, unaltered.
  const sameLine = 'const tok = "github_pat_' + '11ABCDEFG0abcdefghij_KLMNOPqrstuvwx1234567890abcdefghijklmnop"; const API_KEY = process.env.API_KEY;\n';
  p.write('inline.js', sameLine);
  const col = sameLine.indexOf('const API_KEY');
  r.enterExplore({
    fresh: true,
    target: {
      kind: 'selection', targetId: 'sel-inline', root: p.root, rel: 'inline.js', side: 'new',
      label: 'inline.js:1', startLine: 1, endLine: 1,
      start: { line: 0, character: col }, end: { line: 0, character: sameLine.length - 1 },
      selectedText: 'const API_KEY = process.env.API_KEY;',
    },
  });
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', question: 'what is this?' });
  const inlinePkt = JSON.parse(h.packets[0]);
  assert.equal(inlinePkt.evidence[0].text, 'const API_KEY = process.env.API_KEY;');

  // 3. "This code" search around a function near a private key never leaks PEM middle lines.
  await r.handleWalkthrough({ action: 'end' });
  vs.workspace.findFiles = async () => [uri(path.join(p.root, 'keyed.js'))];
  h.packets = [];
  await r.handleWalkthrough({ action: 'explore', question: 'how does useSecret work?' });
  const searchPkt = JSON.parse(h.packets[0]);
  assert.equal(JSON.stringify(searchPkt).includes('MIIEv'), false);
  assert.match(searchPkt.evidence[0].text, /function useSecret/);

  // 4. Story context around a change near a private key never leaks PEM middle lines to writer or artist.
  await r.handleWalkthrough({ action: 'end' });
  h.packets = [];
  h.reply = packet => packet.instructions.startsWith(writer(false)) ? STORY : `<p>page ${packet.page}</p>`;
  await r.handleWalkthrough({ action: 'explore', cid: p.change('keyed.js').cid, question: 'explain useSecret', format: 'story' });
  assert.equal(JSON.stringify(h.packets).includes('MIIEv'), false);
});

test('3.2: story context around a large change stays inside MAX_EVIDENCE_LINES and MAX_EVIDENCE_BYTES, nearest to the change first', async () => {
  const { MAX_EVIDENCE_LINES, MAX_EVIDENCE_BYTES } = require('../src/walkthrough/agent');
  // Case 1: 3000-line new file (already at 400-line limit) -> no unbounded context appended.
  const bigLines = Array.from({ length: 3000 }, (_, i) => `const value${i} = compute(${i}); // generated line`);
  const p1 = await project({ 'big.js': ['', bigLines.join('\n') + '\n'] });
  h.packets = [];
  h.reply = packet => packet.instructions.startsWith(writer(false)) ? STORY : `<p>page ${packet.page}</p>`;
  await p1.r.handleWalkthrough({ action: 'explore', cid: p1.change('big.js').cid, question: 'explain big', format: 'story' });
  const pkt1 = JSON.parse(h.packets[0]);
  const totalLines1 = pkt1.evidence.reduce((n, e) => n + e.text.split('\n').length, 0);
  assert.ok(totalLines1 <= MAX_EVIDENCE_LINES, `expected <= ${MAX_EVIDENCE_LINES} lines, got ${totalLines1}`);
  assert.ok(Buffer.byteLength(JSON.stringify(pkt1.evidence), 'utf8') <= MAX_EVIDENCE_BYTES);
  assert.equal(pkt1.evidence.length, 1, 'no extra story context added when already full');

  // Case 2: 140-line change inside a 500-line file (old+new = 280 lines -> 120 lines room) -> context trimmed nearest to the change.
  const baseLines = Array.from({ length: 500 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  const nextLines = [...baseLines];
  for (let i = 200; i < 340; i++) nextLines[i] = `const line${i + 1} = ${i + 1000};`;
  const p2 = await project({ 'mid.js': [baseLines.join('\n') + '\n', nextLines.join('\n') + '\n'] });
  h.packets = [];
  h.reply = packet => packet.instructions.startsWith(writer(false)) ? STORY : `<p>page ${packet.page}</p>`;
  await p2.r.handleWalkthrough({ action: 'explore', cid: p2.change('mid.js').cid, question: 'explain mid', format: 'story' });
  const pkt2 = JSON.parse(h.packets[0]);
  const totalLines2 = pkt2.evidence.reduce((n, e) => n + e.text.split('\n').length, 0);
  assert.ok(totalLines2 <= MAX_EVIDENCE_LINES, `expected <= ${MAX_EVIDENCE_LINES} lines, got ${totalLines2}`);
  assert.ok(Buffer.byteLength(JSON.stringify(pkt2.evidence), 'utf8') <= MAX_EVIDENCE_BYTES);
  assert.equal(pkt2.evidence.length, 3, 'trimmed story context still fits');
  const ctx = pkt2.evidence[2];
  assert.ok(ctx.startLine >= 141 && ctx.endLine <= 400 && ctx.endLine - ctx.startLine + 1 <= 120);
});

test('3.7: editorCursor excludes the trailing line when a non-empty selection ends at column 0 on either modified or original side', async t => {
  const p = await project({ 'f.js': ['a\nb\nc\nd\n', 'A\nb\nC\nd\n'] }), { r } = p;
  const origActive = vs.window.activeTextEditor;
  t.after(() => { vs.window.activeTextEditor = origActive; });

  const fileUri = uri(path.join(p.root, 'f.js'));
  const modDoc = { uri: fileUri, getText: () => 'A\nb\nC\nd\n', isDirty: false };

  // Modified side: non-empty selection (0,0)-(2,0) covers only lines 0..1, not line 2.
  vs.window.activeTextEditor = { document: modDoc, selection: new Selection(0, 0, 2, 0) };
  assert.deepEqual(r.editorCursor(fileUri, modDoc), { hasFocus: true, side: 'modified', ed: vs.window.activeTextEditor, line: 2, start: 0, end: 1, isEmpty: false });

  // Non-zero end column includes line 2.
  vs.window.activeTextEditor = { document: modDoc, selection: new Selection(0, 0, 2, 1) };
  assert.equal(r.editorCursor(fileUri, modDoc).end, 2);

  // Empty selection at (2,0) stays on line 2.
  vs.window.activeTextEditor = { document: modDoc, selection: new Selection(2, 0, 2, 0) };
  assert.deepEqual([r.editorCursor(fileUri, modDoc).start, r.editorCursor(fileUri, modDoc).end], [2, 2]);

  // Original side (agent-review:): non-empty selection (0,0)-(2,0) also covers only lines 0..1.
  const origDoc = { uri: r.baseUri(fileUri), getText: () => 'a\nb\nc\nd\n', isDirty: false };
  vs.window.activeTextEditor = { document: origDoc, selection: new Selection(0, 0, 2, 0) };
  assert.deepEqual(r.editorCursor(fileUri, modDoc), { hasFocus: true, side: 'original', ed: vs.window.activeTextEditor, line: 2, start: 0, end: 1, isEmpty: false });
});

// ---- The briefing ----
const BRIEFED = { title: 'Retries stop at five', flows: [{ name: 'Retry', steps: [{ text: 'a stops later', state: 'changed', was: 'attempt < 3', now: 'attempt < 5', changes: ['c1'] }, { text: 'b stops later', state: 'changed', changes: ['c2'] }] }], rest: 'the same in c', peek: [{ change: 'c2', say: 'Longer waits' }] };
const lastState = () => h.posts.filter(m => m.groups).at(-1);

test('a finished batch is summed up once, and accepting parts of it ticks them off without asking again', async () => {
  const p = await project(), { r } = p;
  h.reply = BRIEFED; r.briefSettle = 0;
  r.sidebar.update();
  await until(() => r.brief?.status === 'ready' && lastState().brief.told);
  let b = lastState().brief;
  assert.equal(h.packets.length, 1);
  assert.deepEqual([b.title, b.total, b.fresh, b.rest.count, b.rest.text, b.provider], ['Retries stop at five', 3, 0, 1, 'the same in c', 'Fake']);
  assert.deepEqual(b.flows[0].steps.map(s => [s.text, s.now, s.count, s.places[0].where, s.done]), [['a stops later', 'attempt < 5', 1, 'a.js:2', ''], ['b stops later', undefined, 1, 'b.js:2', '']]);
  assert.deepEqual(b.peek.map(x => [x.where, x.say]), [['b.js:2', 'Longer waits']]);
  await r.file('accept', p.change('a.js').uri);
  b = lastState().brief;
  assert.deepEqual([b.told, b.total, b.flows[0].count], [true, 2, 1]);
  assert.deepEqual(b.flows[0].steps.map(s => s.done), ['accepted', '']);
  await new Promise(done => setTimeout(done, 700));
  assert.equal(h.packets.length, 1);
});
test('Accept all from the card takes only the batch that was on it', async () => {
  const p = await project(), { r } = p, seen = r.briefing().key;
  p.write('a.js', src('a', 9)); await p.t.changed(['a.js']);
  await r.act({ type: 'acceptAll', key: seen });
  assert.equal(r.changes.length, 3); assert.match(h.statuses.at(-1), /just updated/);
  await r.act({ type: 'acceptAll', key: r.briefing().key });
  assert.equal(r.changes.length, 0);
});
test('new changes are counted on the briefing, and a lot of them get a new one', async () => {
  const files = Object.fromEntries('abcdefgh'.split('').map(x => [`${x}.js`, [src(x, 3), src(x, 5)]])), p = await project(files), { r } = p;
  h.reply = BRIEFED; r.briefSettle = 0;
  await r.requestBriefing();
  p.write('h.js', src('h', 9)); await p.t.changed(['h.js']); await r.refresh();
  assert.equal(lastState().brief.fresh, 1); assert.equal(h.packets.length, 1);
  for (const x of 'fg') p.write(`${x}.js`, src(x, 9));
  await p.t.changed(['f.js', 'g.js']); await r.refresh();
  await until(() => h.packets.length === 2 && !r.briefJob);
  assert.equal(lastState().brief.fresh, 0);
});
test('a briefing that fails is not asked for again by itself, and another provider starts over', async () => {
  const p = await project(), { r } = p;
  h.reply = 'no'; r.briefSettle = 0;
  r.sidebar.update();
  await until(() => r.brief && !r.briefJob);
  const b = lastState().brief;
  assert.deepEqual([b.told, b.status, b.loading], [false, 'error', false]); assert.ok(b.message); assert.ok(b.flows.length);
  r.sidebar.update(); await new Promise(done => setTimeout(done, 700));
  assert.equal(h.packets.length, 1);
  h.reply = BRIEFED; r.resetExplanations();
  await until(() => r.brief?.status === 'ready');
});
test('a failed update keeps the old briefing and is not tried over and over', async () => {
  const p = await project(), { r } = p;
  h.reply = BRIEFED; r.briefSettle = 0;
  await r.requestBriefing();
  h.reply = 'no'; h.packets = [];
  for (const x of ['b', 'c']) p.write(`${x}.js`, src(x, 9));
  await p.t.changed(['b.js', 'c.js']); await r.refresh();
  await until(() => h.packets.length === 1 && !r.briefJob);
  await new Promise(done => setTimeout(done, 1500));
  const b = lastState().brief;
  assert.equal(h.packets.length, 1); assert.deepEqual([b.told, b.fresh], [true, 2]);
  assert.deepEqual(b.flows[0].steps.map(s => s.done), ['', 'edited since']); // b was rewritten, nobody decided it
  await r.file('reject', p.change('a.js').uri);
  h.reply = BRIEFED;
});
test('a secret file is counted apart, and a step shown twice is counted once', async () => {
  const p = await project(), { r } = p;
  h.reply = { ...BRIEFED, flows: [{ name: 'x', steps: [BRIEFED.flows[0].steps[0], { ...BRIEFED.flows[0].steps[0], text: 'again' }] }] };
  await r.requestBriefing();
  r.brief.named.delete(p.change('c.js').cid); // as briefingInput leaves out a file that is never sent
  const b = r.briefing();
  assert.equal(b.flows[0].count, 1); assert.deepEqual(b.unseen.places.map(x => x.where), ['c.js:2']); assert.deepEqual(b.rest.places.map(x => x.where), ['b.js:2']);
});
test('a rejected step says so', async () => {
  const p = await project(), { r } = p;
  h.reply = BRIEFED; await r.requestBriefing();
  await r.file('reject', p.change('b.js').uri);
  assert.deepEqual(r.briefing().flows[0].steps.map(s => s.done), ['', 'rejected']);
  await r.undo();
  assert.deepEqual(r.briefing().flows[0].steps.map(s => s.done), ['', '']);
});
test('with automatic explanations off, a briefing is written only when asked for', async () => {
  const p = await project(), { r } = p;
  r.cfg = (key, fallback) => key === 'explain.automatic' ? false : fallback;
  h.reply = BRIEFED; r.briefSettle = 0; r.sidebar.update();
  await new Promise(done => setTimeout(done, 700));
  assert.equal(h.packets.length, 0);
  await r.act({ type: 'brief' });
  assert.equal(lastState().brief.told, true);
});
test('tests run on a click only, and their result goes stale with the code', async () => {
  const p = await project({ ...FILES, 'package.json': ['{}\n', '{"scripts":{"test":"node --test"}}\n'] }), { r } = p, ran = [];
  let ended;
  Object.assign(vs, { Task: class { constructor(...a) { this.run = a[4]; } }, TaskScope: {}, TaskRevealKind: {}, ShellExecution: class { constructor(command, o) { Object.assign(this, { command }, o); } } });
  vs.tasks = { onDidEndTaskProcess: f => { ended = f; return disp; }, onDidEndTask: on, executeTask: async t => { ran.push(t); return t; } };
  const tests = () => lastState().brief.tests;
  r.sidebar.update();
  assert.deepEqual([tests().command, tests().runs, tests().status, ran.length], ['npm test', 'node --test', '', 0]);
  for (const [exitCode, status] of [[0, 'passed'], [1, 'failed']]) {
    ran.length = 0;
    const run = r.act({ type: 'runTests' });
    await until(() => ran.length); assert.deepEqual([ran[0].run.command, ran[0].run.cwd, tests().status], ['npm test', p.root, 'running']);
    await r.act({ type: 'runTests' }); assert.equal(ran.length, 1); // a second press while it runs
    await new Promise(setImmediate);
    ended({ execution: 'another task', exitCode: 9 }); ended({ execution: ran[0], exitCode });
    await run; assert.deepEqual([tests().status, tests().old], [status, false]);
  }
  p.write('a.js', src('a', 9)); await p.t.changed(['a.js']); await r.refresh();
  assert.equal(tests().old, true);
  vs.workspace.isTrusted = false; ran.length = 0;
  try { await r.act({ type: 'runTests' }); } finally { vs.workspace.isTrusted = true; }
  assert.equal(ran.length, 0);
});

// ---- Pictures in stories ----
const DEFAULT_PICTURE_MODEL = 'google/gemini-nano-banana-3';
// A project whose settings can be written, with the consent dialog answered by the test.
async function pictureHost(t, conf = {}) {
  const { r } = await project(), host = { r, conf, asked: 0, answer: undefined };
  r.cfg = (key, fallback) => conf[key] ?? fallback;
  const { getConfiguration } = vs.workspace, warn = vs.window.showWarningMessage, real = global.fetch;
  t.after(() => { vs.workspace.getConfiguration = getConfiguration; vs.window.showWarningMessage = warn; global.fetch = real; r.story = r.storyTab = null; });
  vs.workspace.getConfiguration = () => ({ get: k => conf[k], update: async (k, v) => { if (v === undefined) delete conf[k]; else conf[k] = v; } });
  vs.window.showWarningMessage = async () => { host.asked++; return host.answer; };
  return host;
}

test('picture settings: a key and consent are needed, and the key never reaches the page', async t => {
  const host = await pictureHost(t), { r, conf } = host, KEY = 'agentReview.voice.openRouterKey', secrets = r.context.secrets;
  const save = o => r.handleAi({ action: 'saveImages', enabled: true, model: '', style: 'auto', transparency: 'auto', perStory: 3, apiKey: '', ...o });

  await save();
  assert.deepEqual([host.asked, conf, r.aiNotice], [0, {}, 'Enter an OpenRouter API key first.']);
  await save({ apiKey: 'sk-or-private', style: 'comic' });
  assert.deepEqual([host.asked, conf, await secrets.get(KEY), r.aiNotice], [1, {}, undefined, 'Picture settings not changed.']);
  host.answer = 'Use pictures';
  await save({ apiKey: ' sk-or-private ', style: 'comic', perStory: 5 });
  assert.deepEqual([host.asked, conf, await secrets.get(KEY)], [2, { 'images.enabled': true, 'images.style': 'comic', 'images.perStory': 5 }, 'sk-or-private']);
  await save({ model: 'g/banana', style: 'nope', transparency: 'no', perStory: 99 });
  assert.deepEqual([host.asked, conf['images.model'], conf['images.style'], conf['images.transparency'], conf['images.perStory']], [2, 'g/banana', 'comic', undefined, 5], 'what is not allowed is ignored; asked once');
  await save();
  assert.equal('images.model' in conf, false, 'blank goes back to the default');

  const ai = await r.getAiState();
  assert.deepEqual([ai.images.enabled, ai.images.hasKey, ai.images.model], [true, true, DEFAULT_PICTURE_MODEL]);
  assert.deepEqual(ai.images.styles[0], { id: 'auto', label: 'Let the writer choose' });
  assert.doesNotMatch(JSON.stringify(ai), /sk-or-private/);

  Object.assign(conf, { 'images.style': 'toString', 'images.transparency': 7, 'images.perStory': 'lots', 'images.model': '  ' });
  assert.deepEqual(await r.imageOptions(), { apiKey: 'sk-or-private', model: DEFAULT_PICTURE_MODEL, style: 'auto', transparency: 'auto', most: 3 });
  for (const [set, used] of [[99, 8], [0, 1], [2.6, 3]]) { conf['images.perStory'] = set; assert.equal((await r.imageOptions()).most, used); }

  await r.handleAi({ action: 'clearVoiceKey' });
  assert.deepEqual([conf['images.enabled'], await secrets.get(KEY), await r.imageOptions()], [undefined, undefined, null]);
});

test('a picture that cannot be made never stops a story, and painting gives up', async t => {
  const { r, conf } = await pictureHost(t), sent = [];
  const art = { kind: 'cutout', style: 'notebook', shape: 'square', seeThrough: true, parts: [{ name: 'box', look: 'a box' }] };
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  const good = { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
  const bad = status => ({ ok: false, status, json: async () => ({ error: { message: 'No.' } }) });
  let replies = [], calls = 0;
  global.fetch = async () => { calls++; const next = replies.shift(); if (next instanceof Error) throw next; return next; };
  r.imageModels = [{ id: 'listed/so-none-is-fetched', seeThrough: false, ratios: [], formats: [] }];
  const start = () => { calls = 0; sent.length = 0; r.storyTab = { send: m => sent.push(m) }; return r.story = {}; };
  const signal = new AbortController().signal, paint = story => r.paintPicture(story, art, signal);

  assert.equal(await paint(start()), null);
  assert.equal(calls, 0, 'off: no request');
  conf['images.enabled'] = true;
  assert.equal(await paint(start()), null);
  assert.equal(calls, 0, 'no key: no request');
  await r.context.secrets.store('agentReview.voice.openRouterKey', 'sk-or-private');

  let story = start(); replies = [bad(402)];
  assert.deepEqual([await paint(story), await paint(story), calls], [null, null, 1]);
  assert.deepEqual(sent, [{ type: 'notice', text: 'OpenRouter: No. Drawing by hand instead.' }]);

  story = start(); replies = [bad(500), good, bad(500), bad(500)];
  const got = [];
  for (let i = 0; i < 5; i++) got.push(await paint(story));
  assert.deepEqual([got, calls, sent.length], [[null, png, null, null, null], 4, 1], 'a success starts the count again');

  // Switched off while the list of models is being fetched.
  const list = r.listImageModels;
  r.listImageModels = async () => { conf['images.enabled'] = false; return r.imageModels; };
  assert.deepEqual([await paint(start()), calls], [null, 0]);
  Object.assign(r, { listImageModels: list }); conf['images.enabled'] = true;

  const stop = new AbortController(); story = start(); stop.abort(); replies = [new Error('gone')];
  await assert.rejects(r.paintPicture(story, art, stop.signal), /gone/);
  assert.deepEqual([story.unpainted, sent.length], [undefined, 0]);
});

test('the pictures of one story stay under 50 cents, whatever the model costs', async t => {
  const { r } = await pictureHost(t, { 'images.enabled': true }), png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const art = { kind: 'cutout', style: 'notebook', shape: 'square', seeThrough: true, parts: [{ name: 'box', look: 'a box' }] };
  await r.context.secrets.store('agentReview.voice.openRouterKey', 'sk-or-private');
  r.imageModels = [{ id: 'listed/so-none-is-fetched', seeThrough: false, ratios: [], formats: [], sizes: [] }];
  for (const [cost, most] of [[.05, 8], [.134, 3], [.24, 2], [undefined, 3]]) {
    let calls = 0; const story = r.story = {};
    global.fetch = async () => { calls++; return { ok: true, json: async () => ({ data: [{ b64_json: png }], usage: { cost } }) }; };
    for (let i = 0; i < 8; i++) await r.paintPicture(story, art, new AbortController().signal);
    assert.equal(calls, most, `at ${cost}`);
    assert.ok(story.spent <= .5, `spent ${story.spent}`);
  }
});

test('a story is told which pictures it may ask for, never the key', async t => {
  const { r } = await storyHost(), real = global.fetch, own = r.cfg.bind(r), conf = {}, given = [];
  t.after(() => { global.fetch = real; });
  global.fetch = async () => { throw new Error('no network in tests'); };
  r.cfg = (key, fallback) => key.startsWith('images.') ? conf[key] ?? fallback : own(key, fallback);
  await r.context.secrets.store('agentReview.voice.openRouterKey', 'sk-or-private');
  const newStory = r.newStory.bind(r);
  r.newStory = (...a) => { const story = newStory(...a), begin = story.begin; story.begin = how => { given.push(how.pictures); return begin(how); }; return story; };
  await askStory({ r, change: () => r.changes[0] });
  conf['images.enabled'] = true;
  await askStory({ r, change: () => r.changes[0] });
  assert.deepEqual(given, [null, { most: 3, style: 'auto', transparency: 'auto' }]);
});

test('a story with a picture is told, saved and opened again without paying twice', async t => {
  const p = await storyHost(), { r } = p, real = global.fetch, own = r.cfg.bind(r), png = Buffer.from('89504e470d0a1a0a', 'hex'), conf = { 'images.enabled': true };
  t.after(() => { global.fetch = real; });
  let painted = 0;
  global.fetch = async url => {
    if (!String(url).endsWith('/images')) return { ok: true, json: async () => ({ data: [] }) };
    painted++;
    return { ok: true, json: async () => ({ data: [{ b64_json: png.toString('base64') }] }) };
  };
  r.cfg = (key, fallback) => key.startsWith('images.') ? conf[key] ?? fallback : own(key, fallback);
  await r.context.secrets.store('agentReview.voice.openRouterKey', 'sk-or-private');
  const script = { ...STORY, pages: STORY.pages.map((x, i) => (i ? x : { ...x, picture: { kind: 'sheet', style: 'comic', why: 'the pen cannot', parts: [{ name: 'gateway', look: 'a gate' }, { name: 'queue', look: 'a line' }] } })) };
  const isWriter = i => /\nPictures\n/.test(i), isArtist = i => i.startsWith(artist);
  h.reply = packet => isWriter(packet.instructions) ? script : isArtist(packet.instructions) ? `<script>pen.image('gateway', 0, 0, 9, 9)</script>` : ANSWER;
  await askStory(p);
  const tab = h.panels.at(-1), first = x => got(x, 'page').find(m => m.scene === 'p1');
  tab.say({ type: 'ready' });
  await until(() => first(tab));
  assert.deepEqual([painted, first(tab).pictures.length, first(tab).pictures[0].names], [1, 1, ['gateway', 'queue']]);
  assert.deepEqual(Buffer.from(first(tab).pictures[0].bytes), png);
  await until(() => got(tab, 'page').length >= 3);
  assert.ok(h.packets.every(x => !x.includes('sk-or-private')));

  await r.saveStory(r.story);
  await until(() => r.wt.project().saved.length === 1);
  const [{ id }] = r.wt.project().saved;
  await r.handleWalkthrough({ action: 'resumeReview', end: true });
  await r.handleWalkthrough({ action: 'openSaved', id });
  const again = h.panels.at(-1);
  again.say({ type: 'ready' });
  await until(() => first(again));
  assert.notEqual(again, tab);
  assert.deepEqual(Buffer.from(first(again).pictures[0].bytes), png);
  assert.equal(painted, 1);
});
