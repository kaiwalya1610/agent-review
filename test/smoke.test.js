'use strict';
// Loads the extension against a stand-in editor API: no window is opened.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

test('extension activates, announces once, and drives commands including undo/redo/selection/feedback', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))); fs.writeFileSync(path.join(root, 'a.txt'), 'a\nb\nc\nd\n');
  const ctx = {}, shown = [], cmds = {}; let clip = '', inputReply = 'keep original logic';
  const disp = { dispose() {} }, on = () => disp;
  class E { constructor() { this.event = on; } fire() {} dispose() {} }
  class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
  class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = { line: c, character: d || 0 }; this.isEmpty = a === c && (b || 0) === (d || 0); } }
  const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? '?' + this.query : ''}`; } });
  const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
  class Tab {}
  class TabDiff { constructor(o, m) { this.original = o; this.modified = m; } }
  const makeDoc = (u, text) => {
    const lines = text.split('\n');
    return { uri: u, isDirty: false, lineCount: lines.length, getText: () => text, lineAt: i => ({ text: lines[i] || '' }) };
  };
  const activeEditor = { document: makeDoc(uri(path.join(root, 'a.txt')), 'a\nb\nc\nd\n'), selection: new Selection(0, 0, 0, 0) };
  const textDocs = [activeEditor.document];
  const vs = {
    Uri, Range, Selection, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: Tab, TabInputTextDiff: TabDiff,
    FileDecoration: class {}, RelativePattern: class {}, CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
    TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 },
    MarkdownString: class { appendMarkdown() {} appendCodeblock() {} },
    env: { clipboard: { writeText: async t => { clip = t; } } },
    languages: { registerCodeLensProvider: on },
    commands: { registerCommand: (k, f) => { cmds[k] = f; return disp; }, executeCommand: async (c, k, v) => { if (c === 'setContext') ctx[k] = v; } },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTextEditorDecorationType: o => ({ o, dispose() {} }),
      registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
      setStatusBarMessage() {}, visibleTextEditors: [], activeTextEditor: activeEditor,
      tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
      onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
      showInformationMessage: async m => { shown.push(m); }, showErrorMessage: m => { throw new Error(m); },
      showWarningMessage: async m => { throw new Error(m); }, showInputBox: async () => inputReply,
    },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }], textDocuments: textDocs,
      getConfiguration: () => ({ get: k => k === 'notify' || k === 'showActionHints' ? true : k === 'autoUpgradeActiveTab' ? false : false, update: async () => {} }),
      createFileSystemWatcher: () => ({ onDidChange: on, onDidCreate: on, onDidDelete: on, dispose() {} }),
      registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
      onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on,
      onDidChangeConfiguration: on,
    },
  };
  global.__ar = {}; const load = Module._load; Module._load = (n, ...a) => n === 'vscode' ? vs : load(n, ...a);
  const subs = [];
  try {
    const r = await require('../src/extension').activate({ subscriptions: subs, storageUri: uri(root + '-store') });
    global.__ar.make = (root2, store2) => { const x = new r.constructor({ subscriptions: [], storageUri: uri(store2) }); return x; };
    global.__ar.vs = vs;
    assert.equal(ctx['agentReview.active'], false);
    assert.equal(Object.keys(cmds).length, 37);

    const t = r.folders.get(root).tracker;
    for (const v of ['a\nB\nc\nd\n', 'a\nB\nC\nd\n']) { fs.writeFileSync(path.join(root, 'a.txt'), v); await t.changed(['a.txt']); await r.refreshing; }
    assert.equal(ctx['agentReview.active'], true);
    assert.equal(ctx['agentReview.count'], 1);
    assert.equal(r.state().groups[0].files[0].edits, 2);

    await new Promise(f => setTimeout(f, 2200));
    assert.deepEqual(shown, ['An agent changed 1 file.']);

    // Reject file -> undo -> redo -> undo
    await cmds['agentReview.rejectFile'](uri(path.join(root, 'a.txt')));
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a\nb\nc\nd\n');
    assert.equal(ctx['agentReview.active'], false);
    assert.equal(ctx['agentReview.canUndo'], true);
    assert.ok(r.state().recap && r.state().recap.rejected >= 1);

    await r.act({ type: 'undo' });
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a\nB\nC\nd\n');
    assert.equal(ctx['agentReview.canRedo'], true);

    await r.act({ type: 'redo' });
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a\nb\nc\nd\n');

    await r.act({ type: 'undo' });
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a\nB\nC\nd\n');

    // Red-line cursor targeting in original (agent-review:) document must not fall back to line 0!
    fs.writeFileSync(path.join(root, 'm.txt'), 'L0\nL1\nL2\nL3\nL4\nL5\n');
    await t.userSaved('m.txt');
    fs.writeFileSync(path.join(root, 'm.txt'), 'X0\nL1\nL2\nL3\nX4\nL5\n');
    await t.changed(['m.txt']); await r.refreshing;
    const mUri = uri(path.join(root, 'm.txt'));
    const mModDoc = makeDoc(mUri, 'X0\nL1\nL2\nL3\nX4\nL5\n');
    const mOrigDoc = makeDoc(mUri.with({ scheme: 'agent-review' }), 'L0\nL1\nL2\nL3\nL4\nL5\n');
    textDocs.push(mModDoc, mOrigDoc);

    // Hunk lenses carry icons, and the change under the cursor gets coloured Accept / Reject hints.
    const lensTitles = (await r.lenses(mModDoc)).map(l => l.command.title);
    assert.ok(lensTitles.some(x => /^\$\(check\) Accept \(/.test(x)) && lensTitles.some(x => /^\$\(close\) Reject \(/.test(x)));
    const decos = new Map();
    const ed = { document: mModDoc, viewColumn: undefined, selection: new Selection(4, 0, 4, 0), setDecorations: (ty, list) => decos.set(ty, list) };
    await r.decorate(ed);
    assert.equal(decos.get(r.focused).length, 1);
    assert.equal(decos.get(r.focused)[0].range.start.line, 4);
    assert.match(decos.get(r.pills)[0].renderOptions.before.contentText, /Accept/);
    assert.match(decos.get(r.pills)[0].renderOptions.after.contentText, /Reject/);
    assert.equal(decos.get(r.pills)[0].range.start.character, 2);
    ed.selection = new Selection(2, 0, 2, 0); r.decorateFocus(ed);
    assert.equal(decos.get(r.pills).length, 0);
    vs.window.activeTextEditor = { document: mOrigDoc, selection: new Selection(4, 0, 4, 0) };
    vs.window.tabGroups.activeTabGroup.activeTab = { input: new TabDiff(mOrigDoc.uri, mUri) };
    await cmds['agentReview.rejectChange']();
    // Line 4 reverted to L4 while line 0 stayed X0!
    assert.equal(fs.readFileSync(path.join(root, 'm.txt'), 'utf8'), 'X0\nL1\nL2\nL3\nL4\nL5\n');

    // Deleted-file CodeLens renders on agent-review: original document
    fs.unlinkSync(path.join(root, 'm.txt'));
    await t.changed(['m.txt']); await r.refreshing;
    const delLenses = await r.lenses(mOrigDoc);
    assert.equal(delLenses.length, 3);
    assert.match(delLenses[0].command.title, /Accept Deletion/);
    assert.match(delLenses[1].command.title, /Restore File/);
    await cmds['agentReview.acceptFile'](mUri);

    // Reject with note + copy feedback prompt
    vs.window.tabGroups.activeTabGroup.activeTab = null;
    vs.window.activeTextEditor = activeEditor;
    await r.act({ type: 'rejectNote', id: r.state().groups[0].files[0].id });
    assert.equal(r.state().notes.length, 1);
    const prompt = await cmds['agentReview.copyFeedback']();
    assert.match(prompt, /keep original logic/);
    assert.equal(clip, prompt);

    // Undo restores a.txt, then test defer & ignore
    await r.act({ type: 'undo' });
    const id = r.state().groups[0].files[0].id;
    await r.act({ type: 'defer', id });
    assert.equal(r.state().groups[0].files[0].deferred, true);
    await r.act({ type: 'accept', id: 'made up' }); assert.equal(r.summary.length, 1);
    await r.act({ type: 'ignore', id }); assert.equal(r.summary.length, 0); assert.equal(r.state().ignored.length, 1);
    await r.act({ type: 'unignore', id }); assert.equal(r.state().ignored.length, 0);
  } finally { Module._load = load; for (const s of subs) s.dispose && s.dispose(); }
});

test('worktrees made by an agent are followed, and dropped when removed', async () => {
  const { execFileSync } = require('child_process'); const g = (c, ...a) => execFileSync('git', ['-C', c, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))), root = path.join(dir, 'p'), wt = path.join(dir, 'wt'); fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'a.txt'), 'a\n'); g(root, 'init', '-q'); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'x');
  const r = global.__ar.make(root, path.join(dir, 'store')); await r.addRoot(root, {}); assert.equal(r.folders.size, 1);
  await new Promise(f => setTimeout(f, 20)); g(root, 'worktree', 'add', '-q', '-b', 'agent', wt); fs.writeFileSync(path.join(wt, 'a.txt'), 'agent\n'); g(wt, 'commit', '-qam', 'y');
  await r.worktrees(root); await r.refresh(); assert.deepEqual(r.summary.map(f => f.label), ['worktree wt/a.txt']);
  await r.act({ type: 'reject', id: r.summary[0].id }); assert.equal(fs.readFileSync(path.join(wt, 'a.txt'), 'utf8'), 'a\n'); assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'a\n');
  await r.act({ type: 'undo' }); const store = r.folders.get(wt).tracker.storeDir; g(root, 'worktree', 'remove', '--force', wt); await r.worktrees(root);
  assert.equal(r.folders.size, 1); assert.ok(!fs.existsSync(store)); assert.match(r.state().notices.map(n => n.text).join(), /removed with 1 undecided file/);
});

test('a worktree inside the project is followed from the commit it started at', async () => {
  const { execFileSync } = require('child_process'); const g = (c, ...a) => execFileSync('git', ['-C', c, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))), root = path.join(dir, 'p'), wt = path.join(root, '.claude/worktrees/w'); fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'a.txt'), 'a\n'); g(root, 'init', '-q'); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'x');
  const store = path.join(dir, 'store'); let r = global.__ar.make(root, store); await r.addRoot(root, {}); await new Promise(f => setTimeout(f, 20));
  g(root, 'worktree', 'add', '-q', '-b', 'w', wt); fs.writeFileSync(path.join(wt, 'a.txt'), 'agent\n'); g(wt, 'commit', '-qam', 'y');
  r = global.__ar.make(root, store); await r.addRoot(root, {}); await r.refresh(); // made while the editor was closed
  assert.deepEqual(r.summary.map(f => f.label), ['worktree w/a.txt']);
  await r.folders.get(root).tracker.changed(['.claude/worktrees/w/a.txt']); assert.equal(r.folders.get(root).tracker.current.size, 0);
});

test('stores of folders that no longer exist are swept, others kept', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))), store = path.join(dir, 'store'), live = path.join(dir, 'live');
  fs.mkdirSync(live);
  const put = (id, root) => { fs.mkdirSync(path.join(store, id, 'objects'), { recursive: true }); fs.writeFileSync(path.join(store, id, 'index.json'), JSON.stringify({ root })); };
  const [gone, kept, unreadable] = ['a', 'b', 'c'].map(c => c.repeat(16));
  put(gone, path.join(dir, 'deleted-worktree')); put(kept, live);
  fs.mkdirSync(path.join(store, unreadable));
  await global.__ar.make(live, store).sweepStores();
  assert.deepEqual(fs.readdirSync(store).sort(), [kept, unreadable]);
});

test('reset review history re-baselines the project and clears undo and notes', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-'))), root = path.join(dir, 'p'), store = path.join(dir, 'store');
  fs.mkdirSync(root); fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
  const vs = global.__ar.vs, warn = vs.window.showWarningMessage; let asked = '';
  const r = global.__ar.make(root, store); await r.addRoot(root, {});
  let t = r.folders.get(root).tracker;
  fs.writeFileSync(path.join(root, 'a.txt'), 'agent\n'); await t.changed(['a.txt']); await r.refresh();
  assert.equal(r.summary.length, 1);
  try {
    vs.window.showWarningMessage = async (m, o, b) => { asked = `${m} ${o.detail}`; return undefined; };
    await r.resetHistory(); assert.equal(r.summary.length, 1); // cancelled: nothing changes
    assert.match(asked, /1 undecided file will be marked as accepted/);
    vs.window.showWarningMessage = async (m, o, b) => b;
    await r.resetHistory();
  } finally { vs.window.showWarningMessage = warn; }
  t = r.folders.get(root).tracker;
  assert.equal(r.summary.length, 0); assert.equal(t.undoStack.length, 0); assert.equal(t.notes.length, 0);
  assert.equal(await t.base('a.txt'), 'agent\n');
  assert.equal(fs.readdirSync(store).length, 1);
});
