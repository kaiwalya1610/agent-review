'use strict';
// Review storage: measuring it, cleaning it, and never deleting what a review still needs.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');
const { Tracker } = require('../src/tracker');

const base = '1\n2\n3\n4\n5\n6\n7\n8\n';
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-')));
const sleep = ms => new Promise(f => setTimeout(f, ms));
const hex = (c, n) => c.repeat(n);
const until = async (ok, ms = 3000) => { for (const t = Date.now(); !ok() && Date.now() - t < ms;) await sleep(10); };
const root0 = process.getuid && process.getuid() === 0; // permission tricks do nothing as root

async function setup(files = { 'a.txt': base, 'b.txt': base, 'c.txt': base }) {
  const dir = tmp(), root = path.join(dir, 'p'), storeDir = path.join(dir, 's'); fs.mkdirSync(root);
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  const r = p => fs.readFileSync(path.join(root, p), 'utf8');
  for (const [p, t] of Object.entries(files)) w(p, t);
  const open = async () => { const t = new Tracker({ root, storeDir }); await t.start(); return t; };
  return { dir, root, storeDir, w, r, open, t: await open() };
}
// Agent edits three files; some hunks accepted, some rejected, some left pending.
async function review(x) {
  const t = x.t;
  x.w('a.txt', base.replace('2', 'two').replace('7', 'seven'));
  x.w('b.txt', base.replace('3', 'three').replace('6', 'six'));
  x.w('n.txt', 'brand new\n');
  await t.changed(['a.txt', 'b.txt', 'n.txt']);
  const a = await t.hunks('a.txt'), b = await t.hunks('b.txt');
  await t.decide('accept', [{ path: 'a.txt', key: a[0] }]);
  await t.decide('reject', [{ path: 'b.txt', key: b[0] }]);
  await t.decide('accept', [{ path: 'n.txt' }]);
  await t.undo(); await t.redo(); // leaves one batch on each side of the history
  await t.undo();
}
const view = async t => (await t.pending()).map(({ path, kind, hunks, text }) => ({ path, kind, hunks, text }));
const objects = storeDir => {
  const out = [], dir = path.join(storeDir, 'objects');
  for (const a of fs.existsSync(dir) ? fs.readdirSync(dir) : []) for (const b of fs.readdirSync(path.join(dir, a))) out.push(path.join(dir, a, b));
  return out.sort();
};
const orphan = (storeDir, ab = 'ab', rest = hex('c', 38), text = 'orphan\n') => {
  fs.mkdirSync(path.join(storeDir, 'objects', ab), { recursive: true });
  const f = path.join(storeDir, 'objects', ab, rest); fs.writeFileSync(f, text); return f;
};

test('cleanup keeps everything a review needs, also after a restart, and undo still works', async () => {
  const x = await setup(); await review(x);
  const gone = orphan(x.storeDir), before = await view(x.t);
  assert.ok(before.length >= 2);
  const u = await x.t.usage();
  assert.ok(u.unused.count >= 1 && u.accepted.count >= 1 && u.history.count >= 1 && u.batches === 3 && u.pending === before.length && !u.skipped);
  const r = await x.t.cleanUnused();
  assert.equal(r.removed, 1); assert.ok(r.bytes >= 7); assert.deepEqual(r.errors, []);
  assert.ok(!fs.existsSync(gone));
  assert.deepEqual(await view(x.t), before);
  const again = await x.open();
  assert.deepEqual(await view(again), before);
  assert.equal((await again.cleanUnused()).removed, 0);
  assert.deepEqual(await view(again), before);
  const bText = x.r('b.txt'); await again.undo(); // undo history survived the restart and the cleanup
  assert.notEqual(x.r('b.txt'), bText);
  assert.deepEqual(await again.cleanUnused(), { removed: 0, bytes: 0, errors: [] });
});

