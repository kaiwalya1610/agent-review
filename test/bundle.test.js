'use strict';
// Verifies the built dist/walkthrough.cjs bundle load cleanly under a VS Code stub.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), path = require('path');

const bundlePath = path.join(__dirname, '../dist/walkthrough.cjs');

function makeStub() {
  let commentControllers = 0, panelsCreated = 0;
  const disp = { dispose() {} }, on = () => disp;
  class Range { constructor(a, b, c, d) { this.start = { line: a, character: b || 0 }; this.end = { line: c, character: d || 0 }; } }
  class Position { constructor(l, c) { this.line = l; this.character = c; } }
  class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = new Position(c, d || 0); } }
  const uri = p => ({ scheme: 'file', fsPath: p, toString: () => `file://${p}` });
  const vs = {
    Range, Position, Selection,
    Uri: { file: uri, parse: s => uri(s.replace(/^file:\/\//, '')) },
    Disposable: Object.assign(function (fn) { this.dispose = fn; }, { from: (...xs) => ({ dispose: () => xs.forEach(x => x && x.dispose && x.dispose()) }) }),
    ViewColumn: { One: 1, Two: 2, Beside: -2 },
    OverviewRulerLane: { Center: 2, Full: 7 },
    TextEditorRevealType: { InCenter: 2, InCenterIfOutsideViewport: 1 },
    ThemeColor: class {},
    env: { appName: 'Cursor' },
    comments: { createCommentController: () => { commentControllers++; return { dispose() {} }; } },
    window: {
      state: { focused: true },
      visibleTextEditors: [],
      activeTextEditor: undefined,
      tabGroups: { activeTabGroup: { activeTab: null } },
      createTextEditorDecorationType: () => disp,
      createWebviewPanel: () => { panelsCreated++; return { webview: {}, dispose() {}, reveal() {}, onDidDispose: on }; },
      onDidChangeVisibleTextEditors: on,
      onDidChangeActiveTextEditor: on,
      onDidChangeWindowState: on,
    },
    workspace: {
      workspaceFolders: [],
      getConfiguration: () => ({ get: (_, d) => d }),
      createFileSystemWatcher: () => ({ onDidCreate: on, onDidDelete: on, onDidChange: on, dispose() {} }),
      registerTextDocumentContentProvider: on,
      onDidChangeWorkspaceFolders: on,
      onDidChangeConfiguration: on,
    },
  };
  return { vs, getStats: () => ({ commentControllers, panelsCreated }) };
}

test('dist/walkthrough.cjs exists and loads with zero comments or panels', async () => {
  assert.ok(fs.existsSync(bundlePath), 'dist/walkthrough.cjs missing');
  assert.doesNotMatch(fs.readFileSync(bundlePath, 'utf8'), /BridgeServer|visualRequestsV1|createServer\(/);
  const stub = makeStub();
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? stub.vs : load(n, ...a));
  try {
    const mod = require(bundlePath);
    assert.equal(typeof mod.createEmbeddedRuntime, 'function');
    const subs = [];
    const rt = mod.createEmbeddedRuntime({ context: { subscriptions: subs } });
    assert.ok(rt.windowId && rt.windowId.length >= 16);
    assert.equal(stub.getStats().commentControllers, 0);
    assert.equal(stub.getStats().panelsCreated, 0);
    rt.dispose();
  } finally {
    Module._load = load;
  }
});

test('embedded runtime exposes local methods and excludes bridge and request callbacks', async () => {
  const stub = makeStub();
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? stub.vs : load(n, ...a));
  try {
    delete require.cache[require.resolve(bundlePath)];
    const { createEmbeddedRuntime } = require(bundlePath);
    const rt = createEmbeddedRuntime();
    for (const name of ['startBridge', 'stopBridge', 'isBridgeRunning', 'hasLegacyConflict']) {
      assert.equal(rt[name], undefined);
    }
    for (const name of ['getWalkthroughRequest', 'submitWalkthrough']) {
      await assert.rejects(rt.callMethod(name, {}), /Unknown method/);
    }
    rt.dispose();
  } finally {
    Module._load = load;
  }
});

test('manual selection stop opens exact range and local callMethod preserves the tour', async () => {
  const os = require('os');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-b-')));
  const filePath = path.join(tmp, 'sample.js');
  const text = 'line1\nline2\nline3\nline4\n';
  fs.writeFileSync(filePath, text);
  const shown = [];
  const stub = makeStub();
  stub.vs.workspace.workspaceFolders = [{ name: 'p', uri: stub.vs.Uri.file(tmp) }];
  stub.vs.workspace.getWorkspaceFolder = () => stub.vs.workspace.workspaceFolders[0];
  stub.vs.workspace.openTextDocument = async u => {
    const lines = fs.readFileSync(u.fsPath, 'utf8').split('\n');
    return { uri: u, lineCount: lines.length, getText: () => lines.join('\n'), lineAt: i => ({ text: lines[i] || '', range: new stub.vs.Range(i, 0, i, (lines[i] || '').length) }) };
  };
  stub.vs.window.showTextDocument = async (doc, opts) => {
    const ed = { document: doc, visibleRanges: [{ start: { line: 0 }, end: { line: 30 } }], selection: null, setDecorations() {}, revealRange() {} };
    shown.push({ doc, opts, ed });
    return ed;
  };
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? stub.vs : load(n, ...a));
  try {
    delete require.cache[require.resolve(bundlePath)];
    const { createEmbeddedRuntime } = require(bundlePath);
    const rt = createEmbeddedRuntime();
    const summary = await rt.startManualSelectionStop({ path: 'sample.js', startLine: 2, endLine: 3, title: 'Check line 2-3' });
    assert.equal(summary.step, 1);
    assert.equal(summary.total, 1);
    assert.deepEqual(await rt.callMethod('tourStep', { action: 'current' }), await rt.actions.methods.tourStep({ action: 'current' }));
    assert.equal(shown.length, 1);
    assert.equal(shown[0].doc.uri.fsPath, filePath);
    assert.deepEqual(rt.highlighter.rangesFor(shown[0].doc.uri).map(r => [r.start, r.end]), [[2, 3]]);
    assert.equal(stub.getStats().commentControllers, 0);
    assert.equal(stub.getStats().panelsCreated, 0);
    const show = stub.vs.window.showTextDocument;
    stub.vs.window.showTextDocument = async (...args) => {
      rt.endTour();
      return show(...args);
    };
    await rt.goto(0);
    assert.deepEqual(rt.highlighter.files(), []);
    assert.equal(rt.actions.tour.index, -1);
    rt.dispose();
  } finally {
    Module._load = load;
  }
});
