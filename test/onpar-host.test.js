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
        const reply = h.reply;
        await new Promise(r => setTimeout(r, h.delay));
        return { text: [JSON.stringify(reply)] };
      },
    }],
  },
  LanguageModelChatMessage: { User: v => v }, CancellationTokenSource: class { cancel() {} dispose() {} },
  languages: { registerCodeLensProvider: on },
  commands: { registerCommand: (k, f) => { h.commands[k] = f; return disp; }, executeCommand: async () => {}, getCommands: async () => ['workbench.action.chat.open'] },
  window: {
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
    onDidChangeConfiguration: on, openTextDocument: async o => o,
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

let Review;
async function project(files = FILES, { git } = {}) {
  if (!Review) Review = (await activate({ subscriptions: [], storageUri: uri(fs.mkdtempSync(path.join(os.tmpdir(), 'art-op0-'))) })).constructor;
  Object.assign(h, { posts: [], statuses: [], shown: [], threads: [], packets: [], reply: ANSWER, delay: 0, clip: '' });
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
  const r = new Review(context);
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