test('clearing history removes undo and redo but keeps pending work, baselines, notes, deferred and ignored', async () => {
  const x = await setup({ 'a.txt': base, 'b.txt': base, 'c.txt': base, 'i.txt': 'i\n' }); await review(x);
  await x.t.addNote({ path: 'b.txt', note: 'keep it' });
  await x.t.defer('b.txt', true);
  await x.t.ignore('i.txt', true);
  const pending = await view(x.t), indexBefore = JSON.stringify([...x.t.index]);
  const { history } = x.t.refs(), onlyUndo = [...history].map(h => x.t.objPath(h));
  assert.ok(onlyUndo.length && onlyUndo.every(f => fs.existsSync(f)));
  assert.ok(x.t.stats.accepted > 0 && x.t.decided > 0 && x.t.undoStack.length && x.t.redoStack.length);
  let changes = 0; x.t.on('change', () => changes++);
  const r = await x.t.clearHistory();
  assert.equal(r.batches, 3); assert.equal(r.errors.length, 0); assert.ok(r.removed >= onlyUndo.length && changes >= 1);
  assert.deepEqual([x.t.undoStack, x.t.redoStack], [[], []]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(x.storeDir, 'undo.json'), 'utf8')), { undo: [], redo: [] });
  assert.equal(x.t.stats.accepted + x.t.stats.rejected, 0); assert.equal(x.t.decided, 0);
  assert.ok(onlyUndo.every(f => !fs.existsSync(f)));
  assert.equal(JSON.stringify([...x.t.index]), indexBefore);
  for (const [p] of x.t.index) assert.equal(typeof await x.t.base(p), 'string');
  for (const t of [x.t, await x.open()]) {
    assert.deepEqual(await view(t), pending);
    assert.equal(JSON.stringify([...t.index]), indexBefore);
    assert.equal(t.notes.length, 1); assert.ok(t.deferred.has('b.txt')); assert.ok(t.ignored.has('i.txt'));
    assert.equal(t.stats.accepted, 0); assert.equal(t.decided, 0); assert.equal(t.undoStack.length, 0);
  }
  assert.equal((await x.t.undo()).count, 0);
});

test('clearing history deletes nothing when the empty history cannot be saved', async () => {
  const x = await setup(); await review(x);
  const files = objects(x.storeDir), batches = x.t.undoStack.length + x.t.redoStack.length, replace = x.t.replace;
  x.t.replace = async () => { throw new Error('disk full'); };
  await assert.rejects(x.t.clearHistory(), /disk full/);
  x.t.replace = replace;
  assert.deepEqual(objects(x.storeDir), files);
  assert.equal(x.t.undoStack.length + x.t.redoStack.length, batches); assert.ok(x.t.stats.accepted > 0);
});

test('cleanup only removes snapshot files: strangers, symlinks and linked folders stay', async () => {
  const x = await setup(); await review(x);
  const outside = path.join(x.dir, 'outside'); fs.mkdirSync(outside);
  const secret = path.join(outside, 'precious.txt'); fs.writeFileSync(secret, 'keep me');
  const objs = path.join(x.storeDir, 'objects');
  fs.mkdirSync(path.join(objs, 'zz'), { recursive: true }); fs.writeFileSync(path.join(objs, 'zz', 'readme'), 'hi');
  fs.mkdirSync(path.join(objs, 'ab'), { recursive: true }); fs.writeFileSync(path.join(objs, 'ab', 'notes.txt'), 'hi');
  fs.symlinkSync(secret, path.join(objs, 'ab', hex('d', 38)));
  fs.symlinkSync(secret, path.join(objs, 'ab', hex('e', 38) + '.tmp'));
  const linkedDir = path.join(outside, 'linked'); fs.mkdirSync(linkedDir); const inLinked = path.join(linkedDir, hex('f', 38)); fs.writeFileSync(inLinked, 'keep me too');
  fs.symlinkSync(linkedDir, path.join(objs, 'ef'));
  const stray = orphan(x.storeDir, 'ab', hex('c', 38)), tmpStray = orphan(x.storeDir, 'ab', hex('c', 38) + '.tmp');
  const pending = await view(x.t);
  assert.equal((await x.t.usage()).unused.count, 2);
  const r = await x.t.cleanUnused();
  assert.equal(r.removed, 2); assert.deepEqual(r.errors, []);
  assert.ok(!fs.existsSync(stray) && !fs.existsSync(tmpStray));
  assert.ok(fs.existsSync(path.join(objs, 'zz', 'readme')) && fs.existsSync(path.join(objs, 'ab', 'notes.txt')));
  assert.ok(fs.lstatSync(path.join(objs, 'ab', hex('d', 38))).isSymbolicLink() && fs.lstatSync(path.join(objs, 'ab', hex('e', 38) + '.tmp')).isSymbolicLink());
  assert.equal(fs.readFileSync(secret, 'utf8'), 'keep me'); assert.equal(fs.readFileSync(inLinked, 'utf8'), 'keep me too');
  assert.deepEqual(await view(x.t), pending);
});

test('an objects folder that is a symlink is never walked', async () => {
  const x = await setup(); await review(x);
  const objs = path.join(x.storeDir, 'objects'), real = path.join(x.dir, 'elsewhere');
  fs.renameSync(objs, real); fs.symlinkSync(real, objs);
  const stray = orphan(real, 'ab');
  assert.equal((await x.t.cleanUnused()).removed, 0);
  assert.equal((await x.t.usage()).unused.count, 0);
  assert.ok(fs.existsSync(stray));
});

