'use strict';
// Change ids, insight cards, focus sync, guided review and the completion recap, against a stand-in editor API.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

const h = {
  executed: [], statuses: [], infos: [], shown: [], posts: [], clip: '', pick: items => items[0],
  settings: { notify: false, showActionHints: true, autoUpgradeActiveTab: false, openInlineDiff: false, autoNext: false, autoCleanup: true, 'explain.prompt': '', 'explain.contextLines': 5 },
};
const disp = { dispose() {} }, on = () => disp;
class E { constructor() { this.event = on; } fire() {} dispose() {} }
class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = { line: c, character: d || 0 }; this.isEmpty = a === c && (b || 0) === (d || 0); } }
const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}${this.query ? `?${this.query}` : ''}`; } });
const Uri = Object.assign(function () {}, { file: uri, parse: u => uri(u.startsWith('file:') ? u.slice(5) : u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) });
const vs = {
  Uri, Range, Selection, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
  FileDecoration: class {}, RelativePattern: class {}, CodeLens: class { constructor(r, c) { this.range = r; this.command = c; } },
  TreeItem: class {}, FileType: { Directory: 2 }, ConfigurationTarget: { Global: 1 }, QuickPickItemKind: { Separator: -1 },
  MarkdownString: class { appendMarkdown() {} appendCodeblock() {} },
  env: { clipboard: { writeText: async t => { h.clip = t; } } },
  languages: { registerCodeLensProvider: on },
  commands: { registerCommand: () => disp, executeCommand: async (id, ...args) => { h.executed.push({ id, args }); } },
  window: {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    createTextEditorDecorationType: o => ({ o, dispose() {} }),
    registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on,
    setStatusBarMessage: m => { h.statuses.push(m); }, visibleTextEditors: [], activeTextEditor: undefined,
    tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
    onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
    showInformationMessage: async (m, ...btns) => { h.infos.push(m); return h.infoPick && h.infoPick(m, btns); }, showErrorMessage: m => { throw new Error(m); },
    showWarningMessage: async () => {}, showInputBox: async () => 'needs a different approach',
    showQuickPick: async (items, o) => h.pick(items, o), showTextDocument: async (u, o) => { h.shown.push({ u, o }); },
  },
  workspace: {
    workspaceFolders: [], textDocuments: [],
    getConfiguration: () => ({ get: k => h.settings[k], update: async () => {} }),
    createFileSystemWatcher: () => ({ onDidChange: on, onDidCreate: on, onDidDelete: on, dispose() {} }),
    registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
    onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on,
    onDidChangeConfiguration: on, openTextDocument: async o => o,
  },
};
const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? vs : load(n, ...a));
const { activate } = require('../src/extension');
test.after(() => { Module._load = load; });

let Review;
// A fresh project with a sidebar that records what it is sent.
async function fresh() {
  if (!Review) Review = (await activate({ subscriptions: [], storageUri: uri(fs.mkdtempSync(path.join(os.tmpdir(), 'art-g0-'))) })).constructor;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-guided-'))), root = path.join(dir, 'p');
  fs.mkdirSync(root);
  const r = new Review({ subscriptions: [], storageUri: uri(path.join(dir, 'store')) });
  r.sidebar.view = { visible: true, webview: { postMessage: m => { h.posts.push(m); return true; } } };
  await r.addRoot(root, {});
  Object.assign(h, { executed: [], statuses: [], infos: [], shown: [], posts: [], clip: '', pick: items => items[0] });
  const t = r.folders.get(root).tracker;
  // files: { rel: [accepted text, agent text] }
  const seed = async files => {
    for (const [rel, [before]] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), before); await t.userSaved(rel); }
    for (const [rel, [, after]] of Object.entries(files)) fs.writeFileSync(path.join(root, rel), after);
    await t.changed(Object.keys(files)); await r.refresh();
  };
  const write = async (rel, text) => { fs.writeFileSync(path.join(root, rel), text); await t.changed([rel]); await r.refresh(); };
  const editor = (rel, line) => ({ document: { uri: uri(path.join(root, rel)) }, selection: { active: { line } }, setDecorations() {} });
  const at = (rel, needle) => r.changes.find(c => c.path === rel && c.hunk.newText.includes(needle));
  const state = () => r.state();
  return { r, t, root, seed, write, editor, at, state };
}

const LIB = [
  'const retries = 3;\nfunction check(n) {\n  if (n > 10) return \'big\';\n  return \'small\';\n}\nfunction keep() {\n  return 1;\n}\nfunction other(x) {\n  return x;\n}\n',
  'const retries = 5;\nfunction check(n) {\n  if (n > 100) return \'big\';\n  return \'small\';\n}\nfunction keep() {\n  return 1;\n}\nfunction other(x) {\n  return x + 1;\n}\n',
];
const LIBTEST = ['const { check } = require(\'./lib\');\nassert.equal(check(5), \'small\');\n', 'const { check } = require(\'./lib\');\nassert.equal(check(50), \'big\');\n'];
const AJS = ['function hello(name) {\n  return greet(name);\n}\n', 'function hello(name) {\n  return greet(name) + \'!\';\n}\n'];
const project = { 'lib.js': LIB, 'lib.test.js': LIBTEST, 'a.js': AJS };
const walk = async (r, state) => {
  const out = [];
  await r.act({ type: 'guidedStart' });
  while (!state().guide.done) { out.push(state().card.cid); await r.act({ type: 'guidedNext' }); assert.ok(out.length < 50); }
  return out;
};

test('every pending change is reachable through guided next, flagged ones first', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  assert.equal(r.changes.length, 5);
  const flagged = r.changes.filter(c => c.riskLevel);
  assert.equal(flagged.length, 2);
  assert.equal(new Set(flagged.map(c => c.path)).size, 1); // two flagged hunks in one file
  const order = await walk(r, state);
  assert.deepEqual([...order].sort(), r.changes.map(c => c.cid).sort());
  assert.deepEqual(new Set(order.slice(0, 2)), new Set(flagged.map(c => c.cid)));
  assert.equal(state().guide.done, true); assert.equal(state().card, null); assert.equal(state().guide.active, true);
  // Next walked the whole list, so every change was looked at; going back resumes at the last one.
  assert.equal(r.seen.size, 5);
  await r.act({ type: 'guidedPrev' });
  assert.equal(state().guide.done, false); assert.equal(state().card.cid, order[4]); assert.deepEqual(state().card.position, { index: 4, total: 5 });
  await r.act({ type: 'guidedExit' });
  assert.equal(state().guide.active, false); assert.equal(state().card, null);
  assert.ok(h.executed.some(x => x.id === 'agentReview.sidebar.focus'));
});

test('a change id decides exactly that change', async () => {
  const { r, t, seed } = await fresh();
  await seed({ 'x1.txt': ['a\nOLD\nb\n', 'a\nNEW\nb\n'], 'x2.txt': ['a\nOLD\nb\n', 'a\nNEW\nb\n'] });
  const [c1, c2] = ['x1.txt', 'x2.txt'].map(p => r.changes.find(c => c.path === p));
  assert.notEqual(c1.cid, c2.cid);
  await r.act({ type: 'changeAccept', cid: c1.cid });
  assert.deepEqual(r.summary.map(f => f.path), ['x2.txt']);
  assert.equal(await t.base('x1.txt'), 'a\nNEW\nb\n'); assert.equal(await t.base('x2.txt'), 'a\nOLD\nb\n');
  assert.equal(r.buildStats().accepted, 1);

  // Two identical hunks in one file: only the one named is accepted.
  await seed({ 'dup.txt': ['OLD\nk1\nk2\nk3\nOLD\n', 'NEW\nk1\nk2\nk3\nNEW\n'] });
  const [d0, d1] = r.changes.filter(c => c.path === 'dup.txt');
  await r.act({ type: 'acceptHunk', id: d1.fileId, index: 1, cid: d1.cid });
  assert.equal(await t.base('dup.txt'), 'OLD\nk1\nk2\nk3\nNEW\n');
  assert.equal(r.changes.find(c => c.path === 'dup.txt').ann.lineStart, 0);
  // Accepting the first of two identical hunks gives the survivor the id just decided: nothing known about it carries over.
  await seed({ 'dup2.txt': ['OLD\nk1\nk2\nk3\nOLD\n', 'NEW\nk1\nk2\nk3\nNEW\n'] });
  const [e0, e1] = r.changes.filter(c => c.path === 'dup2.txt');
  r.markSeen(e0.cid); r.markSeen(e1.cid); r.checked.add(`${e0.cid}|r0`);
  await r.act({ type: 'changeAccept', cid: e0.cid });
  assert.equal(await t.base('dup2.txt'), 'NEW\nk1\nk2\nk3\nOLD\n');
  assert.equal(r.changes.find(c => c.path === 'dup2.txt').cid, e0.cid);
  assert.equal(r.seen.has(e0.cid), false); assert.equal(r.checked.size, 0);
  assert.deepEqual(r.summary.map(f => f.path).sort(), ['dup.txt', 'dup2.txt', 'x2.txt']);
});

test('a stale change id is refused and decides nothing', async () => {
  const { r, t, root, seed, write, at } = await fresh();
  await seed(project);
  const old = at('lib.js', 'n > 100'), edited = LIB[1].replace('n > 100', 'n > 1000');
  await write('lib.js', edited); // the agent edited that change after its card was shown
  assert.equal(r.byCid.has(old.cid), false);
  await r.act({ type: 'changeAccept', cid: old.cid });
  assert.ok(h.statuses.includes('That change was updated or already decided — showing the latest'));
  await r.act({ type: 'changeReject', cid: old.cid });
  assert.equal(r.buildStats().accepted + r.buildStats().rejected, 0);
  assert.equal(await t.base('lib.js'), LIB[0]); assert.equal(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), edited);
  // Same when the file watcher has not noticed the edit yet.
  const cur = at('lib.js', 'n > 1000'), later = edited.replace('n > 1000', 'n > 5000');
  fs.writeFileSync(path.join(root, 'lib.js'), later);
  await r.act({ type: 'changeAccept', cid: cur.cid });
  await r.act({ type: 'changeReject', cid: cur.cid });
  assert.equal(r.buildStats().accepted + r.buildStats().rejected, 0);
  assert.equal(await t.base('lib.js'), LIB[0]); assert.equal(fs.readFileSync(path.join(root, 'lib.js'), 'utf8'), later);
});

test('an agent edit to a seen change gives it a new id, drops the old insight and flags it updated', async () => {
  const { r, seed, write, editor, at, state } = await fresh();
  await seed(project);
  const old = at('lib.js', 'n > 100');
  r.syncFocus(editor('lib.js', old.ann.lineStart));
  assert.ok(r.seen.has(old.cid)); assert.ok(r.insights.has(old.cid));
  await write('lib.js', LIB[1].replace('n > 100', 'n > 1000'));
  const now = at('lib.js', 'n > 1000');
  assert.notEqual(now.cid, old.cid);
  assert.equal(r.insights.has(old.cid), false); assert.equal(r.seen.has(old.cid), false); assert.ok(r.insights.has(now.cid));
  assert.ok(r.updated.has(now.cid));
  const hunks = state().groups.flatMap(g => g.files).flatMap(f => f.hunks);
  assert.deepEqual(hunks.find(x => x.cid === now.cid).state, { seen: false, deferred: false, updated: true });
  assert.equal(hunks.find(x => x.cid === at('lib.js', 'x + 1').cid).state.updated, false);
});

test('opening a related change and going back keeps the guided position', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  const target = r.changes.find(c => c.symbol === 'check' && c.path === 'lib.js');
  await r.act({ type: 'guidedStart' });
  while (state().guide.cid !== target.cid) await r.act({ type: 'guidedNext' });
  const before = state(), rel = before.card.related.items[0];
  assert.ok(rel); assert.match(rel.label, /^lib\.test\.js:\d+$/); assert.equal(rel.relation, 'test'); assert.equal(before.card.canBack, false);
  await r.act({ type: 'openRelated', cid: rel.cid, from: target.cid });
  let s = state();
  assert.equal(s.card.cid, rel.cid); assert.equal(s.card.canBack, true);
  assert.equal(s.guide.cid, target.cid); assert.equal(s.guide.index, before.guide.index);
  await r.refresh(); await r.refresh(); // a refresh in between moves nothing
  s = state();
  assert.equal(s.card.cid, rel.cid); assert.equal(s.guide.cid, target.cid); assert.equal(s.guide.index, before.guide.index);
  await r.act({ type: 'back' });
  s = state();
  assert.equal(s.card.cid, target.cid); assert.equal(s.card.canBack, false); assert.equal(s.guide.index, before.guide.index);
  assert.deepEqual(s.card.position, before.card.position);
});

test('deferring a change moves it to the end of the guided review', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  await r.act({ type: 'guidedStart' });
  const first = state().guide.cid, second = r.guide.order[1];
  await r.act({ type: 'changeDefer', cid: first });
  assert.equal(state().guide.cid, second); assert.equal(r.guide.order.at(-1), first); assert.equal(state().guide.total, 5);
  assert.equal(state().groups.flatMap(g => g.files).flatMap(f => f.hunks).find(x => x.cid === first).state.deferred, true);
  const rest = [];
  while (!state().guide.done) { rest.push(state().card.cid); await r.act({ type: 'guidedNext' }); }
  assert.equal(rest.length, 5); assert.equal(rest.at(-1), first); assert.equal(rest.indexOf(first), 4);
  assert.equal(r.summary.length, 3); // deferred, never decided
  // Deciding the current change moves on to the next one.
  await r.act({ type: 'guidedPrev' });
  const cur = state().guide.cid;
  await r.act({ type: 'changeAccept', cid: cur });
  assert.equal(r.byCid.has(cur), false); assert.equal(state().guide.done, true);
});

test('state carries the pinned sidebar contract', async () => {
  const { r, seed, editor, at, state } = await fresh();
  let s = state();
  assert.deepEqual(s.totals, { files: 0, changes: 0, added: 0, removed: 0 }); assert.equal(s.recap, null); assert.equal(s.autoCleanup, true);
  await seed(project);
  s = state();
  assert.equal(s.totals.files, 3); assert.equal(s.totals.changes, 5); assert.equal(s.totals.added, 5); assert.equal(s.totals.removed, 5);
  assert.deepEqual(s.guide, { active: false, index: 0, total: 5, cid: null, done: false, resume: false });
  assert.equal(s.card, null); assert.equal(s.recap, null); assert.equal(typeof s.autoCleanup, 'boolean');
  for (const k of ['functionsModified', 'functionsAdded', 'functionsRemoved', 'conditions', 'configChanges', 'dependencyChanges', 'deletedCode']) assert.ok(Array.isArray(s.overview[k].ids) && typeof s.overview[k].count === 'number', k);
  const testCids = r.changes.filter(c => c.path === 'lib.test.js').map(c => c.cid);
  assert.deepEqual(s.overview.testFiles, { count: 1, ids: testCids });
  assert.equal(s.overview.risks.medium.count, 2); assert.deepEqual(new Set(s.overview.risks.medium.ids), new Set(r.changes.filter(c => c.riskLevel).map(c => c.cid)));
  const hunk = s.groups.flatMap(g => g.files).find(f => f.name === 'lib.js').hunks.find(x => x.risks.length);
  assert.match(hunk.cid, /^[0-9a-f]{16}:\d+$/); assert.deepEqual(hunk.state, { seen: false, deferred: false, updated: false });
  for (const k of ['level', 'label', 'line', 'category', 'trigger', 'why', 'verify']) assert.ok(k in hunk.risks[0], k);
  assert.ok(hunk.risks[0].why && hunk.risks[0].verify);

  const c = at('lib.js', 'n > 100');
  r.syncFocus(editor('lib.js', c.ann.lineStart));
  const card = state().card;
  assert.deepEqual(Object.keys(card).sort(), ['at', 'before', 'behavior', 'canBack', 'cid', 'change', 'checks', 'fileId', 'label', 'lines', 'local', 'path', 'position', 'related', 'risks', 'state', 'structural', 'symbol', 'title', 'what', 'after', 'visual', 'counts', 'code', 'why'].sort());
  assert.deepEqual(s.learning, { got: 0, total: 0, fuzzy: [] });
  assert.equal(card.cid, c.cid); assert.equal(card.fileId, c.fileId); assert.equal(card.label, 'lib.js'); assert.equal(card.symbol, 'check');
  assert.match(card.lines, /^Lines? \d+(–\d+)?$/); assert.equal(card.change, 'modified'); assert.equal(card.position, null); assert.equal(card.canBack, false);
  assert.ok(card.before.length && card.after.length); assert.match(card.behavior, /previously evaluated/);
  assert.equal(card.risks[0].key, 'r0'); assert.equal(card.risks[0].count, 1); assert.equal(card.risks[0].checked, false);
  assert.equal(card.checks[0].key, 'c0'); assert.equal(card.related.items[0].label.startsWith('lib.test.js:'), true); assert.equal(card.related.testsInDiff, true);
  assert.deepEqual(h.posts.at(-1).card.state, { seen: false, deferred: false, updated: false }); // as first shown
  assert.deepEqual(card.state, { seen: true, deferred: false, updated: false });
  await r.act({ type: 'toggleCheck', cid: c.cid, key: 'r0' });
  assert.equal(h.posts.at(-1).card.risks[0].checked, true);
  await r.act({ type: 'toggleCheck', cid: c.cid, key: 'r0' });
  assert.equal(h.posts.at(-1).card.risks[0].checked, false);
});

test('recap counts decisions and open checks, and the summary and open checks can be used', async () => {
  const { r, root, seed, state } = await fresh();
  await seed(project);
  const [f1, f2] = r.changes.filter(c => c.riskLevel);
  await walk(r, state);                                            // everything is looked at
  await r.act({ type: 'toggleCheck', cid: f1.cid, key: 'r0' });    // one prompt is ticked off
  await r.act({ type: 'changeReject', cid: f2.cid });
  assert.equal(state().recap, null);
  await r.act({ type: 'acceptAll' });
  assert.equal(r.summary.length, 0);
  const recap = state().recap;
  assert.equal(recap.rejected, 1); assert.ok(recap.accepted >= 4); assert.equal(recap.filesReviewed, 3);
  assert.equal(recap.flaggedInspected, 2); assert.equal(recap.testFilesChanged, 1); assert.equal(typeof recap.notesCount, 'number');
  assert.ok(recap.openChecks > 0); assert.equal(recap.openChecks, r.session.openChecks.length);
  for (const k of ['addedKept', 'addedReverted', 'risksCaught']) assert.equal(typeof recap[k], 'number');
  const open = r.session.openChecks.map(c => c.text);
  assert.ok(open.includes(f2.ann.risks[0].verify)); assert.ok(!open.includes(f1.ann.risks[0].verify));
  assert.ok(r.session.openChecks.every(c => Number.isInteger(c.line) && c.path === 'lib.js'));

  await r.act({ type: 'copySummary' });
  assert.match(h.clip, /Suggested checks/); assert.ok(h.clip.includes(f2.ann.risks[0].verify)); assert.match(h.clip, /not test results/);
  assert.match(h.clip, /Rejected: 1/); assert.ok(h.infos.includes('Copied review summary'));

  const n = recap.openChecks;
  await r.act({ type: 'reviewChecks' }); // opening a check is not checking it
  assert.equal(h.shown.length, 1); assert.equal(h.shown[0].u.fsPath, path.join(root, 'lib.js'));
  assert.equal(h.shown[0].o.selection.start.line, r.session.openChecks[0].line);
  assert.equal(r.session.openChecks.length, n); assert.deepEqual(h.infos.at(-1), r.session.openChecks[0].text);
  h.infoPick = () => 'Mark checked';
  await r.act({ type: 'reviewChecks' });
  h.infoPick = null;
  assert.equal(r.session.openChecks.length, n - 1);
  assert.equal(state().recap.openChecks, n - 1);

  // A new wave after an empty list starts a fresh session.
  await seed({ 'n.txt': ['x\n', 'y\n'] });
  assert.equal(r.session.files.size, 0); assert.equal(r.session.openChecks.length, 0);
});

test('cursor focus posts only a focus message; guided review keeps its position', async () => {
  const { r, seed, editor, at, state } = await fresh();
  await seed(project);
  h.posts.length = 0;
  let updates = 0; const update = r.sidebar.update.bind(r.sidebar); r.sidebar.update = () => { updates++; return update(); };
  const c1 = at('lib.js', 'n > 100'), c2 = at('lib.js', 'retries = 5');
  r.syncFocus(editor('lib.js', c1.ann.lineStart));
  assert.equal(updates, 0); assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0].kind, 'focus'); assert.equal(h.posts[0].card.cid, c1.cid);
  r.syncFocus(editor('lib.js', c1.ann.lineStart)); assert.equal(h.posts.length, 1); // same change: nothing new
  r.syncFocus(editor('lib.js', 5)); assert.equal(h.posts.length, 1);               // between changes: nothing
  r.syncFocus(editor('lib.js', c2.ann.lineStart)); assert.equal(h.posts.length, 2); assert.equal(h.posts[1].card.cid, c2.cid);
  assert.ok(r.seen.has(c1.cid) && r.seen.has(c2.cid)); assert.equal(updates, 0);
  // The debounced path used by the selection listener gets there too, without a refresh.
  r.syncFocus(editor('a.js', 1));
  h.posts.length = 0; r.onSelection(editor('lib.js', c1.ann.lineStart));
  assert.equal(h.posts.length, 0);
  await new Promise(f => setTimeout(f, 300));
  assert.equal(h.posts.length, 1); assert.equal(h.posts[0].kind, 'focus'); assert.equal(updates, 0);
  assert.equal(h.posts[0].card.cid, c1.cid);

  // Guided: the card stays on the guided change while the cursor wanders; only the guided change counts as looked at.
  await r.act({ type: 'guidedStart' });
  const guided = state().guide.cid, other = at('lib.js', 'x + 1');
  assert.equal(r.seen.has(other.cid), false);
  h.posts.length = 0;
  r.syncFocus(editor('lib.js', other.ann.lineStart));
  assert.equal(state().guide.cid, guided); assert.equal(state().card.cid, guided); assert.equal(r.seen.has(other.cid), false);
  assert.equal(h.posts.filter(m => m.kind === 'focus').length, 0);
});

test('Jump to risk cycles through risky changes one by one', async () => {
  const { r, seed } = await fresh();
  await seed(project);
  const risky = r.changes.filter(c => c.riskLevel).map(c => c.cid), got = [];
  for (let i = 0; i < 3; i++) { await r.act({ type: 'nextRisk' }); got.push(r.focusCid); }
  assert.deepEqual(new Set(got), new Set(risky)); assert.equal(got[0], got[2]); assert.notEqual(got[0], got[1]);
  assert.ok(h.posts.some(m => m.kind === 'focus' && m.card.risks.length));
});

test('More actions and the menu offer the new entries', async () => {
  const { r, seed } = await fresh();
  await seed(project);
  let labels = [];
  h.pick = items => { labels = items.map(i => i.label); return items.find(i => /Copy review summary/.test(i.label)); };
  await r.act({ type: 'moreActions' });
  for (const want of ['Undo', 'Redo', 'Copy rejection feedback for agent', 'Copy review summary', 'Show all files in one view', 'Toggle inline', 'Manage review storage', 'Accept all', 'Reject all', 'Reset review history']) assert.ok(labels.some(l => l.includes(want)), want);
  assert.match(h.clip, /# Review summary/);
  h.pick = items => { labels = items.map(i => i.label); return undefined; };
  await r.menu();
  assert.ok(labels.some(l => /Start guided review/.test(l))); assert.ok(labels.some(l => /Manage review storage/.test(l)));
});

const diffs = () => h.executed.filter(x => x.id === 'vscode.diff');
const TWINS = ['OLD\nk1\nk2\nk3\nOLD\n', 'NEW\nk1\nk2\nk3\nNEW\n'];

test('moving through changes from the sidebar never takes the keyboard from it', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  const last = () => diffs().at(-1).args[3], target = r.changes.find(c => c.symbol === 'check' && c.path === 'lib.js');
  await r.act({ type: 'guidedStart' }); assert.equal(last().preserveFocus, true);
  await r.act({ type: 'guidedNext' }); assert.equal(last().preserveFocus, true);
  await r.act({ type: 'guidedPrev' }); assert.equal(last().preserveFocus, true);
  while (state().guide.cid !== target.cid) await r.act({ type: 'guidedNext' });
  const rel = state().card.related.items[0];
  await r.act({ type: 'openRelated', cid: rel.cid, from: target.cid }); assert.equal(last().preserveFocus, true);
  await r.act({ type: 'back' }); assert.equal(last().preserveFocus, true);
  await r.act({ type: 'nextRisk' }); assert.equal(last().preserveFocus, true);
  await r.act({ type: 'guidedExit' });
  for (const type of ['openChange', 'openHunk', 'nextRisk']) { const n = diffs().length; await r.act({ type, cid: target.cid }); assert.equal(diffs().length, n + 1, type); assert.equal(last().preserveFocus, true, type); }
  // Clicking a file row is an explicit request to go there.
  const n = diffs().length; await r.act({ type: 'open', id: target.fileId });
  assert.equal(diffs().length, n + 1); assert.notEqual(last().preserveFocus, true);
});

test('a decision names where its change was; if an identical change took the id over, nothing is decided', async () => {
  const { r, t, seed } = await fresh();
  await seed({ 'dup.txt': TWINS });
  const [a, b] = r.changes.filter(c => c.path === 'dup.txt');
  assert.equal(b.cid.split(':')[0], a.cid.split(':')[0]);
  assert.deepEqual([a.hunk.newStart, b.hunk.newStart], [0, 4]);
  assert.equal(r.card(a.cid).at, 0); assert.equal(r.card(b.cid).at, 4);
  const row = r.state().groups[0].files[0].hunks; assert.deepEqual(row.map(x => x.at), [0, 4]);
  // A card that saw the second change at line 4 cannot decide the first, which now holds the id.
  await r.act({ type: 'changeAccept', cid: a.cid, at: 0 });
  assert.equal(await t.base('dup.txt'), 'NEW\nk1\nk2\nk3\nOLD\n');
  const left = r.changes.find(c => c.path === 'dup.txt');
  assert.equal(left.cid, a.cid); assert.equal(left.hunk.newStart, 4);
  await r.act({ type: 'changeAccept', cid: a.cid, at: 0 });
  assert.ok(h.statuses.includes('That change was updated or already decided — showing the latest'));
  await r.act({ type: 'rejectHunk', id: left.fileId, index: 0, cid: a.cid, at: 0 });
  await r.act({ type: 'changeNote', cid: a.cid, at: 0 });
  await r.act({ type: 'changeDefer', cid: a.cid, at: 0 });
  assert.equal(await t.base('dup.txt'), 'NEW\nk1\nk2\nk3\nOLD\n'); assert.equal(r.buildStats().accepted + r.buildStats().rejected, 1);
  assert.equal(r.deferredCids.size, 0); assert.equal(r.byCid.size, 1);
  // Its own place decides it. Without a place (an old caller) the id alone decides, as before.
  await r.act({ type: 'changeAccept', cid: a.cid, at: 4 });
  assert.equal(r.summary.length, 0); assert.equal(await t.base('dup.txt'), TWINS[1]);
  await seed({ 'dup2.txt': TWINS });
  await r.act({ type: 'changeAccept', cid: r.changes.find(c => c.path === 'dup2.txt').cid });
  assert.equal(await t.base('dup2.txt'), 'NEW\nk1\nk2\nk3\nOLD\n');
});

test('pressing accept twice on one card decides one change; the identical one beside it stays pending', async () => {
  for (const together of [false, true]) {
    const { r, t, seed } = await fresh();
    await seed({ 'dup.txt': TWINS });
    const [a] = r.changes, msg = { type: 'changeAccept', cid: a.cid, at: a.hunk.newStart };
    if (together) await Promise.all([r.act(msg), r.act(msg)]);
    else { await r.act(msg); await r.act(msg); }
    assert.equal(await t.base('dup.txt'), 'NEW\nk1\nk2\nk3\nOLD\n', `together=${together}`);
    assert.equal(r.buildStats().accepted, 1); assert.equal(r.changes.length, 1); assert.equal(r.changes[0].hunk.newStart, 4);
  }
});

test('a decision made any other way also clears what was known about the id the survivor inherits', async () => {
  const { r, seed } = await fresh();
  await seed({ 'dup.txt': TWINS });
  const [a, b] = r.changes;
  r.markSeen(a.cid); r.markSeen(b.cid); r.checked.add(`${a.cid}|r0`); r.deferredCids.add(a.cid);
  await r.change('accept', a.uri, a.ann.key); // as the CodeLens and Alt+Enter do
  assert.equal(r.changes.length, 1); assert.equal(r.changes[0].cid, a.cid);
  assert.equal(r.seen.size, 0); assert.equal(r.checked.size, 0); assert.equal(r.deferredCids.size, 0); assert.equal(r.changes[0].deferred, false);
  // An agent edit that leaves the number of identical changes alone keeps what was known.
  const { r: r2, seed: seed2, write } = await fresh();
  await seed2({ 'dup.txt': TWINS, 'o.txt': ['a\n', 'b\n'] });
  const c = r2.changes.find(x => x.path === 'dup.txt');
  r2.markSeen(c.cid); await write('o.txt', 'c\n');
  assert.ok(r2.seen.has(c.cid));
});

test('a guided decision leaves the walking to the guide; other decisions follow their diff', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  const was = h.settings.autoNext; h.settings.autoNext = true;
  const tabs = vs.window.tabGroups.activeTabGroup, uriOf = rel => uri(path.join(r.folders.keys().next().value, rel));
  const showDiff = rel => { tabs.activeTab = { input: Object.assign(new vs.TabInputTextDiff(), { original: uri('x').with({ scheme: 'agent-review' }), modified: uriOf(rel) }), isPreview: true }; };
  try {
    const a = r.changes.find(c => c.path === 'a.js'), tst = r.changes.find(c => c.path === 'lib.test.js');
    await r.act({ type: 'guidedStart' });
    showDiff('a.js'); h.executed.length = 0;
    await r.act({ type: 'changeAccept', cid: a.cid }); // the last change of that file: autoNext would open the next file
    assert.equal(r.byCid.has(a.cid), false);
    assert.equal(diffs().length, 1); assert.equal(diffs()[0].args[3].preserveFocus, true);
    assert.equal(state().card.cid, r.guide.cid);
    // Not guided, the same decision does follow the diff to the next file.
    await r.act({ type: 'guidedExit' });
    showDiff('lib.test.js'); h.executed.length = 0;
    await r.act({ type: 'changeAccept', cid: tst.cid });
    assert.ok(diffs().length >= 1);
  } finally { h.settings.autoNext = was; tabs.activeTab = null; }
});

test('deciding a row of a file that is not in front does not wait on the editor or close a tab', async () => {
  const { r, root, seed } = await fresh();
  await seed(project);
  const was = h.settings.autoNext; h.settings.autoNext = true;
  const tabs = vs.window.tabGroups.activeTabGroup;
  tabs.activeTab = { input: Object.assign(new vs.TabInputTextDiff(), { original: uri('x').with({ scheme: 'agent-review' }), modified: uri(path.join(root, 'a.js')) }), isPreview: true };
  let closed = 0; const close = vs.window.tabGroups.close; vs.window.tabGroups.close = async () => { closed++; return true; };
  try {
    const c = r.changes.find(x => x.path === 'lib.js' && x.hunk.newText.includes('x + 1')), t0 = Date.now();
    h.executed.length = 0;
    await r.act({ type: 'acceptHunk', id: c.fileId, index: c.hunkIndex, cid: c.cid, at: c.hunk.newStart });
    assert.equal(r.byCid.has(c.cid), false); assert.ok(Date.now() - t0 < 700, `took ${Date.now() - t0} ms`);
    assert.equal(closed, 0); assert.equal(diffs().length, 0);
  } finally { h.settings.autoNext = was; tabs.activeTab = null; vs.window.tabGroups.close = close; }
});

test('hiding the guided review keeps its place, and starting it again resumes there', async () => {
  const { r, seed, state } = await fresh();
  await seed(project);
  await r.act({ type: 'guidedStart' }); await r.act({ type: 'guidedNext' }); await r.act({ type: 'guidedNext' });
  const here = state().guide.cid, order = [...r.guide.order];
  assert.equal(order.indexOf(here), 2);
  await r.act({ type: 'guidedExit' });
  let s = state();
  assert.equal(s.guide.active, false); assert.equal(s.guide.resume, true); assert.equal(s.card, null);
  assert.deepEqual(r.guide.order, order); assert.equal(r.guide.cid, here);
  // Changes decided meanwhile do not lose the place.
  const later = order[4]; await r.act({ type: 'changeAccept', cid: later });
  assert.equal(r.guide.cid, here); assert.equal(r.guide.order.includes(later), false);
  await r.act({ type: 'guidedStart' });
  s = state();
  assert.equal(s.guide.active, true); assert.equal(s.guide.cid, here); assert.equal(s.card.cid, here); assert.equal(s.guide.index, 2); assert.equal(s.guide.resume, false);
  // When it was walked to the end, hiding it ends it, and the next start is from the top.
  while (!state().guide.done) await r.act({ type: 'guidedNext' });
  await r.act({ type: 'guidedExit' });
  assert.equal(state().guide.resume, false);
  await r.act({ type: 'guidedStart' });
  assert.equal(state().guide.cid, r.guide.order[0]); assert.equal(state().guide.index, 0); assert.equal(state().guide.done, false);
  // When nothing is left it starts empty-handed rather than resuming a ghost.
  await r.act({ type: 'guidedExit' }); await r.act({ type: 'acceptAll' });
  assert.equal(r.guide.order.length, 0); assert.equal(state().guide.resume, false);
});

test('a pending file with no hunks is a change of its own, reached by guided review and decided as a file', async () => {
  const { r, t, root, seed, state } = await fresh();
  await seed(project);
  for (const f of ['empty1.txt', 'empty2.txt']) { fs.writeFileSync(path.join(root, f), ''); await t.changed([f]); }
  await r.refresh();
  const pending = r.summary.find(f => f.path === 'empty1.txt');
  assert.equal(pending.changes, 1); assert.equal(pending.kind, 'created');
  const e1 = r.changes.find(c => c.path === 'empty1.txt'), e2 = r.changes.find(c => c.path === 'empty2.txt');
  assert.ok(e1 && e2); assert.equal(e1.whole, true); assert.deepEqual(e1.hunk, { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0, oldText: '', newText: '' });
  assert.match(e1.cid, /^[0-9a-f]{16}:0$/); assert.notEqual(e1.cid, e2.cid);
  assert.equal(r.changes.length, 7);
  const order = await walk(r, state);
  assert.ok(order.includes(e1.cid) && order.includes(e2.cid)); assert.equal(order.length, 7);
  assert.equal(r.card(e1.cid).label, 'empty1.txt'); assert.equal(r.card(e1.cid).lines, 'Line 1');
  // Decided through the card: the whole file is accepted, or rejected (and so removed).
  await r.act({ type: 'guidedExit' });
  await r.act({ type: 'changeAccept', cid: e1.cid, at: 0 });
  assert.equal(r.summary.some(f => f.path === 'empty1.txt'), false); assert.equal(fs.existsSync(path.join(root, 'empty1.txt')), true);
  assert.equal(await t.base('empty1.txt'), '');
  await r.act({ type: 'changeNote', cid: e2.cid });
  assert.equal(r.summary.some(f => f.path === 'empty2.txt'), false); assert.equal(fs.existsSync(path.join(root, 'empty2.txt')), false);
  assert.equal(r.buildStats().accepted, 1); assert.equal(r.buildStats().rejected, 1);
});

const SHIFT = {
  'lib.js': ['l0\nl1\nl2\nl3\nl4\nl5\nfunction check(n) {\n  if (n > 10) return 1;\n  return 2;\n}\n', 'ins1\nins2\nl0\nl1\nl2\nl3\nl4\nl5\nfunction check(n) {\n  if (n > 100) return 1;\n  return 2;\n}\n'],
  'lib.test.js': ['const { check } = require(\'./lib\');\n// t0\n// t1\n// t2\n// t3\nassert.equal(check(5), 1);\n', 'pre1\npre2\nconst { check } = require(\'./lib\');\n// t0\n// t1\n// t2\n// t3\nassert.equal(check(50), 1);\n'],
};

test('titles, lines, risk lines and related labels follow a change when the ones above it are rejected', async () => {
  const { r, seed, state } = await fresh();
  await seed(SHIFT);
  const threshold = r.changes.find(c => c.path === 'lib.js' && c.hunk.newText.includes('n > 100')), top = r.changes.find(c => c.path === 'lib.js' && c.hunk.newText.startsWith('ins1'));
  const assertion = r.changes.find(c => c.path === 'lib.test.js' && c.hunk.newText.includes('check(50)')), pre = r.changes.find(c => c.path === 'lib.test.js' && c.hunk.newText.startsWith('pre1'));
  assert.ok(threshold && top && assertion && pre);
  const before = r.card(threshold.cid), line0 = threshold.hunk.newStart;
  assert.equal(before.lines, `Line ${line0 + 1}`); assert.equal(before.title, `check() · Line ${line0 + 1}`);
  assert.deepEqual(before.risks.map(x => x.line), [line0]);
  const rel0 = before.related.items.find(i => i.cid === assertion.cid);
  assert.equal(rel0.label, `lib.test.js:${assertion.hunk.newStart + 1}`);
  const at0 = assertion.hunk.newStart;
  await r.act({ type: 'changeReject', cid: top.cid, at: top.hunk.newStart });
  await r.act({ type: 'changeReject', cid: pre.cid, at: pre.hunk.newStart });
  const now = r.byCid.get(threshold.cid), card = r.card(threshold.cid);
  assert.ok(now.hunk.newStart < line0); assert.equal(r.insights.has(threshold.cid), true); // same id, kept analysis
  assert.equal(card.lines, `Line ${now.hunk.newStart + 1}`); assert.equal(card.title, `check() · Line ${now.hunk.newStart + 1}`);
  assert.deepEqual(card.risks.map(x => x.line), [now.hunk.newStart]); assert.equal(card.at, now.hunk.newStart);
  assert.deepEqual(r.byCid.get(threshold.cid).ann.risks.map(x => x.line), [now.hunk.newStart]);
  const a = r.byCid.get(assertion.cid);
  assert.ok(a.hunk.newStart < at0);
  assert.equal(card.related.items.find(i => i.cid === assertion.cid).label, `lib.test.js:${a.hunk.newStart + 1}`);
  // The risk jump and the open checks use the lines as they are now.
  await r.act({ type: 'nextRisk' });
  assert.equal(h.shown.length, 0); assert.equal(diffs().at(-1).args[3].selection.start.line, now.hunk.newStart);
  await r.act({ type: 'changeAccept', cid: threshold.cid, at: now.hunk.newStart });
  assert.ok(r.session.openChecks.every(c => c.line >= 0)); // nothing recorded beyond the file
});

test('a changed test is not told that tests are missing; other code without one is', async () => {
  const { r, seed } = await fresh();
  await seed({ 'alone.test.js': ['assert.equal(1, 1);\n', 'assert.equal(2, 2);\n'], 'plain.js': ['let a = 1;\n', 'let a = 2;\n'] });
  const inDiff = p => r.card(r.changes.find(c => c.path === p).cid).related.testsInDiff;
  assert.equal(inDiff('alone.test.js'), true); assert.equal(inDiff('plain.js'), false);
});

test('related labels are remade when only the place of a change moved, not its id', async () => {
  const { r, seed } = await fresh();
  await seed(project);
  const c = r.changes.find(x => x.path === 'lib.js' && x.symbol === 'check'), tst = r.changes.find(x => x.path === 'lib.test.js');
  const label = () => r.card(c.cid).related.items.find(i => i.cid === tst.cid).label;
  assert.equal(label(), `lib.test.js:${tst.hunk.newStart + 1}`);
  r.reconcile(r.summary.map(f => ({ ...f, rawHunks: f.rawHunks.map(x => ({ ...x, newStart: x.newStart + 3, newEnd: x.newEnd + 3 })) })));
  assert.equal(r.byCid.size, 5); assert.equal(label(), `lib.test.js:${tst.hunk.newStart + 4}`);
  assert.equal(r.card(c.cid).lines, `Line ${r.byCid.get(c.cid).hunk.newStart + 1}`);
});

test('the card shows UPDATED the first time it is shown, while the list already says seen', async () => {
  const { r, seed, write, editor, at, state } = await fresh();
  await seed(project);
  const old = at('lib.js', 'n > 100');
  r.syncFocus(editor('lib.js', old.ann.lineStart));
  await write('lib.js', LIB[1].replace('n > 100', 'n > 1000'));
  const now = at('lib.js', 'n > 1000');
  assert.ok(r.updated.has(now.cid));
  await r.act({ type: 'guidedStart' });
  while (state().guide.cid !== now.cid) await r.act({ type: 'guidedNext' });
  const row = () => h.posts.filter(m => m.groups).at(-1).groups.flatMap(g => g.files).flatMap(f => f.hunks).find(x => x.cid === now.cid).state;
  assert.equal(state().card.state.updated, true);
  assert.deepEqual(row(), { seen: true, deferred: false, updated: false }); // repainted after it was marked seen
  await r.act({ type: 'guidedNext' });
  assert.equal(r.card(now.cid).state.updated, false);
});

test('"back" is dropped when the cursor moves on by itself, repeated entries are not stacked, and it is capped', async () => {
  const { r, seed, editor, at } = await fresh();
  await seed(project);
  const a = at('lib.js', 'n > 100'), b = at('lib.js', 'retries = 5');
  await r.act({ type: 'openRelated', cid: b.cid, from: a.cid }); await r.act({ type: 'openRelated', cid: b.cid, from: a.cid });
  assert.deepEqual(r.guide.returnStack, [a.cid]); assert.equal(r.card(b.cid).canBack, true);
  r.syncFocus(editor('lib.js', 7)); r.syncFocus(editor('lib.js', at('lib.js', 'x + 1').ann.lineStart));
  assert.deepEqual(r.guide.returnStack, []);
  const others = r.changes.map(c => c.cid);
  for (let i = 0; i < 30; i++) await r.act({ type: 'openRelated', cid: others[0], from: others[1 + (i % 4)] });
  assert.equal(r.guide.returnStack.length, 20);
});

test('a stale CodeLens or key press never decides an identical change or content that was not on screen', async () => {
  const { r, t, root, seed, write } = await fresh();
  await seed({ 'dup.txt': TWINS, 'new.txt': ['old\n', 'old\n'] });
  const u = r.changes[0].uri, doc = { uri: u, isDirty: false, lineCount: 5, lineAt: () => ({ text: '' }), getText: () => fs.readFileSync(u.fsPath, 'utf8') };
  const draw = async () => (await r.lenses(doc)).filter(l => l.command.command === 'agentReview.acceptChange').map(l => l.command.arguments);
  const [a, b] = await draw();
  await r.change('accept', ...a); await r.change('accept', ...a); await r.change('reject', ...a);
  assert.equal(await t.base('dup.txt'), 'NEW\nk1\nk2\nk3\nOLD\n'); assert.equal(r.buildStats().accepted + r.buildStats().rejected, 1);
  assert.ok(h.infos.some(m => /moved or is already gone/.test(m)));
  // A refused reject leaves no note behind.
  await r.rejectWithNote(...a); assert.equal(t.notes.length, 0);
  await r.change('accept', ...b); assert.equal(r.summary.length, 0); // the other lens, drawn at the same time, still works
  // Lines moved above the change since the lens was drawn: still the same change.
  await seed({ 'dup.txt': TWINS });
  const [, second] = await draw();
  await write('dup.txt', 'top\n' + TWINS[1]);
  await r.change('accept', ...second); assert.equal(await t.base('dup.txt'), 'OLD\nk1\nk2\nk3\nNEW\n');
  // A file that is all new was rewritten after its lens was drawn, or was deleted: accepting the old text accepts nothing.
  await write('made.txt', 'one\n');
  const made = uri(path.join(root, 'made.txt')), [k] = (await t.hunks('made.txt'));
  await write('made.txt', 'two\n'); await r.change('accept', made, k); assert.equal(await t.base('made.txt'), null);
  await write('made.txt', 'one\n'); await r.change('accept', made, k); assert.equal(await t.base('made.txt'), 'one\n');
  // Selected lines are line numbers: they mean nothing once the file on disk is not what the editor shows.
  await write('made.txt', 'one\nAAA\nBBB\n');
  const ed = { document: { uri: made, isDirty: false, getText: () => 'one\nAAA\nBBB\n' }, selection: new Selection(1, 0, 1, 3) };
  vs.window.activeTextEditor = ed; vs.workspace.textDocuments = [ed.document];
  try {
    fs.writeFileSync(made.fsPath, 'one\nZZZ\nAAA\nBBB\n');
    await r.selection('accept', made); assert.equal(await t.base('made.txt'), 'one\n');
    fs.writeFileSync(made.fsPath, 'one\nAAA\nBBB\n');
    await r.selection('accept', made); assert.equal(await t.base('made.txt'), 'one\nAAA\n');
  } finally { vs.window.activeTextEditor = undefined; vs.workspace.textDocuments = []; }
});

test('leaving a finished diff keeps the keyboard in the sidebar during a guided review, the last change included', async () => {
  const tabs = vs.window.tabGroups.activeTabGroup;
  const run = async (files, guided, decide) => {
    const { r, root, seed } = await fresh();
    await seed(files);
    if (guided) await r.act({ type: 'guidedStart' });
    const c = r.changes.find(x => x.path === 'a.txt');
    tabs.activeTab = { input: Object.assign(new vs.TabInputTextDiff(), { original: uri(path.join(root, 'a.txt')).with({ scheme: 'agent-review' }), modified: c.uri }), isPreview: true };
    const close = vs.window.tabGroups.close; let kept;
    vs.window.tabGroups.close = async (tab, keep) => { kept = keep; tabs.activeTab = null; return true; };
    h.shown.length = 0; h.executed.length = 0;
    try { await decide(r, c); } finally { vs.window.tabGroups.close = close; tabs.activeTab = null; }
    assert.equal(h.shown.length, 1); assert.equal(h.shown[0].u.fsPath, c.uri.fsPath); assert.equal(kept, true);
    for (const d of diffs()) assert.equal(d.args[3].preserveFocus, true); // the next file is shown without taking the keyboard
    return h.shown[0].o.preserveFocus;
  };
  const one = { 'a.txt': ['a\n', 'A\n'] }, two = { ...one, 'b.txt': ['b\n', 'B\n'] };
  const card = type => (r, c) => r.act({ type, cid: c.cid, at: c.hunk.newStart });
  const was = h.settings.autoNext;
  try {
    for (const autoNext of [false, true]) {
      h.settings.autoNext = autoNext;
      for (const type of ['changeAccept', 'changeReject', 'changeNote']) {
        assert.equal(await run(two, true, card(type)), true, `${type}, more to review`);
        assert.equal(await run(one, true, card(type)), true, `${type}, last change`);
      }
      assert.equal(await run(one, false, (r, c) => r.change('accept', c.uri, c.ann.key)), false);
    }
  } finally { h.settings.autoNext = was; }
});

test('an older decision can be undone from the history list while the latest one is blocked', async () => {
  const { r, t, root, seed, state } = await fresh();
  const read = p => fs.readFileSync(path.join(root, p), 'utf8');
  await seed({ 'a.txt': ['a\n', 'A\n'], 'b.txt': ['b\n', 'B\n'] });
  await r.act({ type: 'reject', id: r.summary.find(f => f.path === 'a.txt').id });
  for (let i = 0; i < 30; i++) { // more than a short list would show, all in one file
    await write(`B${i}\n`); await r.act({ type: 'reject', id: r.summary[0].id });
  }
  async function write(text) { fs.writeFileSync(path.join(root, 'b.txt'), text); await t.changed(['b.txt']); await r.refresh(); }
  fs.writeFileSync(path.join(root, 'b.txt'), 'changed since\n'); // blocks every decision in b.txt
  const warn = vs.window.showWarningMessage, warned = []; vs.window.showWarningMessage = async m => { warned.push(m); };
  try {
    const n = t.undoStack.length;
    await r.act({ type: 'undo' }); await r.act({ type: 'undo' });
    assert.equal(t.undoStack.length, n); assert.equal(warned.length, 2); assert.match(warned[0], /history list/);
    const old = state().history.find(x => /a\.txt/.test(x.label));
    assert.ok(old, 'the old decision is in the list');
    await r.act({ type: 'undo', id: old.id, batchId: old.id }); // what its Undo button sends
    assert.equal(read('a.txt'), 'A\n'); assert.ok(t.has('a.txt')); assert.equal(t.undoStack.length, n - 1);
    assert.equal(read('b.txt'), 'changed since\n'); assert.equal(warned.length, 2);
  } finally { vs.window.showWarningMessage = warn; }
});

test('undoing a decision below a later one in the same file is refused, not half done', async () => {
  const { t, seed } = await fresh();
  const was = 'a\nk1\nk2\nk3\nb\n', now = 'A\nk1\nk2\nk3\nB\n';
  await seed({ 'x.txt': [was, now] });
  const [a, b] = await t.hunks('x.txt');
  await t.decide('accept', [{ path: 'x.txt', key: a }]); await t.decide('accept', [{ path: 'x.txt', key: b }]);
  const r = await t.undo(t.undoStack[0].id);
  assert.equal(r.count, 0); assert.match(r.errors[0], /later decision/); assert.equal(await t.base('x.txt'), now);
  assert.equal((await t.undo()).count, 1); assert.equal((await t.undo()).count, 1);
  assert.equal(await t.base('x.txt'), was); assert.equal((await t.hunks('x.txt')).length, 2);
});

test('a batch with a later decision in one file is refused whole, and can be undone after that one', async () => {
  const { t, root, seed } = await fresh();
  const was = 'a\nk1\nk2\nk3\nb\n', now = 'A\nk1\nk2\nk3\nB\n';
  await seed({ 'x.txt': [was, now], 'y.txt': ['y\n', 'Y\n'] });
  const [a, b] = await t.hunks('x.txt');
  await t.decide('accept', [{ path: 'x.txt', key: a }, { path: 'y.txt' }]); await t.decide('accept', [{ path: 'x.txt', key: b }]);
  const r = await t.undo(t.undoStack[0].id);
  assert.equal(r.count, 0); assert.match(r.errors[0], /later decision/); assert.equal(t.undoStack.length, 2);
  assert.equal(await t.base('y.txt'), 'Y\n'); // nothing half done
  assert.equal((await t.undo()).count, 1); assert.equal((await t.undo()).count, 2);
  assert.equal(await t.base('x.txt'), was); assert.equal(await t.base('y.txt'), 'y\n');
  assert.equal((await t.redo()).count, 2); assert.equal((await t.redo()).count, 1); assert.equal(await t.base('x.txt'), now);
  assert.equal(fs.readFileSync(path.join(root, 'x.txt'), 'utf8'), now);
});

test('a batch that decided one file twice can still be undone', async () => {
  const { t, seed } = await fresh();
  const was = 'a\nk1\nk2\nk3\nb\n', now = 'A\nk1\nk2\nk3\nB\n';
  await seed({ 'x.txt': [was, now] });
  const [a, b] = await t.hunks('x.txt');
  await t.decide('accept', [{ path: 'x.txt', key: a }, { path: 'x.txt', key: b }]);
  const r = await t.undo(); assert.deepEqual(r.errors, []); assert.equal(await t.base('x.txt'), was);
});

test('decisions in a file with unsaved typing: a byte order mark, a reformatting save and the lines in a note', async () => {
  const { r, t, root, seed, write } = await fresh();
  const unsaved = (p, text, saved = text) => {
    const u = uri(path.join(root, p));
    const doc = { uri: u, isDirty: true, get lineCount() { return text.split('\n').length; }, lineAt: i => ({ text: text.split('\n')[i] || '' }), getText: () => text,
      save: async () => { text = saved; fs.writeFileSync(u.fsPath, text); doc.isDirty = false; return true; } };
    vs.workspace.textDocuments = [doc]; return doc;
  };
  const ask = vs.window.showInputBox;
  try {
    // The tracker keeps the mark, the editor hides it: the button still finds its change.
    await write('bom.txt', '﻿one\n'); await r.refresh();
    let doc = unsaved('bom.txt', 'one\n', '﻿one\n');
    const [key] = (await r.lenses(doc)).filter(l => l.command.command === 'agentReview.acceptChange').map(l => l.command.arguments[1]);
    assert.ok(key); await r.change('accept', doc.uri, key); assert.equal(await t.base('bom.txt'), '﻿one\n');
    // Saving moved the lines: the old line numbers decide nothing.
    await seed({ 'fmt.txt': ['a\n', 'a\nb\nc\n'] });
    doc = unsaved('fmt.txt', 'a\nb\nc\n', 'import\na\nb\nc\n');
    vs.window.activeTextEditor = { document: doc, selection: new Selection(2, 0, 2, 1) };
    await r.selection('accept', doc.uri); assert.doesNotMatch(await t.base('fmt.txt'), /b|c/);
    // Typing above moved the change on screen; the note still says which one it was.
    await seed({ 'note.txt': ['a\nk\nb\n', 'a\nk\nB\n'] });
    doc = unsaved('note.txt', 'typed\na\nk\nB\n');
    vs.window.activeTextEditor = { document: doc, selection: new Selection(3, 0, 3, 0) };
    vs.window.showInputBox = async () => 'why';
    await r.rejectWithNote(doc.uri); const n = t.notes.at(-1);
    assert.equal(n.note, 'why'); assert.ok(n.lineStart); assert.match(n.snippet, /B/);
    assert.equal(fs.readFileSync(doc.uri.fsPath, 'utf8'), 'typed\na\nk\nb\n');
  } finally { vs.window.showInputBox = ask; vs.window.activeTextEditor = undefined; vs.workspace.textDocuments = []; }
});

test('the extension adds no network, process or project-code execution', () => {
  const src = ['extension.js', 'review-state.js'].map(f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')).join('\n');
  assert.doesNotMatch(src, /require\(['"](?:node:)?(?:https?|net|tls|dgram|child_process|vm)['"]\)/);
  assert.doesNotMatch(src, /\b(?:fetch|XMLHttpRequest|WebSocket|exec|execFile|spawn|eval)\s*\(/);
});

// ---- Why? as a local picture ----
const PAYF = c => `function f(amount) {\n  if (amount >= ${c}) {\n    return 1;\n  }\n}\n`;
const PAY = { 'src/pay.js': [PAYF(1000), PAYF(500)] };
const DUP = { 'dup.txt': ['OLD\nk1\nk2\nk3\nOLD\n', 'NEW\nk1\nk2\nk3\nNEW\n'] };
const reveals = () => h.posts.filter(m => m.kind === 'focus' && m.reveal);
const acceptedNothing = r => assert.deepEqual([r.buildStats().accepted, r.buildStats().rejected], [0, 0]);

test('the card carries the picture and the true line counts', async () => {
  const { r, seed } = await fresh();
  await seed({ ...PAY, 'big.txt': [Array.from({ length: 30 }, (_, i) => `a${i}`).join('\n') + '\n', Array.from({ length: 30 }, (_, i) => `b${i}`).join('\n') + '\n'] });
  const c = r.changes.find(x => x.path === 'src/pay.js'), card = r.card(c.cid);
  assert.deepEqual(card.visual, { type: 'threshold', field: 'amount', input: 750, presets: [499, 500, 1000], before: { op: '>=', bound: 1000 }, after: { op: '>=', bound: 500 }, lines: { before: 2, after: 2 } });
  assert.deepEqual(card.counts, { before: 1, after: 1 }); assert.equal(card.at, c.hunk.newStart);
  const big = r.card(r.changes.find(x => x.path === 'big.txt').cid);
  assert.equal(big.before.length, 12); assert.deepEqual(big.counts, { before: 30, after: 30 }); assert.equal(big.visual.type, 'compare'); // the slice is bounded, the count is not
  assert.deepEqual(JSON.parse(JSON.stringify(card)), card); // plain data only
});

test('Why? opens the change quietly, shows its card with the picture, and decides nothing', async () => {
  const { r, seed, state } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  const c = r.changes[0], n = r.changes.length;
  await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart });
  assert.ok(h.executed.some(x => x.id === 'agentReview.sidebar.focus'));
  assert.equal(diffs().length, 1); assert.equal(diffs()[0].args[3].preserveFocus, true);
  assert.equal(diffs()[0].args[3].selection.start.line, c.ann.lineStart);
  assert.equal(reveals().length, 1); assert.equal(reveals()[0].card.cid, c.cid); assert.equal(reveals()[0].card.visual.type, 'threshold');
  assert.equal(r.focusCid, c.cid); assert.equal(r.changes.length, n); acceptedNothing(r); assert.equal(state().guide.active, false);
  assert.equal(h.executed.filter(x => x.id === 'workbench.action.chat.open').length, 0); // the local picture never opens chat
});

test('a card or row that is out of date is refused, and an index alone never picks a change', async () => {
  const { r, seed, state } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  const c = r.changes[0];
  await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart + 7 });
  assert.ok(h.statuses.includes('That change was updated or already decided — showing the latest')); assert.equal(diffs().length, 0); assert.equal(reveals().length, 0);
  await r.act({ type: 'visualizeChange', cid: 'ffffffffffffffff:0', at: 1 }); assert.equal(diffs().length, 0); assert.equal(reveals().length, 0);
  await r.act({ type: 'visualizeChange', id: c.fileId, index: 0 }); assert.equal(diffs().length, 0); assert.equal(reveals().length, 0); // no cid, no guess
  acceptedNothing(r); assert.ok(state());
});

test('of two identical changes, the one asked for is the one shown', async () => {
  const { r, seed } = await fresh();
  await seed(DUP); r.sidebar.ready = true;
  const [d0, d1] = r.changes.filter(c => c.path === 'dup.txt');
  assert.notEqual(d0.cid, d1.cid);
  await r.act({ type: 'visualizeChange', cid: d1.cid, at: d1.hunk.newStart });
  assert.equal(reveals().at(-1).card.cid, d1.cid); assert.equal(r.focusCid, d1.cid); assert.equal(diffs().at(-1).args[3].selection.start.line, d1.ann.lineStart);
  await r.act({ type: 'visualizeChange', cid: d0.cid, at: d1.hunk.newStart }); // the first twin with the second one's place: refused
  assert.equal(reveals().length, 1); assert.equal(r.focusCid, d1.cid);
  await r.act({ type: 'visualizeChange', cid: d0.cid, at: d0.hunk.newStart });
  assert.equal(reveals().at(-1).card.cid, d0.cid); acceptedNothing(r);
});

test('file-level Why? goes straight to a single change and asks which one when there are several', async () => {
  const { r, seed } = await fresh();
  await seed({ ...PAY, 'two.txt': ['a\nOLD1\nm1\nm2\nm3\nm4\nOLD2\n', 'a\nNEW1\nm1\nm2\nm3\nm4\nNEW2\n'] }); r.sidebar.ready = true;
  const one = r.changes.find(c => c.path === 'src/pay.js'), two = r.changes.filter(c => c.path === 'two.txt');
  let asked = 0; h.pick = () => { asked++; };
  await r.act({ type: 'visualizeFile', id: one.fileId });
  assert.equal(asked, 0); assert.equal(reveals().at(-1).card.cid, one.cid);
  let items; h.pick = list => { items = list; asked++; return list[1]; };
  await r.act({ type: 'visualizeFile', id: two[0].fileId });
  assert.equal(asked, 1); assert.equal(items.length, 2); assert.match(items[0].detail, /NEW1/); assert.match(items[1].detail, /NEW2/); assert.ok(items.every(i => i.description));
  assert.equal(reveals().at(-1).card.cid, two[1].cid); // only what was picked
  const n = reveals().length, d = diffs().length; h.pick = () => undefined;
  await r.act({ type: 'visualizeFile', id: two[0].fileId });
  assert.equal(reveals().length, n); assert.equal(diffs().length, d); acceptedNothing(r); // cancelled: nothing
  await r.act({ type: 'visualizeFile', id: 'no such file' }); assert.equal(reveals().length, n);
});

test('the command finds its change by key, and by file when there is no key', async () => {
  const { r, seed, root } = await fresh();
  await seed({ ...DUP, 'gone.txt': ['x\ny\n', 'x\ny\n'] }); r.sidebar.ready = true;
  const f = r.summary.find(x => x.path === 'dup.txt'), [d0, d1] = r.changes.filter(c => c.path === 'dup.txt');
  await r.visualizeAt(uri(path.join(root, 'dup.txt')), f.hunks[1].key); // by what the lens or hover passes, not by position
  assert.equal(reveals().at(-1).card.cid, d1.cid);
  await r.visualizeAt(uri(path.join(root, 'dup.txt')), f.hunks[0].key); assert.equal(reveals().at(-1).card.cid, d0.cid);
  let asked = 0; h.pick = list => { asked++; return list[0]; };
  await r.visualizeAt(uri(path.join(root, 'dup.txt'))); // no key and no cursor: several changes, so ask
  assert.equal(asked, 1); assert.equal(reveals().at(-1).card.cid, d0.cid);
  h.pick = () => { throw new Error('a single change is not asked about'); };
  fs.unlinkSync(path.join(root, 'gone.txt')); await r.folders.get(root).tracker.changed(['gone.txt']); await r.refresh(); // a deleted file resolves to its one change
  await r.visualizeAt(uri(path.join(root, 'gone.txt'))); assert.equal(reveals().at(-1).card.path, 'gone.txt');
  fs.writeFileSync(path.join(root, 'fresh.txt'), 'hello\n'); await r.folders.get(root).tracker.changed(['fresh.txt']); await r.refresh();
  await r.visualizeAt(uri(path.join(root, 'fresh.txt'))); assert.equal(reveals().at(-1).card.path, 'fresh.txt'); assert.deepEqual(reveals().at(-1).card.visual.lines, { before: null, after: 1 });
  const n = reveals().length; await r.visualizeAt(uri(path.join(root, 'nothing.txt'))); assert.equal(reveals().length, n);
  assert.ok(h.statuses.includes('No agent change here to show')); acceptedNothing(r);
});

test('a sidebar that was never opened gets the card once its page says ready, and only once', async () => {
  const { r, seed } = await fresh();
  await seed(PAY); const c = r.changes[0];
  const sent = [], handlers = {};
  r.sidebar.view = undefined; r.sidebar.ready = false;
  await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart }); // no view at all yet
  assert.ok(h.executed.some(x => x.id === 'agentReview.sidebar.focus'));
  const view = { visible: true, webview: { postMessage: m => { sent.push(m); return true; }, onDidReceiveMessage: f => { handlers.msg = f; } }, onDidDispose: f => { handlers.dispose = f; }, onDidChangeVisibility: f => { handlers.vis = f; } };
  r.sidebar.resolveWebviewView(view); assert.equal(sent.length, 0); // the page exists but has not said ready: nothing is lost on it
  await handlers.msg({ type: 'ready' });
  assert.deepEqual(sent.map(m => m.kind || 'state'), ['state', 'focus']); assert.equal(sent[1].reveal, true); assert.equal(sent[1].card.cid, c.cid);
  await handlers.msg({ type: 'ready' }); assert.equal(sent.filter(m => m.reveal).length, 1);
  // hidden: the page is destroyed; the next launch waits for it to say ready again
  view.visible = false; handlers.vis(); assert.equal(r.sidebar.ready, false);
  await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart }); assert.equal(sent.filter(m => m.reveal).length, 1);
  view.visible = true; handlers.vis(); assert.equal(sent.filter(m => m.reveal).length, 1); // visible is not ready
  await handlers.msg({ type: 'ready' }); assert.equal(sent.filter(m => m.reveal).length, 2);
  // an old request does not appear a day later
  view.visible = false; handlers.vis(); await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart });
  r.sidebar.pending.time -= 60000; view.visible = true; await handlers.msg({ type: 'ready' }); assert.equal(sent.filter(m => m.reveal).length, 2);
  handlers.dispose(); assert.equal(r.sidebar.ready, false); assert.equal(r.sidebar.view, undefined); acceptedNothing(r);
});

test('Show source opens the side asked for, at its line, without taking focus', async () => {
  const { r, seed } = await fresh();
  await seed({ ...PAY, 'dead.txt': ['x\ny\n', 'x\ny\n'] }); r.sidebar.ready = true;
  const c = r.changes.find(x => x.path === 'src/pay.js'), at = c.hunk.newStart;
  await r.act({ type: 'showSource', cid: c.cid, at, side: 'new' });
  const cur = h.shown.at(-1); assert.equal(cur.u.scheme, 'file'); assert.equal(cur.u.fsPath, c.uri.fsPath); assert.equal(cur.o.preserveFocus, true); assert.equal(cur.o.selection.start.line, 1); assert.equal(diffs().length, 0); // the working file, not a diff
  assert.ok(r.plain.has(c.uri.fsPath));
  await r.act({ type: 'showSource', cid: c.cid, at, side: 'old' });
  const old = h.shown.at(-1); assert.equal(old.u.scheme, 'agent-review'); assert.equal(old.u.fsPath, c.uri.fsPath); assert.equal(old.o.preserveFocus, true); assert.equal(old.o.selection.start.line, 1);
  const n = h.shown.length, d = diffs().length;
  await r.act({ type: 'showSource', cid: c.cid, at: at + 3, side: 'old' }); // stale
  await r.act({ type: 'showSource', cid: c.cid, at, side: 'sideways' }); await r.act({ type: 'showSource', cid: 'nope', at, side: 'new' });
  assert.equal(h.shown.length, n); assert.equal(diffs().length, d); assert.ok(h.statuses.includes('That change was updated or already decided — showing the latest'));
  await r.act({ type: 'openChange', cid: c.cid }); assert.equal(diffs().length, d + 1); // Show exact diff reuses openChange
  acceptedNothing(r);
});

test('Show source skips a side that does not exist', async () => {
  const { r, seed, root } = await fresh();
  fs.writeFileSync(path.join(root, 'fresh.txt'), 'hello\n'); await r.folders.get(root).tracker.changed(['fresh.txt']); await r.refresh();
  const c = r.changes.find(x => x.path === 'fresh.txt'), d = diffs().length, n = h.shown.length;
  await r.act({ type: 'showSource', cid: c.cid, at: c.hunk.newStart, side: 'old' }); assert.equal(h.shown.length, n); assert.equal(diffs().length, d); // a new file has nothing accepted
  await r.act({ type: 'showSource', cid: c.cid, at: c.hunk.newStart, side: 'new' }); assert.equal(h.shown.length, n + 1); assert.equal(h.shown.at(-1).u.scheme, 'file');
  await seed({ 'dead.txt': ['x\ny\n', 'x\ny\n'] }); fs.unlinkSync(path.join(root, 'dead.txt')); await r.folders.get(root).tracker.changed(['dead.txt']); await r.refresh();
  const dead = r.changes.find(x => x.path === 'dead.txt'), n2 = h.shown.length;
  await r.act({ type: 'showSource', cid: dead.cid, at: dead.hunk.oldStart, side: 'new' }); assert.equal(h.shown.length, n2); // a deleted file has no current side
  await r.act({ type: 'showSource', cid: dead.cid, at: dead.hunk.oldStart, side: 'old' }); assert.equal(h.shown.at(-1).u.scheme, 'agent-review');
});

test('during a guided review Why? on another change goes through the return stack and changes no order or decision', async () => {
  const { r, seed, state } = await fresh();
  await seed({ ...PAY, ...DUP }); r.sidebar.ready = true;
  await r.act({ type: 'guidedStart' });
  const order = [...r.guide.order], here = state().card.cid, other = order.find(x => x !== here), oc = r.byCid.get(other);
  await r.act({ type: 'visualizeChange', cid: other, at: oc.hunk.newStart });
  assert.equal(r.guide.view, other); assert.deepEqual(r.guide.returnStack, [here]); assert.equal(r.guide.cid, here); assert.deepEqual(r.guide.order, order);
  assert.equal(state().card.cid, other); assert.equal(reveals().at(-1).card.cid, other); assert.equal(state().card.canBack, true); acceptedNothing(r);
  await r.act({ type: 'back' }); assert.equal(state().card.cid, here); assert.deepEqual(r.guide.order, order);
  const n = r.guide.returnStack.length; // asking for the change already on screen pushes nothing
  await r.act({ type: 'visualizeChange', cid: here, at: r.byCid.get(here).hunk.newStart }); assert.equal(r.guide.returnStack.length, n); assert.equal(reveals().at(-1).card.cid, here);
  assert.equal(r.decided || 0, 0);
});

test('Why? after a finished guided review leaves it and shows the change plainly', async () => {
  const { r, seed, state } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  await walk(r, state); assert.equal(state().guide.done, true);
  const c = r.changes[0]; await r.act({ type: 'visualizeChange', cid: c.cid, at: c.hunk.newStart });
  assert.equal(state().guide.active, false); assert.equal(r.focusCid, c.cid); assert.equal(reveals().at(-1).card.cid, c.cid); assert.equal(state().card.cid, c.cid);
});

test('Ask in chat stays the old behaviour: explainChange and the chat actions still open chat', async () => {
  const { r, seed } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  const c = r.changes[0];
  await r.act({ type: 'changeExplain', cid: c.cid }); assert.ok(h.executed.some(x => x.id === 'workbench.action.chat.open') || /Why\?/.test(h.statuses.join()) || h.clip);
  assert.equal(reveals().length, 0);
});

// ---- T2: selection timer guard, auto-open/advance guards, safe origin return, view disposal ----
test('T2.06: leaving review cancels pending 150ms selection timer and guards syncFocus', async t => {
  const { r, seed, editor } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  const c = r.changes[0];
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  r.onSelection(editor('src/pay.js', 1));
  r.enterExplore({ fresh: true, mode: 'explore' });
  t.mock.timers.tick(151);
  assert.equal(r.seen.has(c.cid), false);
  assert.equal(h.posts.filter(p => p.kind === 'focus').length, 0);
  // Another selection during Explore also does nothing.
  r.onSelection(editor('src/pay.js', 1));
  t.mock.timers.tick(151);
  assert.equal(r.seen.has(c.cid), false);
  assert.equal(h.posts.filter(p => p.kind === 'focus').length, 0);
  // Returning to Inbox restores normal sync.
  await r.resumeReview();
  r.onSelection(editor('src/pay.js', 1));
  t.mock.timers.tick(151);
  assert.equal(r.seen.has(c.cid), true);
  assert.equal(h.posts.filter(p => p.kind === 'focus').length, 1);
});

test('T2.07: autoOpen, leaveFinishedDiff and advance are guarded while in Explore', async () => {
  const { r, root, seed } = await fresh();
  await seed(PAY); r.sidebar.ready = true;
  r.enterExplore({ fresh: true, mode: 'explore' });
  const prevShown = h.shown.length, prevExec = h.executed.length;
  await r.autoOpen({ viewColumn: 1, document: { uri: uri(path.join(root, 'pay.js')), isDirty: false }, selection: new Selection(0, 0, 0, 0) });
  assert.equal(h.shown.length, prevShown);
  assert.equal(h.executed.length, prevExec);
  let ran = false;
  await r.advance(uri(path.join(root, 'pay.js')), 0, async () => { ran = true; });
  assert.equal(ran, true);
  assert.equal(h.executed.length, prevExec);
  assert.equal(r.inExplore(), true);
});

test('T2.08: entering Explore from guided review keeps returnStack; returning with missing origin decides nothing', async () => {
  const { r, seed, state } = await fresh();
  await seed(project); r.sidebar.ready = true;
  await r.act({ type: 'guidedStart' });
  const first = state().card.cid, second = r.guide.order.find(x => x !== first);
  await r.act({ type: 'openRelated', cid: second, from: first });
  assert.deepEqual(r.guide.returnStack, [first]);
  r.enterExplore({ fresh: true, mode: 'explore' });
  assert.deepEqual(r.wt.origin.guide.returnStack, [first]);
  // Accept the viewed change while exploring, then return: explains stale, zero replacement decisions.
  await r.act({ type: 'changeAccept', cid: second });
  const acceptedBefore = r.buildStats().accepted;
  await r.resumeReview();
  assert.equal(r.buildStats().accepted, acceptedBefore);
  assert.ok(h.statuses.includes('That change was updated or already decided — showing the latest'));
  assert.equal(r.guide.active, true);
  assert.equal(r.guide.view, null);
});

test('T2.09: disposed view gets no posts and recreated view recovers draft and reminder', async () => {
  const { r, seed } = await fresh();
  await seed(PAY);
  const sent1 = [], sent2 = [], h1 = {}, h2 = {};
  const v1 = { visible: true, webview: { postMessage: m => sent1.push(m), onDidReceiveMessage: f => { h1.msg = f; } }, onDidDispose: f => { h1.dispose = f; }, onDidChangeVisibility: f => { h1.vis = f; } };
  r.sidebar.resolveWebviewView(v1);
  await h1.msg({ type: 'ready' });
  r.enterExplore({ fresh: true, mode: 'explore' });
  r.wt.view = { currentStopId: 'st1', title: 'Guard', reminder: 'A is in the queue.', revealed: false };
  const id1 = r.sidebar.viewInstanceId;
  await h1.msg({ type: 'walkthrough', action: 'savePresentation', sessionId: r.wt.sessionId, viewInstanceId: id1, stopId: 'st1', draftSeq: 1, questionDraft: 'about B', numericDraft: '499.', selectionStart: 1, selectionEnd: 4 });
  v1.visible = false; h1.vis();
  h1.dispose();
  const countAfterDispose = sent1.length;
  // Recreate view
  const v2 = { visible: true, webview: { postMessage: m => sent2.push(m), onDidReceiveMessage: f => { h2.msg = f; } }, onDidDispose: f => { h2.dispose = f; }, onDidChangeVisibility: f => { h2.vis = f; } };
  r.sidebar.resolveWebviewView(v2);
  await h2.msg({ type: 'ready' });
  assert.equal(sent1.length, countAfterDispose); // old view received nothing
  const wtMsg = sent2.find(m => m.kind === 'walkthrough');
  assert.ok(wtMsg);
  assert.equal(wtMsg.presentation.questionDraft, 'about B');
  assert.equal(wtMsg.presentation.numericDraft, '499.');
  assert.equal(wtMsg.resume.reminder, 'A is in the queue.');
});

test('the panel opens on a batch briefing without a request, and on the riskiest change when a card is wanted', async () => {
  const { r, seed } = await fresh();
  await seed(project);
  r.sidebar.ready = true; r.sidebar.update();
  const s = h.posts.at(-1), c = r.byCid.get(require('../src/insights').guidedOrder(r.changes)[0]), p = r.card(c.cid);
  assert.equal(s.preview, undefined); assert.equal(s.brief.total, r.changes.length); assert.equal(s.brief.told, false);
  assert.ok(c.riskLevel); assert.notEqual(p.cid, r.changes[0].cid); // a.js sorts first by name and has no risk
  assert.ok(p.local.sections.length >= 1); assert.ok(p.local.sections.every(s => s.title && s.text));
});
test('the change map links files that use each other, names every end it draws, and never links a file to itself', async () => {
  const { r, seed } = await fresh();
  await seed(project);
  const m = r.changeMap(), ids = new Set(m.nodes.map(n => n.id)), name = id => m.nodes.find(n => n.id === id).label;
  assert.ok(m.edges.length >= 1);
  for (const e of m.edges) { assert.ok(ids.has(e.from) && ids.has(e.to)); assert.notEqual(e.from, e.to); }
  assert.ok(m.edges.some(e => name(e.from) === 'lib.test.js' && name(e.to) === 'lib.js')); // the test uses the library, not the other way round
  h.posts.length = 0; r.sidebar.ready = true; await r.sidebar.receive({ type: 'map' });
  assert.equal(h.posts[0].kind, 'map'); assert.equal(h.posts[0].edges.length, m.edges.length);
});

test('risk is the same wherever it is shown, and a risk of the whole file is not lost', async () => {
  const { r, seed, state } = await fresh();
  await seed({ 'package.json': ['{"dependencies":{"a":"1.0.0"}}\n', '{"dependencies":{"a":"1.0.0","b":"2.0.0"}}\n'], 'v.js': ['let retries = 3;\n', 'let retries = 5;\n'], 'plain.js': ['a\n', 'a\nb\n'] });
  const files = state().groups.flatMap(g => g.files), by = n => files.find(f => f.name === n);
  assert.ok(by('package.json').riskLevel); assert.equal(by('package.json').hunks[0].level, by('package.json').riskLevel);
  assert.equal(by('v.js').riskLevel, 'caution'); assert.equal(by('v.js').hunks[0].level, 'caution'); assert.equal(by('plain.js').hunks[0].level, null);
  assert.equal(r.card(r.changes.find(c => c.path === 'v.js').cid).what, '`retries` changed from 3 to 5.');
});
test('rejecting a harmless change in a risky file does not count as a risk caught', async () => {
  const { r, seed } = await fresh(), gap = Array.from({ length: 12 }, (_, i) => `// ${i}`).join('\n');
  await seed({ 'm.js': [`const a = 1;\n${gap}\nrun();\n`, `const a = 1;\n// note\n${gap}\neval(input);\n`] });
  const c = r.changes.find(x => !x.riskLevel), risky = r.changes.find(x => x.riskLevel); assert.ok(c && risky);
  await r.act({ type: 'changeReject', cid: c.cid }); assert.equal(r.buildStats().risksCaught, 0); assert.equal(r.buildStats().rejected, 1);
  await r.act({ type: 'changeReject', cid: r.changes[0].cid }); assert.equal(r.buildStats().risksCaught, 1);
});
test('map arrows point at what is used: imports, settings and tests', async () => {
  const { r, seed } = await fresh();
  await seed({
    'b.js': ['x\n', "x\nconst h = require('./helper');\n"], 'helper.js': ['y\n', 'y\nz\n'],
    'thing.js': ['p\n', 'p\nq\n'], 'thing.test.js': ['s\n', 's\nt\n'],
  });
  const m = r.changeMap(), name = id => m.nodes.find(n => n.id === id).label, arrows = m.edges.map(e => `${name(e.from)}>${name(e.to)}`).sort();
  assert.deepEqual(arrows, ['b.js>helper.js', 'thing.test.js>thing.js']); assert.ok(m.edges.every(e => !e.exact));
});
test('a returned object names the field that changed instead of repeating itself', async () => {
  const { r, seed } = await fresh();
  await seed({ 's.js': ['function f(u) {\n  return { id: crypto.randomUUID(), user: u.id };\n}\n', 'function f(u) {\n  return { id: token, user: u.id };\n}\n'] });
  assert.equal(r.card(r.changes[0].cid).what, 'The returned `id` changed from `crypto.randomUUID()` to `token`.');
});

