'use strict';
// "Why?" end to end, against a stand-in editor API and a fake Cursor SDK: no window, no network.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');
const { fakeSdk } = require('./helpers/fake-cursor');
const { fakeComments } = require('./helpers/fake-comments');

function harness() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-why-')));
  const h = {
    root, cmds: {}, shown: [], warned: [], statuses: [], opened: [], clip: '', consentReply: undefined, infoReply: undefined, warnReply: undefined,
    settings: {
      notify: false, showActionHints: true, autoUpgradeActiveTab: false, openInlineDiff: false, autoNext: false,
      'explain.provider': 'cursor', 'explain.model': 'Grok 4.7', 'explain.effort': 'high', 'explain.fast': true,
      'explain.timeoutSeconds': 120, 'explain.contextLines': 30,
    },
    ws: new Map(),
  };
  const disp = { dispose() {} }, on = () => disp;
  class E { constructor() { this.event = on; } fire() {} dispose() {} }
  class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
  class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = { line: c, character: d || 0 }; this.isEmpty = a === c && (b || 0) === (d || 0); } }
  const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? `?${this.query}` : ''}`; } });
  h.uri = uri;
  const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
  const vs = fakeComments({
    Uri, Range, Selection, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
    FileDecoration: class {}, RelativePattern: class {}, CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
    TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 }, ProgressLocation: { Notification: 15, Window: 10 }, ViewColumn: { Beside: -2 },
    env: { appName: 'Cursor', clipboard: { writeText: async t => { h.clip = t; }, readText: async () => h.clip }, openExternal: async u => { h.opened.push(u); return true; } },
    languages: { registerCodeLensProvider: on },
    commands: { registerCommand: (k, f) => { h.cmds[k] = f; return disp; }, executeCommand: async () => {} },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTextEditorDecorationType: o => ({ o, dispose() {} }),
      registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
      setStatusBarMessage: m => { h.statuses.push(m); }, visibleTextEditors: [], activeTextEditor: undefined,
      tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
      onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
      showInformationMessage: async (m, o, ...b) => { h.shown.push(m); return o && o.modal ? h.consentReply : h.infoReply; },
      showErrorMessage: m => { throw new Error(m); },
      showWarningMessage: async m => { h.warned.push(m); return h.warnReply; },
      showInputBox: async () => '',
      withProgress: (o, f) => f({ report() {} }, { onCancellationRequested() { return disp; } }),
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
  });
  vs.MarkdownString = class { constructor(v = '') { this.value = v; } appendMarkdown(s) { this.value += s; } appendCodeblock(s) { this.value += s; } };
  h.vs = vs;
  h.lastThread = () => vs.created.at(-1);
  return h;
}

test('Why? explains a change inline through the Cursor SDK, with consent, cache, fallbacks and cleanup', async () => {
  const h = harness(), { root, cmds, vs } = h;
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? h.vs : load(n, ...a));
  const subs = [];
  try {
    const r = await require('../src/extension').activate({ subscriptions: subs, storageUri: h.uri(`${root}-store`), workspaceState: { get: k => h.ws.get(k), update: async (k, v) => { h.ws.set(k, v); } } });
    const t = r.folders.get(root).tracker;
    const edit = async (rel, before, after) => {
      fs.writeFileSync(path.join(root, rel), before); await t.userSaved(rel);
      fs.writeFileSync(path.join(root, rel), after); await t.changed([rel]); await r.refreshing;
      const f = r.summary.find(x => x.path === rel);
      return { uri: h.uri(path.join(root, rel)), key: f.hunks[0].key, f };
    };
    const sdk = fakeSdk({ deltas: ['### What changed\n', 'It adds.'], result: { status: 'finished', result: '### What changed\nIt adds instead of subtracting.', model: { id: 'grok-4.7' } } });
    r.sdkLoader = () => sdk;

    assert.equal(Object.keys(cmds).length, 29);
    for (const c of ['explainChange', 'explainRegenerate', 'explainCopy', 'explainPaste', 'explainClose', 'explainSignIn']) assert.ok(cmds[`agentReview.${c}`], c);

    // Entry points: CodeLens and hover
    const a = await edit('a.py', 'def add(a, b):\n    return a - b\n', 'def add(a, b):\n    return a + b\n');
    const doc = { uri: a.uri, isDirty: false, lineCount: 3, getText: () => fs.readFileSync(a.uri.fsPath, 'utf8'), lineAt: i => ({ text: fs.readFileSync(a.uri.fsPath, 'utf8').split('\n')[i] || '' }) };
    const lens = (await r.lenses(doc)).find(l => /^\$\(sparkle\) Why\?/.test(l.command.title));
    assert.ok(lens); assert.equal(lens.command.command, 'agentReview.explainChange');
    const md = r.hunkHover(a.uri, a.f.hunks[0].key, []);
    assert.match(md.value, /command:agentReview\.explainChange\?/); assert.ok(md.isTrusted.enabledCommands.includes('agentReview.explainChange'));

    // Copy-and-paste mode: prompt copied, nothing sent, then the pasted answer is cleaned and shown
    h.settings['explain.provider'] = 'clipboard';
    await cmds['agentReview.explainChange'](a.uri, a.key);
    assert.match(h.clip, /### Likely why/); assert.match(h.clip, /return a \+ b/); assert.match(h.clip, /return a - b/);
    const pasting = h.lastThread();
    assert.equal(pasting.contextValue, 'agentReview.explain.pasting'); assert.equal(sdk.created.length, 0);
    await cmds['agentReview.explainPaste'](pasting); // clipboard still holds our own prompt
    assert.ok(h.statuses.includes("Copy your agent's answer first")); assert.equal(pasting.contextValue, 'agentReview.explain.pasting');
    h.clip = '### What changed\nIt flips the sign.\n<img src=https://t.example/x>';
    await cmds['agentReview.explainPaste'](pasting);
    assert.equal(pasting.label, 'Likely why · pasted from your agent'); assert.equal(pasting.contextValue, 'agentReview.explain.ready');
    assert.match(pasting.comments[0].body.value, /It flips the sign/); assert.doesNotMatch(pasting.comments[0].body.value, /<img|t\.example/);
    h.clip = ''; await cmds['agentReview.explainCopy'](pasting); assert.match(h.clip, /It flips the sign/);

    // Cursor mode: consent once, Grok 4.7 high fast, answer inline, project untouched
    h.settings['explain.provider'] = 'cursor'; h.consentReply = 'Allow in this workspace';
    const m = await edit('m.py', 'def sub(a, b):\n    return a - b\n', 'def sub(a, b):\n    return b - a\n');
    const filesBefore = fs.readdirSync(root).sort(), pendingBefore = r.summary.length;
    await cmds['agentReview.explainChange'](m.uri, m.key);
    const th = h.lastThread();
    assert.equal(th.label, 'Likely why · inferred by Cursor (Grok 4.7 · high · fast)');
    assert.equal(th.contextValue, 'agentReview.explain.ready');
    assert.match(th.comments[0].body.value, /It adds instead of subtracting/);
    assert.equal(th.comments[0].body.isTrusted, false);
    const o = sdk.created[0];
    assert.deepEqual(o.model, { id: 'grok-4.7', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] });
    assert.equal(o.local.cwd, root); assert.equal(o.local.store.dir, path.join(`${root}-store`, 'cursor-agents'));
    assert.match(sdk.sent[0], /return b - a/);
    assert.equal(h.ws.get('agentReview.explain.consent.cursor'), true);
    assert.ok(h.shown.some(x => /can read any file your account can read on this computer/.test(x) && !/read-only in this folder/.test(x)));
    assert.deepEqual(fs.readdirSync(root).sort(), filesBefore); await r.refresh(); assert.equal(r.summary.length, pendingBefore);
    h.consentReply = undefined;
    await cmds['agentReview.explainChange'](m.uri, m.key); // cached: no consent, no second run
    assert.equal(sdk.created.length, 1);
    const rawKey = m.f.hunks[0].explainKey, savedEntry = (await r.cache()).get(rawKey);
    (await r.cache()).map.set(rawKey, { ...savedEntry, markdown: 'Hi ![i](https://e.example/p.png)' });
    await cmds['agentReview.explainChange'](m.uri, m.key);
    assert.doesNotMatch(h.lastThread().comments[0].body.value, /e\.example|!\[/);
    (await r.cache()).map.set(rawKey, savedEntry);
    await cmds['agentReview.explainRegenerate'](th); assert.equal(sdk.created.length, 2);
    await cmds['agentReview.explainClose'](th); assert.equal(th.disposed, true);

    // From the sidebar: Why on a hunk reopens the saved answer, and the list marks it
    const mId = r.summary.find(f => f.path === 'm.py').id;
    const threadsBefore = vs.created.length;
    await r.act({ type: 'explainHunk', id: mId, index: 0 });
    assert.equal(vs.created.length, threadsBefore + 1);
    assert.equal(h.lastThread().contextValue, 'agentReview.explain.ready'); assert.equal(sdk.created.length, 2);
    const mState = r.state().groups.flatMap(g => g.files).find(f => f.path === 'm.py');
    assert.equal(mState.hunks[0].explained, true);
    assert.equal(r.state().groups.flatMap(g => g.files).find(f => f.path === 'a.py').hunks[0].explained, true);
    await r.act({ type: 'explainHunk', id: 'made up', index: 0 }); await r.act({ type: 'explainHunk', id: mId, index: 9 });

    // A change that looks like a secret asks every time; declining sends nothing
    const s = await edit('s.py', 'x = 1\n', 'x = 1\napi_key = "abc"\n');
    await cmds['agentReview.explainChange'](s.uri, s.key);
    assert.match(h.warned.at(-1), /may contain a secret \(api_key\)\. Send it to Cursor anyway\?/); assert.equal(sdk.created.length, 2);
    h.warnReply = 'Send anyway'; await cmds['agentReview.explainChange'](s.uri, s.key); assert.equal(sdk.created.length, 3);
    h.warnReply = undefined;
    const sc = await edit('sc.py', 'dbPassword = "hunter2"\ny = 1\n', 'dbPassword = "hunter2"\ny = 2\n');
    const warnBefore = h.warned.length;
    await cmds['agentReview.explainChange'](sc.uri, sc.key);
    assert.equal(h.warned.length, warnBefore + 1);
    assert.match(h.warned.at(-1), /may contain a secret \(dbPassword\)\. Send it to Cursor anyway\?/);
    assert.equal(sdk.created.length, 3);

    // Stale: the change is rejected while the agent is answering -> no thread on old lines, answer kept
    sdk.script = { delay: 150, result: { status: 'finished', result: '### What changed\nLate.' } };
    const n = await edit('n.py', 'n = 1\n', 'n = 2\n');
    const nKey = n.f.hunks[0].explainKey, nThreadKey = n.f.hunks[0].threadKey;
    const running = cmds['agentReview.explainChange'](n.uri, n.key);
    await new Promise(f => setTimeout(f, 20));
    await cmds['agentReview.rejectFile'](n.uri);
    await running;
    assert.equal(r.threads.meta(nThreadKey), undefined);
    assert.ok(h.statuses.some(x => /decided before the answer arrived/.test(x)));
    assert.equal((await r.cache()).get(nKey).markdown, '### What changed\nLate.');

    // Errors show in the block
    sdk.script = { result: { status: 'error', error: { message: 'Not authenticated' } } };
    const e = await edit('e.py', 'e = 1\n', 'e = 2\n');
    await cmds['agentReview.explainChange'](e.uri, e.key);
    assert.equal(h.lastThread().contextValue, 'agentReview.explain.error'); assert.match(h.lastThread().comments[0].body.value, /Not authenticated/);

    // A hung run is stopped at the timeout
    h.settings['explain.timeoutSeconds'] = 0.05; sdk.script = { hang: true };
    const g = await edit('g.py', 'g = 1\n', 'g = 2\n');
    await cmds['agentReview.explainChange'](g.uri, g.key);
    assert.match(h.lastThread().comments[0].body.value, /took longer than/); assert.ok(sdk.cancelled >= 1);
    r.modelChoice = null; sdk.script = { hangModels: true };
    const gm = await edit('gm.py', 'gm = 1\n', 'gm = 2\n');
    await cmds['agentReview.explainChange'](gm.uri, gm.key);
    assert.match(h.lastThread().comments[0].body.value, /took longer than/);
    assert.equal(r.inflight.size, 0); assert.equal(r.running.size, 0);
    h.settings['explain.timeoutSeconds'] = 120; sdk.script = {};

    // The model the user asked for is missing -> say what exists, run nothing
    h.settings['explain.model'] = 'Grok 9'; sdk.script = {};
    const x = await edit('x.py', 'x = 1\n', 'x = 2\n');
    const made = sdk.created.length;
    await cmds['agentReview.explainChange'](x.uri, x.key);
    assert.match(h.lastThread().comments[0].body.value, /No Cursor model matches "Grok 9"\. Available: GPT-5, Grok 4\.7/);
    assert.equal(sdk.created.length, made);
    h.settings['explain.model'] = 'Grok 4.7';

    // Signed out: offer sign in or copy-and-paste
    sdk.auth = { status: 'logged-out' }; h.infoReply = 'Copy prompt instead';
    const so = await edit('so.py', 'a = 1\n', 'a = 2\n');
    await cmds['agentReview.explainChange'](so.uri, so.key);
    assert.ok(h.shown.includes('Why? uses Cursor. Sign in first.')); assert.equal(h.lastThread().contextValue, 'agentReview.explain.pasting');
    assert.equal(sdk.created.length, made);
    h.infoReply = 'Sign in'; await cmds['agentReview.explainChange'](so.uri, so.key, { regenerate: true });
    assert.equal(sdk.logins, 1); assert.ok(h.shown.includes('Signed in to Cursor'));

    // The SDK cannot load: fall back to copy-and-paste without throwing
    r.sdkLoader = () => null;
    const nl = await edit('nl.py', 'b = 1\n', 'b = 2\n');
    await cmds['agentReview.explainChange'](nl.uri, nl.key);
    assert.equal(h.lastThread().contextValue, 'agentReview.explain.pasting');
    assert.ok(h.statuses.some(x => /Cursor SDK could not load/.test(x)));
    r.sdkLoader = () => sdk;

    // Deleted files and no hunk
    fs.unlinkSync(path.join(root, 'e.py')); await t.changed(['e.py']); await r.refreshing;
    await cmds['agentReview.explainChange'](e.uri);
    assert.ok(h.statuses.includes('Why? works on added or changed lines'));

    // Close a running thread, then Why? again -> starts a new agent
    sdk.script = { hang: true };
    const cr = await edit('cr.py', 'r = 1\n', 'r = 2\n');
    const createdBefore = sdk.created.length;
    const pFirst = cmds['agentReview.explainChange'](cr.uri, cr.key);
    await new Promise(f => setTimeout(f, 20));
    cmds['agentReview.explainClose'](h.lastThread());
    const pSecond = cmds['agentReview.explainChange'](cr.uri, cr.key);
    await new Promise(f => setTimeout(f, 20));
    assert.equal(sdk.created.length, createdBefore + 2);
    cmds['agentReview.explainClose'](h.lastThread());
    await Promise.all([pFirst, pSecond]);
    sdk.script = {};

    // Two identical changes in one file get distinct threadKeys, so Why? on line 7 lands on line 7
    const dup = await edit('dup.py', 'a = 1\nb1\nb2\nb3\nb4\nb5\nb6\na = 1\n', 'a = 2\nb1\nb2\nb3\nb4\nb5\nb6\na = 2\n');
    assert.equal(dup.f.hunks.length, 2);
    assert.equal(dup.f.hunks[0].lineStart, 0);
    assert.equal(dup.f.hunks[1].lineStart, 7);
    sdk.script = { result: { status: 'finished', result: '### What changed\nUpdated a.' } };
    await cmds['agentReview.explainChange'](dup.uri, dup.f.hunks[1].key);
    assert.equal(h.lastThread().range.start.line, 7);

    // Moving change: while Why? runs, 2 lines are added above it -> thread moves to line 7
    const mvBefore = '0\n1\n2\n3\n4\nx = 1\n', mvAfter = '0\n1\n2\n3\n4\nx = 2\n';
    const mv = await edit('mv.py', mvBefore, mvAfter);
    assert.equal(mv.f.hunks[0].lineStart, 5);
    sdk.script = { delay: 120, deltas: ['### What changed\n', 'Moved.'], result: { status: 'finished', result: '### What changed\nMoved.' } };
    const mvRun = cmds['agentReview.explainChange'](mv.uri, mv.key);
    await new Promise(f => setTimeout(f, 20));
    const mvThread = h.lastThread();
    assert.equal(mvThread.range.start.line, 5);
    fs.writeFileSync(path.join(root, 'mv.py'), 'p1\np2\n' + mvAfter);
    await t.userSaved('mv.py'); await r.refresh();
    assert.equal(mvThread.range.start.line, 7);
    await mvRun;
    assert.equal(mvThread.range.start.line, 7);
    sdk.script = {};

    // Failing cache write still displays the answer thread
    const cacheTmp = `${(await r.cache()).file}.tmp`;
    fs.mkdirSync(cacheTmp, { recursive: true });
    try {
      sdk.script = { result: { status: 'finished', result: '### What changed\nShown even if save fails.' } };
      const cf = await edit('cf.py', 'k = 1\n', 'k = 2\n');
      await cmds['agentReview.explainChange'](cf.uri, cf.key);
      assert.equal(h.lastThread().contextValue, 'agentReview.explain.ready');
      assert.match(h.lastThread().comments[0].body.value, /Shown even if save fails/);
    } finally {
      fs.rmSync(cacheTmp, { recursive: true, force: true });
      sdk.script = {};
    }

    // Two at a time; the window closing stops both
    sdk.script = { hang: true };
    const h1 = await edit('h1.py', 'c = 1\n', 'c = 2\n'), h2 = await edit('h2.py', 'd = 1\n', 'd = 2\n'), h3 = await edit('h3.py', 'f = 1\n', 'f = 2\n');
    const p1 = cmds['agentReview.explainChange'](h1.uri, h1.key), p2 = cmds['agentReview.explainChange'](h2.uri, h2.key);
    await new Promise(f => setTimeout(f, 20));
    await cmds['agentReview.explainChange'](h3.uri, h3.key);
    assert.ok(h.statuses.includes('Two explanations are already running'));
    const cancelledBefore = sdk.cancelled;
    for (const d of subs) if (d && typeof d.dispose === 'function') await d.dispose();
    await Promise.all([p1, p2]);
    assert.equal(sdk.cancelled - cancelledBefore, 2); assert.equal(sdk.disposed, 1);
  } finally { Module._load = load; }
});