test('a file that cannot be removed is reported, not thrown', { skip: root0 }, async () => {
  const x = await setup(); await review(x);
  const stray = orphan(x.storeDir, 'ab'), sub = path.dirname(stray);
  fs.chmodSync(sub, 0o500);
  try {
    const r = await x.t.cleanUnused();
    assert.equal(r.removed, 0); assert.equal(r.errors.length, 1); assert.ok(x.t.obsolete);
  } finally { fs.chmodSync(sub, 0o700); }
  assert.equal((await x.t.cleanUnused()).removed, 1);
});

test('an unreadable undo.json or index.json means nothing is deleted', async () => {
  const x = await setup(); await review(x);
  const files = objects(x.storeDir), stray = orphan(x.storeDir, 'ab');
  fs.writeFileSync(path.join(x.storeDir, 'undo.json'), '{"undo": [');
  const t = await x.open();
  assert.ok(t.loaded && t.storeSuspect);
  assert.deepEqual(objects(x.storeDir), [...files, stray].sort());
  assert.equal((await t.cleanUnused()).skipped, true);
  const c = await t.clearHistory(); assert.equal(c.skipped, true);
  const u = await t.usage(); assert.equal(u.skipped, true); assert.equal(u.unused.count, 0);
  assert.deepEqual(objects(x.storeDir), [...files, stray].sort());
  assert.equal(fs.readFileSync(path.join(x.storeDir, 'undo.json'), 'utf8'), '{"undo": [');

  const y = await setup(); await review(y);
  const filesY = objects(y.storeDir); orphan(y.storeDir, 'ab');
  fs.writeFileSync(path.join(y.storeDir, 'index.json'), 'not json');
  const t2 = await y.open();
  assert.ok(t2.storeSuspect);
  for (const f of filesY) assert.ok(fs.existsSync(f), f);
  assert.equal((await t2.cleanUnused()).skipped, true);
  for (const f of filesY) assert.ok(fs.existsSync(f), f);
});

test('a first run is not suspect, and nothing is cleaned before start finishes', async () => {
  const x = await setup();
  assert.ok(x.t.loaded && !x.t.storeSuspect);
  const t = new Tracker({ root: x.root, storeDir: path.join(x.dir, 'never-started') });
  assert.equal((await t.cleanUnused()).skipped, true);
});

// ---- extension level ----
let R, vs;
const cfg = {}, info = [], warned = [], picks = {};
async function harness() {
  if (R) return R;
  cfg.notify = false; // the 2 s "agent changed" notice can otherwise land in a later test's messages
  const disp = { dispose() {} }, on = () => disp;
  class E { constructor() { this.event = on; } fire() {} dispose() {} }
  const uri = p => ({ scheme: 'file', fsPath: p, query: '', with(o) { return { ...this, ...o }; }, toString() { return `${this.scheme}:${this.fsPath}`; } });
  vs = {
    Uri: Object.assign(function () {}, { file: uri, parse: u => uri(u), joinPath: (u, ...x) => uri(path.join(u.fsPath, ...x)) }),
    Range: class {}, Selection: class {}, EventEmitter: E, StatusBarAlignment: {}, ThemeColor: class {}, TabInputText: class {}, TabInputTextDiff: class {},
    FileDecoration: class {}, RelativePattern: class {}, CodeLens: class {}, TreeItem: class {}, FileType: { Directory: 2 },
    ConfigurationTarget: { Global: 1 }, QuickPickItemKind: { Separator: -1 }, MarkdownString: class {},
    env: { clipboard: { writeText: async () => {} } }, languages: { registerCodeLensProvider: on },
    commands: { registerCommand: () => disp, executeCommand: async () => {} },
    window: {
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }), createTextEditorDecorationType: () => ({ dispose() {} }),
      registerWebviewViewProvider: on, registerFileDecorationProvider: on, onDidChangeWindowState: on, setStatusBarMessage() {},
      visibleTextEditors: [], activeTextEditor: null, tabGroups: { activeTabGroup: { activeTab: null }, onDidChangeTabs: on, close: async () => true },
      onDidChangeVisibleTextEditors: on, onDidChangeActiveTextEditor: on,
      showInformationMessage: async m => { info.push(m); }, showErrorMessage: m => { throw new Error(m); },
      showWarningMessage: async (m, o, b) => { warned.push(`${m} | ${o.detail}`); return picks.warn === undefined ? b : picks.warn; },
      showQuickPick: async (items, o) => { picks.shown = { items, title: o.title }; return picks.pick && items.find(i => picks.pick.test(i.label)); },
    },
    workspace: {
      workspaceFolders: [], textDocuments: [],
      getConfiguration: () => ({ get: k => cfg[k], update: async (k, v) => { cfg[k] = v; } }),
      createFileSystemWatcher: () => ({ onDidChange: on, onDidCreate: on, onDidDelete: on, dispose() {} }),
      registerTextDocumentContentProvider: on, onWillSaveTextDocument: on, onDidSaveTextDocument: on, onDidSaveNotebookDocument: on,
      onDidChangeTextDocument: on, onDidCreateFiles: on, onDidDeleteFiles: on, onDidRenameFiles: on, onDidChangeWorkspaceFolders: on, onDidChangeConfiguration: on,
    },
  };
  const load = Module._load; Module._load = (n, ...a) => n === 'vscode' ? vs : load(n, ...a);
  const r = await require('../src/extension').activate({ subscriptions: [], storageUri: uri(tmp()) });
  R = (store, root) => { const x = new r.constructor({ subscriptions: [], storageUri: uri(store) }); return x; };
  return R;
}
const store16 = (store, id, root, extra) => {
  const d = path.join(store, id); fs.mkdirSync(path.join(d, 'objects'), { recursive: true });
  fs.writeFileSync(path.join(d, 'index.json'), JSON.stringify({ root, ...extra })); return d;
};