test('an identical hunk whose enclosing function was renamed is analysed and related again', async () => {
  const { r, seed, write, at } = await fresh();
  const body = (name, v) => `function ${name}() {\n  const a = 1;\n  const b = 2;\n  const c = 3;\n  start(${v});\n  const d = 4;\n  const e = 5;\n  const f = 6;\n  stop(${v});\n}\n`;
  await seed({ 'a.js': [body('alpha', 'first'), body('alpha', 'second')] });
  const one = at('a.js', 'start(second)'), before = r.card(one.cid);
  assert.match(before.what, /in `alpha`/); assert.equal(before.related.items[0].symbol, 'alpha');
  await write('a.js', body('bravo', 'second'));
  const now = at('a.js', 'start(second)'), card = r.card(now.cid);
  assert.equal(now.cid, one.cid); assert.equal(now.symbol, 'bravo');
  assert.match(card.what, /in `bravo`/); assert.notStrictEqual(card.local, before.local);
  assert.equal(card.related.items.find(i => i.cid === at('a.js', 'stop(second)').cid).symbol, 'bravo');
});

// A doRefresh that records what it reads and can be held open, one gate per pass.
function controlled(r) {
  const log = { passes: 0, active: 0, peak: 0, input: 0, published: null, gates: [], entered: [] };
  r.doRefresh = async () => {
    log.passes++; log.peak = Math.max(log.peak, ++log.active);
    const read = log.input;
    await new Promise((resolve, reject) => { log.gates.push({ resolve, reject }); log.entered.shift()?.(); });
    log.active--; log.published = read;
  };
  log.next = () => new Promise(resolve => log.entered.push(resolve));
  return log;
}

