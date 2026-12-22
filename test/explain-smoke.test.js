'use strict';
// "Why?" end to end against a stand-in editor API: prefilling Cursor's Cmd+L chat pane, with clipboard fallback.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

function harness() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-why-')));
  const h = {
    root, cmds: {}, executed: [], availableCommands: ['workbench.action.chat.open'], throwOnChat: false, statuses: [], clip: '',
    settings: {
      notify: false, showActionHints: true, autoUpgradeActiveTab: false, openInlineDiff: false, autoNext: false,
      'explain.prompt': '', 'explain.contextLines': 5,
    },
  };
  const disp = { dispose() {} }, on = () => disp;
  class E { constructor() { this.event = on; } fire() {} dispose() {} }
  class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
  class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = { line: c, character: d || 0 }; this.isEmpty = a === c && (b || 0) === (d || 0); } }
  const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? `?${this.query}` : ''}`; } });
  h.uri = uri;
  const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
  h.vs = {
    Uri, Range, Selection, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
    FileDecoration: class {}, RelativePattern: class {}, CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
    TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 }, ProgressLocation: { Notification: 15, Window: 10 }, ViewColumn: { Beside: -2 },
    MarkdownString: class { constructor(v = '') { this.value = v; } appendMarkdown(s) { this.value += s; } appendCodeblock(s) { this.value += s; } },
    env: { appName: 'Cursor', clipboard: { writeText: async t => { h.clip = t; }, readText: async () => h.clip } },
    languages: { registerCodeLensProvider: on },
    commands: {
      registerCommand: (k, f) => { h.cmds[k] = f; return disp; },
      getCommands: async () => h.availableCommands,
      executeCommand: async (id, arg) => {
        h.executed.push({ id, arg });
        if (id === 'workbench.action.chat.open' && h.throwOnChat) throw new Error('chat unavailable');
      },
    },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTextEditorDecorationType: o => ({ o, dispose() {} }),
      registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
      setStatusBarMessage: m => { h.statuses.push(m); }, visibleTextEditors: [], activeTextEditor: undefined,
      tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
      onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
      showInformationMessage: async () => {},
      showErrorMessage: m => { throw new Error(m); },
      showWarningMessage: async () => {},
      showInputBox: async () => '',
      showTextDocument: async () => {},
    },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }], textDocuments: [],
      getConfiguration: () => ({ get: k => h.settings[k], update: async () => {} }),
      createFileSystemWatcher: () => ({ onDidChange: on, onDidCreate: on, onDidDelete: on, dispose() {} }),
      registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
      onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on,
      onDidChangeConfiguration: on, openTextDocument: async o => o,
    },
  };
  return h;
}

test('Why? opens Cursor chat pane with predefined prompt and lines, with custom prompt and clipboard fallback', async () => {
  const h = harness(), { root, cmds } = h;
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? h.vs : load(n, ...a));
  const subs = [];
  try {
    const r = await require('../src/extension').activate({ subscriptions: subs, storageUri: h.uri(`${root}-store`) });
    const t = r.folders.get(root).tracker;
    const edit = async (rel, before, after) => {
      fs.writeFileSync(path.join(root, rel), before); await t.userSaved(rel);
      fs.writeFileSync(path.join(root, rel), after); await t.changed([rel]); await r.refreshing;
      const f = r.summary.find(x => x.path === rel);
      return { uri: h.uri(path.join(root, rel)), key: f.hunks[0].key, f };
    };

    assert.equal(Object.keys(cmds).length, 37);
    assert.ok(cmds['agentReview.explainChange']); assert.ok(cmds['agentReview.visualizeChange']);

    // Entry points: CodeLens and hover
    const a = await edit('a.py', 'def add(a, b):\n    return a - b\n', 'def add(a, b):\n    return a + b\n');
    const doc = { uri: a.uri, isDirty: false, lineCount: 3, getText: () => fs.readFileSync(a.uri.fsPath, 'utf8'), lineAt: i => ({ text: fs.readFileSync(a.uri.fsPath, 'utf8').split('\n')[i] || '' }) };
    const lens = (await r.lenses(doc)).find(l => /^\$\(sparkle\) Why\?/.test(l.command.title));
    assert.ok(lens); assert.equal(lens.command.command, 'agentReview.visualizeChange'); assert.deepEqual(lens.command.arguments, [a.uri, a.key]);
    const md = r.hunkHover(a.uri, a.f.hunks[0].key, []);
    assert.match(md.value, /\[\$\(sparkle\) Why\?\]\(command:agentReview\.visualizeChange\?/); assert.match(md.value, /\[\$\(comment-discussion\) Ask in chat\]\(command:agentReview\.explainChange\?/);
    for (const c of ['agentReview.visualizeChange', 'agentReview.explainChange']) assert.ok(md.isTrusted.enabledCommands.includes(c), c);
    // The picture is local: no chat, no clipboard, and the files stay as they were
    const before = fs.readdirSync(root).sort(); h.executed.length = 0;
    await cmds['agentReview.visualizeChange'](a.uri, a.key);
    assert.ok(h.executed.some(x => x.id === 'agentReview.sidebar.focus')); assert.ok(!h.executed.some(x => x.id === 'workbench.action.chat.open')); assert.equal(h.clip, '');
    assert.ok(h.executed.some(x => x.id === 'vscode.diff'));
    assert.deepEqual(fs.readdirSync(root).sort(), before); assert.equal(r.focusCid, r.changes.find(c => c.path === 'a.py').cid);

    // Ask in chat (explainChange) opens workbench.action.chat.open with prefilled prompt and leaves project files untouched
    const filesBefore = fs.readdirSync(root).sort();
    await cmds['agentReview.explainChange'](a.uri, a.key);
    const call = h.executed.find(x => x.id === 'workbench.action.chat.open');
    assert.ok(call);
    assert.equal(call.arg.isPartialQuery, true);
    assert.match(call.arg.query, /Do not modify any files\. Explain this change/);
    assert.match(call.arg.query, /Role in the overall changes/);
    assert.match(call.arg.query, /Dry run/);
    assert.match(call.arg.query, /File: `a\.py` \(line 2\), in `add`/);
    assert.match(call.arg.query, /return a - b/);
    assert.match(call.arg.query, /return a \+ b/);
    assert.match(call.arg.query, /def add\(a, b\):/);
    assert.deepEqual(fs.readdirSync(root).sort(), filesBefore);

    // Custom explain.prompt overrides the default header
    h.settings['explain.prompt'] = 'Explain this change in 2 bullet points.';
    h.executed.length = 0;
    await cmds['agentReview.explainChange'](a.uri, a.key);
    assert.ok(h.executed[0].arg.query.startsWith('Explain this change in 2 bullet points.\n'));
    h.settings['explain.prompt'] = '';

    // Sidebar explainHunk opens the file and prefills chat
    const aId = r.summary.find(f => f.path === 'a.py').id;
    h.executed.length = 0;
    await r.act({ type: 'explainHunk', id: aId, index: 0 });
    assert.equal(h.executed.at(-1).id, 'workbench.action.chat.open');
    assert.match(h.executed.at(-1).arg.query, /a\.py/);

    // Identical changes at different lines send the clicked hunk's line number and list other changed files
    const dup = await edit('dup.py', 'a = 1\nb1\nb2\nb3\nb4\nb5\nb6\na = 1\n', 'a = 2\nb1\nb2\nb3\nb4\nb5\nb6\na = 2\n');
    h.executed.length = 0;
    await cmds['agentReview.explainChange'](dup.uri, dup.f.hunks[1].key);
    assert.match(h.executed[0].arg.query, /File: `dup\.py` \(line 8\)/);
    assert.match(h.executed[0].arg.query, /Other changed files in this review: a\.py/);

    // Clipboard fallback when chat command is missing or throws
    h.availableCommands = [];
    h.clip = '';
    await cmds['agentReview.explainChange'](a.uri, a.key);
    assert.match(h.clip, /return a \+ b/);
    assert.ok(h.statuses.includes("Why? prompt copied — paste it into your agent's chat"));

    h.availableCommands = ['workbench.action.chat.open'];
    h.throwOnChat = true;
    h.clip = '';
    await cmds['agentReview.explainChange'](a.uri, a.key);
    assert.match(h.clip, /return a \+ b/);
    h.throwOnChat = false;

    // Deleted file shows status message
    fs.unlinkSync(path.join(root, 'a.py')); await t.changed(['a.py']); await r.refreshing;
    await cmds['agentReview.explainChange'](a.uri);
    assert.ok(h.statuses.includes('Why? works on added or changed lines'));
  } finally {
    for (const d of subs) if (d && typeof d.dispose === 'function') await d.dispose();
    Module._load = load;
  }
});