test('sweeping stores: only a certainly missing folder loses its store', async () => {
  const make = await harness();
  const dir = tmp(), store = path.join(dir, 'store'), live = path.join(dir, 'live'), locked = path.join(dir, 'locked');
  fs.mkdirSync(store); fs.mkdirSync(live); fs.mkdirSync(path.join(locked, 'proj'), { recursive: true });
  const [gone, kept, denied, unmounted, link, odd, malformed] = 'abcdefg'.split('').map(c => hex(c, 16));
  store16(store, gone, path.join(dir, 'deleted-worktree'));
  store16(store, kept, live);
  store16(store, denied, path.join(locked, 'proj'));
  store16(store, unmounted, path.join(dir, 'no-such-volume', 'proj'));
  const target = store16(path.join(dir, 'other'), link, path.join(dir, 'deleted-too')); // reached through a symlink
  fs.symlinkSync(target, path.join(store, link));
  store16(store, 'not-a-store-id', path.join(dir, 'deleted-worktree'));
  fs.mkdirSync(path.join(store, malformed)); fs.writeFileSync(path.join(store, malformed, 'index.json'), '{nope');
  fs.mkdirSync(path.join(store, odd.toUpperCase()), { recursive: true });
  const r = make(store);
  if (!root0) fs.chmodSync(locked, 0o000);
  try { await r.sweepStores(); } finally { fs.chmodSync(locked, 0o755); }
  const left = fs.readdirSync(store).sort();
  assert.ok(!left.includes(gone));
  for (const k of [kept, unmounted, link, 'not-a-store-id', malformed, odd.toUpperCase()]) assert.ok(left.includes(k), k);
  if (!root0) assert.ok(left.includes(denied));
  assert.ok(fs.lstatSync(path.join(store, link)).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(target, 'index.json')));
});

test('a permission error while checking a project folder keeps its store', async () => {
  const make = await harness(), fsp = require('fs/promises'), lstat = fsp.lstat;
  const dir = tmp(), store = path.join(dir, 'store'); fs.mkdirSync(store);
  const id = hex('a', 16); store16(store, id, path.join(dir, 'denied'));
  fsp.lstat = async (p, ...a) => { if (p === path.join(dir, 'denied')) throw Object.assign(new Error('nope'), { code: 'EACCES' }); return lstat(p, ...a); };
  try { await make(store).sweepStores(); } finally { fsp.lstat = lstat; }
  assert.ok(fs.existsSync(path.join(store, id)));
});

// A tracked project with one pending change and one undo step.
async function project(make) {
  const dir = tmp(), root = path.join(dir, 'p'), store = path.join(dir, 'store'); fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.txt'), base); fs.writeFileSync(path.join(root, 'b.txt'), base);
  const r = make(store); await r.addRoot(root, {});
  const f = r.folders.get(root), t = f.tracker;
  fs.writeFileSync(path.join(root, 'a.txt'), base.replace('2', 'two')); fs.writeFileSync(path.join(root, 'b.txt'), base.replace('5', 'five'));
  await t.changed(['a.txt', 'b.txt']); await r.refresh();
  return { r, f, t, root, store, dir };
}