test('refresh requests during a pass share one trailing pass that publishes the latest state', { timeout: 10000 }, async () => {
  const { r } = await fresh();
  await r.refreshing;
  const log = controlled(r);
  let entered = log.next(); const first = r.refresh(); await entered;
  log.input = 1;
  const burst = Array.from({ length: 20 }, () => r.refresh().then(() => assert.equal(log.published, 1)));
  entered = log.next(); log.gates[0].resolve(); await entered; await first;
  log.input = 2; // asked for while the trailing pass is already running
  const late = r.refresh().then(() => assert.equal(log.published, 2));
  entered = log.next(); log.gates[1].resolve(); await entered; await Promise.all(burst);
  log.gates[2].resolve(); await late;
  assert.equal(log.passes, 3); assert.equal(log.peak, 1);
});

test('a failed refresh is logged and does not poison the next one', { timeout: 10000 }, async () => {
  const { r } = await fresh();
  await r.refreshing;
  const log = controlled(r), errors = [];
  r.log = e => errors.push(e.message);
  let entered = log.next(); const bad = r.refresh(); await entered;
  log.gates[0].reject(new Error('boom')); await bad;
  log.input = 1; log.active = 0;
  entered = log.next(); const good = r.refresh(); await entered;
  log.gates[1].resolve(); await good;
  assert.deepEqual(errors, ['boom']); assert.equal(log.published, 1);
});

test('file badges follow the published summary and go away with the file', async () => {
  const { r, seed, root } = await fresh();
  await seed(project);
  const file = uri(path.join(root, 'a.js'));
  assert.equal(r.summaryByPath.get(file.fsPath), r.summary.find(f => f.uri.fsPath === file.fsPath));
  assert.ok(r.decoration(file));
  await r.file('accept', file);
  assert.equal(r.decoration(file), undefined); assert.equal(r.summaryByPath.has(file.fsPath), false);
});