test('automatic cleanup waits for quiet, coalesces changes and honours the minimum gap', async () => {
  const make = await harness(); delete cfg.autoCleanup;
  const { r, f, t } = await project(make);
  r.cleanupIdle = 40; r.cleanupGap = 1200;
  let runs = 0; const clean = t.cleanUnused.bind(t); t.cleanUnused = () => { runs++; return clean(); };
  const stray = orphan(t.storeDir, 'ab');
  await t.decide('accept', [{ path: 'a.txt' }]); // obsolete: the history now holds what the baseline had
  assert.ok(t.obsolete);
  await t.undo(); await t.redo(); await t.undo(); // more changes inside the quiet period share one timer
  assert.ok(fs.existsSync(stray)); assert.equal(runs, 0);
  await until(() => !fs.existsSync(stray));
  await sleep(100); // let a late duplicate run show up
  const first = f.lastClean;
  assert.equal(runs, 1); assert.ok(first > 0); assert.ok(!t.obsolete);

  // Another change inside the gap: cleaned only once the gap is over.
  const second = orphan(t.storeDir, 'ab', hex('d', 38));
  await t.decide('accept', [{ path: 'b.txt' }]);
  await sleep(200);
  assert.equal(runs, 1); assert.ok(fs.existsSync(second));
  await until(() => !fs.existsSync(second), 5000);
  assert.equal(runs, 2); assert.ok(f.lastClean - first >= 1190);
  assert.ok(f.cleanTimer.hasRef() === false);
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('automatic cleanup does nothing when switched off or when nothing became unused', async () => {
  const make = await harness();
  const { r, t } = await project(make);
  r.cleanupIdle = 20; r.cleanupGap = 0;
  const stray = orphan(t.storeDir, 'ab');
  cfg.autoCleanup = false;
  try {
    await t.decide('accept', [{ path: 'a.txt' }]); await sleep(200);
    assert.ok(fs.existsSync(stray));
  } finally { delete cfg.autoCleanup; }
  t.obsolete = false; t.emit('change'); await sleep(120);
  assert.ok(fs.existsSync(stray));
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('clearing history waits for a batch that is being applied or undone', async () => {
  const make = await harness();
  const { r, t } = await project(make);
  const events = [], wrap = name => { const orig = t[name].bind(t); t[name] = async (...a) => { events.push(`${name}:start`); await sleep(60); const v = await orig(...a); events.push(`${name}:end`); return v; }; };
  wrap('decide'); wrap('undo'); wrap('clearHistory');
  await r.refresh();
  const files = r.files('accept', r.summary.slice(0, 1).map(s => ({ uri: s.uri, path: s.path, tracker: t, riskLevel: s.riskLevel })));
  await sleep(10);
  const cleared = r.clearHistory();
  await Promise.all([files, cleared]);
  assert.deepEqual(events, ['decide:start', 'decide:end', 'clearHistory:start', 'clearHistory:end']);

  events.length = 0;
  await t.decide('accept', [{ path: 'b.txt' }]); events.length = 0;
  const undone = r.undo(); await sleep(10);
  const again = r.clearHistory();
  await Promise.all([undone, again]);
  assert.deepEqual(events, ['undo:start', 'undo:end', 'clearHistory:start', 'clearHistory:end']);
  assert.equal(t.undoStack.length + t.redoStack.length, 0);
  assert.match(info[info.length - 1], /Cleared \d+ batch/);
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('manage storage lists usage, protects pending work and reports what was reclaimed', async () => {
  const make = await harness();
  const { r, t } = await project(make);
  await t.decide('accept', [{ path: 'a.txt' }]);
  orphan(t.storeDir, 'ab', hex('9', 38), 'x'.repeat(2048));
  const pending = await view(t);
  picks.pick = /Clean unused/; info.length = 0;
  await r.manageStorage();
  const labels = picks.shown.items.map(i => i.label);
  assert.equal(picks.shown.title, 'Review Storage — current workspace');
  const rows = picks.shown.items.filter(i => i.kind === undefined).map(i => `${i.label} ${i.description || ''}`);
  for (const m of [/^Accepted snapshots .* · \d+ file/, /^Undo\/redo history /, /^Unused snapshots 2\.0 KB · 1 file/, /^1 decision · 0 feedback notes/, /^1 pending change protected/, /^Automatic cleanup on/, /Clean unused snapshots/, /Clear decision history/, /Clear feedback notes/, /Turn automatic cleanup off/, /Reset review history/]) {
    assert.ok(rows.some(l => m.test(l)), String(m));
  }
  assert.ok(picks.shown.items.slice(0, 6).every(i => i.kind === undefined && !i.run)); // visible rows, not separators
  assert.ok(labels.indexOf('Advanced') < labels.findIndex(l => /Reset review history/.test(l)));
  assert.deepEqual(info, ['Vetted: Cleaned unused snapshots. Reclaimed 2.0 KB.']);
  assert.deepEqual(await view(t), pending);

  picks.pick = /Turn automatic cleanup off/; await r.manageStorage(); assert.equal(cfg.autoCleanup, false);
  picks.pick = /Turn automatic cleanup on/; await r.manageStorage(); assert.equal(cfg.autoCleanup, true);
  delete cfg.autoCleanup;

  picks.pick = /Clear decision history/; warned.length = 0; info.length = 0;
  picks.warn = undefined; await r.manageStorage(); // confirmed
  assert.match(warned[0], /Clear decision history \(1 decision\)\? \| Removes undo and redo history\. Pending changes, accepted baselines/);
  assert.equal(t.undoStack.length, 0); assert.match(info[0], /Cleared 1 batch of history\. Reclaimed [\d.]+ [KM]?B\./);
  assert.deepEqual(await view(t), pending);

  await t.addNote({ path: 'a.txt', note: 'n' });
  picks.pick = /Clear decision history/; picks.warn = null; await r.manageStorage(); // declined
  assert.equal(t.notes.length, 1);
  picks.pick = /Clear feedback notes/; picks.warn = undefined; await r.manageStorage();
  assert.equal(t.notes.length, 0); delete picks.pick;
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('storage messages report partial failures and skipped projects', async () => {
  const make = await harness(); info.length = 0;
  const r = make(path.join(tmp(), 'store'));
  r.reclaimed({ bytes: 3 * 1048576, errors: ['a', 'b'], skipped: 1 }, 'Cleaned. ');
  assert.deepEqual(info, ['Vetted: Cleaned. Reclaimed 3.0 MB; 2 problems (first: a). 1 project skipped: saved review data could not be read.']);
});

// ---- saved data that cannot be read or understood is never overwritten ----
const bytes = (x, name) => fs.readFileSync(path.join(x.storeDir, name));
// Changes one file, decides it, and checks the files in the store are still byte for byte what they were.
async function stays(t, x, names) {
  const before = names.map(n => bytes(x, n)), files = objects(x.storeDir);
  x.w('c.txt', base.replace('4', 'four'));
  await t.changed(['c.txt']);
  assert.equal((await t.decide('accept', [{ path: 'c.txt' }])).count, 1); // work in memory goes on
  await t.undo(); await t.redo();
  names.forEach((n, i) => assert.deepEqual(bytes(x, n), before[i], n));
  assert.deepEqual(objects(x.storeDir).filter(f => files.includes(f)), files);
  assert.equal((await t.cleanUnused()).skipped, true);
  assert.deepEqual(objects(x.storeDir).filter(f => files.includes(f)), files);
}

test('an index.json that cannot be read is never overwritten', { skip: root0 }, async () => {
  const x = await setup(); await review(x);
  const f = path.join(x.storeDir, 'index.json'), pending = await view(x.t), files = objects(x.storeDir), text = fs.readFileSync(f);
  fs.chmodSync(f, 0o000);
  try {
    const t = await x.open();
    assert.ok(t.readOnly && t.storeSuspect);
    x.w('c.txt', base.replace('4', 'four')); await t.changed(['c.txt']);
    assert.equal((await t.decide('accept', [{ path: 'c.txt' }])).count, 1);
    assert.equal((await t.cleanUnused()).skipped, true);
  } finally { fs.chmodSync(f, 0o600); }
  assert.deepEqual(fs.readFileSync(f), text);
  assert.deepEqual(objects(x.storeDir).filter(o => files.includes(o)), files);
  x.w('c.txt', base);
  assert.deepEqual(await view(await x.open()), pending); // everything is still there once it can be read
});

test('an undo.json that cannot be parsed or is not recognized is never overwritten', async () => {
  for (const bad of ['{"undo": [', '{"version":2,"batches":[{"id":"x","records":[{"path":"a.txt"}]}]}', '{"undo":[{"id":"x","records":[]}],"redo":[]}', '"text"']) {
    const x = await setup(); await review(x);
    fs.writeFileSync(path.join(x.storeDir, 'undo.json'), bad);
    const t = await x.open();
    assert.ok(t.readOnly && t.storeSuspect, bad);
    await stays(t, x, ['undo.json', 'index.json']);
  }
});

test('an index.json without a file list is never overwritten', async () => {
  const x = await setup(); await review(x);
  const f = path.join(x.storeDir, 'index.json');
  fs.writeFileSync(f, JSON.stringify({ root: x.root, head: null }));
  const t = await x.open();
  assert.ok(t.readOnly && t.storeSuspect);
  await stays(t, x, ['index.json', 'undo.json']);
});

test('an index.json that is missing next to an undo.json is suspect but still saved', async () => {
  const x = await setup(); await review(x);
  fs.unlinkSync(path.join(x.storeDir, 'index.json'));
  const t = await x.open();
  assert.ok(t.storeSuspect && !t.readOnly);
  assert.equal((await t.cleanUnused()).skipped, true);
  assert.ok(fs.existsSync(path.join(x.storeDir, 'index.json')));
});

test('history that is intact is not read-only', async () => {
  const x = await setup(); await review(x);
  const t = await x.open();
  assert.ok(!t.readOnly && !t.storeSuspect && t.undoStack.length + t.redoStack.length === 3);
});

test('a batch that could not be undone or redone stays where it was', async () => {
  const x = await setup(); await review(x); // undo: [a, b], redo: [n]
  const t = x.t;
  x.w('a.txt', 'changed since\n'); // breaks the undo of the first batch
  const ids = t.undoStack.map(b => b.id), redoIds = t.redoStack.map(b => b.id);
  assert.ok(ids.length >= 2 && redoIds.length >= 1);
  const u = await t.undo(ids[0]);
  assert.equal(u.count, 0); assert.ok(u.errors.length);
  assert.deepEqual(t.undoStack.map(b => b.id), ids); assert.deepEqual(t.redoStack.map(b => b.id), redoIds);
  assert.deepEqual(JSON.parse(bytes(x, 'undo.json')).undo.map(b => b.id), ids);
  x.w(t.redoStack[0].records[0].path, 'changed since\n');
  const r = await t.redo(redoIds[0]);
  assert.equal(r.count, 0); assert.ok(r.errors.length);
  assert.deepEqual(t.redoStack.map(b => b.id), redoIds); assert.deepEqual(t.undoStack.map(b => b.id), ids);
});

test('a worktree is only forgotten when it is certainly gone, parent folder included', async () => {
  const make = await harness();
  const { r, f, dir } = await project(make);
  const keep = path.join(dir, 'a', 'b', 'wt'), drop = path.join(dir, 'c', 'wt');
  fs.mkdirSync(keep, { recursive: true }); fs.mkdirSync(drop, { recursive: true });
  for (const w of [keep, drop]) { await r.addRoot(w, { label: 'worktree x', parent: f.tracker.root, worktree: true }); f.children.add(w); }
  const kept = r.folders.get(keep).tracker.storeDir, dropped = r.folders.get(drop).tracker.storeDir;
  assert.ok(fs.existsSync(kept) && fs.existsSync(dropped));
  fs.rmSync(path.join(dir, 'a'), { recursive: true }); // the whole volume went away
  fs.rmSync(drop, { recursive: true });                 // only the worktree went away
  await r.worktrees(f.tracker.root);
  assert.ok(r.folders.has(keep) && f.children.has(keep) && fs.existsSync(kept));
  assert.ok(!r.folders.has(drop) && !f.children.has(drop) && !fs.existsSync(dropped));
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('with a subfolder open, a worktree git removed is forgotten and one that was only moved away is kept', async () => {
  const make = await harness(), { execFileSync } = require('child_process');
  const g = (c, ...a) => execFileSync('git', ['-C', c, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
  const dir = tmp(), repo = path.join(dir, 'repo'), root = path.join(repo, 'pkg'), wts = path.join(dir, 'wts');
  fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, 'a.txt'), base); fs.writeFileSync(path.join(repo, 'top.txt'), 'top\n');
  g(repo, 'init', '-q'); g(repo, 'add', '-A'); g(repo, 'commit', '-qm', 'x');
  for (const n of ['one', 'two']) g(repo, 'worktree', 'add', '-q', '-b', n, path.join(wts, n));
  const r = make(path.join(dir, 'store')); await r.addRoot(root, {});
  const [one, two] = ['one', 'two'].map(n => path.join(wts, n, 'pkg')), f = r.folders.get(root);
  assert.deepEqual([...r.folders.keys()].sort(), [root, one, two].sort());
  assert.equal(r.folders.get(one).listedAs, path.join(wts, 'one')); // what git calls it, not the subfolder that is tracked
  const [s1, s2] = [one, two].map(k => r.folders.get(k).tracker.storeDir);
  assert.ok(fs.existsSync(s1) && fs.existsSync(s2));
  g(repo, 'worktree', 'remove', '--force', path.join(wts, 'one'));
  fs.renameSync(path.join(wts, 'two'), path.join(wts, 'two-moved'));
  assert.ok(!fs.existsSync(path.dirname(one)) && !fs.existsSync(path.dirname(two))); // on disk the two look the same
  await r.worktrees(root);
  assert.ok(!r.folders.has(one) && !f.children.has(one) && !fs.existsSync(s1));
  assert.ok(r.folders.has(two) && f.children.has(two) && fs.existsSync(path.join(s2, 'index.json')));
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('sweeping never takes a drive that is not mounted for a deleted project', async () => {
  const make = await harness(), dir = tmp(), store = path.join(dir, 'store'), mnt = path.join(dir, 'data');
  fs.mkdirSync(mnt); // an unmounted mount point is an empty folder
  const [inMount, volume, media, wsl, gone] = 'abcde'.split('').map(c => hex(c, 16));
  store16(store, inMount, path.join(mnt, 'proj'));
  store16(store, gone, path.join(dir, 'deleted'));
  const r = make(store), missing = r.missing, asked = [];
  for (const [id, p] of [[volume, '/Volumes/vetted-no-such-disk'], [media, '/run/media/me/usb'], [wsl, '/mnt/data']]) store16(store, id, p);
  r.missing = async p => { asked.push(p); return /^\/(run|mnt|Volumes)/.test(p) || missing.call(r, p); };
  await r.sweepStores();
  assert.equal(asked.length, 5);
  assert.deepEqual(fs.readdirSync(store).sort(), [inMount, volume, media, wsl].sort());
  fs.writeFileSync(path.join(mnt, 'other'), ''); // mounted again, and the project is not on it
  await r.sweepStores();
  assert.ok(!fs.existsSync(path.join(store, inMount)));
});

test('a closed folder never writes into its store again', async () => {
  const make = await harness();
  const { r, f, t, root, store } = await project(make);
  const text = bytes({ storeDir: t.storeDir }, 'index.json'), files = objects(t.storeDir);
  fs.writeFileSync(path.join(root, 'c.txt'), 'late\n');
  r.enqueue(f, 'c.txt');
  r.removeFolder(root);
  assert.ok(f.dead && t.dead);
  await r.flush(f);
  r.enqueue(f, 'c.txt'); assert.equal(f.queue.size, 1); // the queued path was not consumed and no new timer was set
  clearTimeout(f.timer);
  await t.decide('accept', [{ path: 'a.txt' }]); await t.defer('b.txt', true);
  assert.deepEqual(bytes({ storeDir: t.storeDir }, 'index.json'), text);
  assert.ok(!fs.existsSync(path.join(t.storeDir, 'undo.json')) || JSON.parse(bytes({ storeDir: t.storeDir }, 'undo.json')).undo.length === 0);
  assert.ok(!t.current.has('c.txt'));
  assert.deepEqual(objects(t.storeDir).filter(o => files.includes(o)), files);
});

test('everywhere keeps going after one project fails and reports it', async () => {
  const make = await harness(); info.length = 0;
  const { r, f, t, dir } = await project(make);
  const second = path.join(dir, 'q'); fs.mkdirSync(second); await r.addRoot(second, {});
  const seen = [];
  const out = await r.everywhere(async x => { seen.push(x.root); if (x === t) throw new Error('boom'); return x.cleanUnused(); });
  assert.deepEqual(seen.sort(), [t.root, second].sort());
  assert.deepEqual(out.errors, ['p: boom']);
  r.reclaimed(out, 'Cleaned. ');
  assert.match(info[info.length - 1], /1 problem \(first: p: boom\)/);
  for (const k of [...r.folders.keys()]) r.removeFolder(k);
});

test('a project whose saved data cannot be read is announced and left alone', async () => {
  const make = await harness();
  const { r, root, store, t } = await project(make);
  await t.decide('accept', [{ path: 'a.txt' }]);
  r.removeFolder(root);
  const d = t.storeDir, good = fs.readFileSync(path.join(d, 'index.json'));
  fs.writeFileSync(path.join(d, 'undo.json'), 'garbage');
  const again = make(store); await again.addRoot(root, {});
  assert.ok(again.folders.get(root).tracker.readOnly);
  assert.ok(again.messages.some(m => m === 'p: saved review data could not be read, so Vetted will not save or delete anything for it. Decisions here are not remembered after a restart; use Reset Review History to start this project fresh.'));
  assert.equal(fs.readFileSync(path.join(d, 'undo.json'), 'utf8'), 'garbage');
  assert.deepEqual(fs.readFileSync(path.join(d, 'index.json')), good);
  for (const k of [...again.folders.keys()]) again.removeFolder(k);
});
