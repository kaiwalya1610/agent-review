'use strict';
// T4 verification against the real dist/walkthrough.cjs bundle under a complete VS Code stub.
const test = require('node:test'), assert = require('node:assert'), Module = require('module');
const fs = require('fs'), os = require('os'), path = require('path');

const bundlePath = path.join(__dirname, '../dist/walkthrough.cjs');

function makeEnv(files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vet-t4-')));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  let panelsCreated = 0, commentControllers = 0, activeEditor = undefined, revProvider = null;
  const visible = [], events = [];
  const disp = { dispose() {} }, on = () => disp;
  class Position { constructor(l, c) { this.line = l; this.character = c || 0; } }
  class Range { constructor(a, b, c, d) { this.start = new Position(a, b || 0); this.end = new Position(c, d || 0); } }
  class Selection extends Range { constructor(a, b, c, d) { super(a, b, c, d); this.active = new Position(c, d || 0); this.isEmpty = a === c && (b || 0) === (d || 0); } }
  class MarkdownString { constructor(v = '') { this.value = v; } }
  const makeUri = (scheme, fsPath, query = '') => ({ scheme, fsPath, path: fsPath, query, toString: () => `${scheme}:${fsPath}${query ? `?${query}` : ''}` });
  const docs = new Map();
  const openDoc = async u => {
    const uri = typeof u === 'string' ? makeUri('file', u) : u;
    if (docs.has(uri.toString())) return docs.get(uri.toString());
    if (uri.scheme === 'file') {
      const text = fs.readFileSync(uri.fsPath, 'utf8');
      const lines = text.split(/\r?\n/);
      const d = {
        uri, lineCount: lines.length, languageId: 'javascript', getText: () => text,
        lineAt: i => ({ text: lines[i] || '', range: new Range(i, 0, i, (lines[i] || '').length) }),
      };
      docs.set(uri.toString(), d);
      return d;
    }
    if (uri.scheme === 'walkthrough-rev' && revProvider) {
      const text = await revProvider.provideTextDocumentContent(uri);
      const lines = text.split(/\r?\n/);
      const d = {
        uri, lineCount: lines.length, languageId: 'javascript', getText: () => text,
        lineAt: i => ({ text: lines[i] || '', range: new Range(i, 0, i, (lines[i] || '').length) }),
      };
      docs.set(uri.toString(), d);
      return d;
    }
    throw new Error(`Cannot open ${uri.toString()}`);
  };
  const vs = {
    Position, Range, Selection, MarkdownString,
    Uri: {
      file: p => makeUri('file', p),
      from: o => makeUri(o.scheme || 'file', o.path || '', o.query || ''),
      joinPath: (u, ...xs) => makeUri(u.scheme, path.join(u.fsPath, ...xs)),
      parse: s => {
        const m = /^([a-z-]+):(?:\/\/)?([^?]+)(?:\?(.*))?$/.exec(s);
        return m ? makeUri(m[1], m[2], m[3] || '') : makeUri('file', s);
      },
    },
    Disposable: Object.assign(function (fn) { this.dispose = fn; }, { from: (...xs) => ({ dispose: () => xs.forEach(x => x && x.dispose && x.dispose()) }) }),
    ViewColumn: { One: 1, Two: 2, Beside: -2 },
    OverviewRulerLane: { Center: 2, Full: 7 },
    TextEditorRevealType: { InCenter: 2, AtTop: 3, InCenterIfOutsideViewport: 1 },
    ThemeColor: class {},
    extensions: { getExtension: () => undefined },
    env: { appName: 'Cursor' },
    comments: { createCommentController: () => { commentControllers++; return disp; } },
    window: {
      state: { focused: true },
      get visibleTextEditors() { return visible; },
      get activeTextEditor() { return activeEditor; },
      tabGroups: { activeTabGroup: { activeTab: null } },
      createTextEditorDecorationType: () => disp,
      createWebviewPanel: () => { panelsCreated++; return { webview: {}, dispose() {}, reveal() {}, onDidDispose: on, onDidReceiveMessage: on }; },
      onDidChangeVisibleTextEditors: on,
      onDidChangeActiveTextEditor: on,
      onDidChangeWindowState: on,
      showTextDocument: async (doc, opts) => {
        const ed = { document: doc, viewColumn: 1, visibleRanges: [{ start: { line: 0 }, end: { line: 30 } }], selection: new Selection(0, 0, 0, 0), setDecorations() {}, revealRange() {}, opts };
        const i = visible.findIndex(e => e.document.uri.toString() === doc.uri.toString());
        if (i >= 0) visible[i] = ed; else visible.push(ed);
        if (!opts || !opts.preserveFocus) activeEditor = ed;
        return ed;
      },
    },
    workspace: {
      workspaceFolders: [{ name: 'app', uri: makeUri('file', root) }],
      get textDocuments() { return [...docs.values()]; },
      getWorkspaceFolder: u => (u.fsPath.startsWith(root) ? { name: 'app', uri: makeUri('file', root) } : undefined),
      findFiles: async () => Object.keys(files).map(rel => makeUri('file', path.join(root, rel))),
      fs: { readFile: async u => fs.readFileSync(u.fsPath) },
      openTextDocument: openDoc,
      getConfiguration: () => ({ get: (_, d) => d }),
      createFileSystemWatcher: () => ({ onDidCreate: on, onDidDelete: on, onDidChange: on, dispose() {} }),
      registerTextDocumentContentProvider: (scheme, p) => { if (scheme === 'walkthrough-rev') revProvider = p; return disp; },
      onDidChangeWorkspaceFolders: on,
      onDidChangeConfiguration: on,
    },
    commands: {
      executeCommand: async (id, ...args) => {
        if (id === 'vscode.diff') {
          const [left, right] = args;
          const doc = await openDoc(right);
          const ed = { document: doc, viewColumn: 1, visibleRanges: [{ start: { line: 0 }, end: { line: 30 } }], selection: new Selection(0, 0, 0, 0), setDecorations() {}, revealRange() {} };
          visible.push(ed);
          return;
        }
        return [];
      },
    },
  };
  const load = Module._load; Module._load = (n, ...a) => (n === 'vscode' ? vs : load(n, ...a));
  delete require.cache[require.resolve(bundlePath)];
  const { createEmbeddedRuntime } = require(bundlePath);
  const rt = createEmbeddedRuntime({ publish: ev => events.push(ev) });
  return {
    root, rt, events,
    stats: () => ({ panelsCreated, commentControllers }),
    cleanup: () => { rt.dispose(); Module._load = load; },
  };
}

test('T4.01 & T4.02: missing second file keeps committed step; stale revision prevents skipping checkpoint', async () => {
  const env = makeEnv({ 'a.js': 'line1\nline2\nline3\nline4\nline5\n' });
  try {
    env.rt.actions.tour.start('Test', [
      { path: 'a.js', start: 1, end: 2, title: 'Step 1', ask: 'Will it run?', explain: ['Yes.'] },
      { path: 'missing.js', start: 1, end: 2, title: 'Step 2' },
    ]);
    const r1 = await env.rt.actions.goToStep(0);
    assert.equal(r1.step, 1);
    assert.equal(r1.answer, 'hidden');
    // Stale expected_revision is refused without revealing or advancing.
    const stale = await env.rt.actions.methods.tourStep({ action: 'next', expected_revision: r1.revision - 1 });
    assert.equal(stale.stale, true);
    assert.equal(env.rt.actions.tour.index, 0);
    // First valid next reveals WITHOUT changing step index.
    const rev = await env.rt.actions.methods.tourStep({ action: 'next', expected_revision: r1.revision });
    assert.equal(rev.answer, 'revealed');
    assert.equal(env.rt.actions.tour.index, 0);
    // Next moves to missing file: throws and leaves committed index at 0.
    await assert.rejects(() => env.rt.actions.goToStep(1), /File not found/);
    assert.equal(env.rt.actions.tour.index, 0);
    assert.equal(env.stats().panelsCreated, 0);
    assert.equal(env.stats().commentControllers, 0);
  } finally { env.cleanup(); }
});

test('T4.04 & T4.06: embedded dryRun preserves typed values, hides output until end; atomic annotate & bare current', async () => {
  const env = makeEnv({
    'inbox.js': 'function run(items) {\n  const q = [];\n  for (const it of items) {\n    if (it.unread)\n      q.push(it.id);\n  }\n  return q.length;\n}\n',
  });
  try {
    await env.rt.actions.methods.startTour({
      title: 'Filter',
      steps: [
        { path: 'inbox.js', start_line: 3, end_line: 5, title: 'Filter loop', explain: ['Checks unread.'] },
        { path: 'inbox.js', start_line: 7, end_line: 7, title: 'Return count', explain: ['Returns length.'] },
      ],
    });
    // Atomic annotate: second entry has out-of-range line -> NEITHER step changes!
    const bad = await env.rt.actions.methods.tourStep({
      action: 'annotate',
      steps: [
        { step: 1, explain: ['Should NOT apply'] },
        { step: 2, example: { say: 'bad', rows: [{ line: 2, what: 'outside', value: 'x' }] } },
      ],
    });
    assert.deepEqual(bad.annotated, []);
    assert.ok(bad.problems && bad.problems.length === 1);
    assert.deepEqual(env.rt.actions.tour.steps[0].explain, ['Checks unread.']);

    // Valid off-screen annotation updates step 2 and emits a tour event.
    const beforeEv = env.events.filter(e => e.type === 'tour').length;
    const ok = await env.rt.actions.methods.tourStep({
      action: 'annotate',
      steps: [{ step: 2, explain: ['Returns final count.'] }],
    });
    assert.deepEqual(ok.annotated, [2]);
    assert.ok(env.events.filter(e => e.type === 'tour').length > beforeEv);

    // Embedded dry run preserves typed values (number, boolean), repeated lines, hides output until last step.
    const dr = await env.rt.dryRun.start({
      path: 'inbox.js',
      start_line: 3,
      end_line: 5,
      inputs: { items: [{ id: 'A', unread: true }, { id: 'B', unread: false }] },
      steps: [
        { line: 4, values: { item: 'A', unread: true, count: 0 }, note: 'guard A' },
        { line: 5, values: { item: 'A', count: 1 }, note: 'append A' },
        { line: 4, values: { item: 'B', unread: false, count: 1 }, note: 'guard B' },
      ],
      output: { count: 1 },
    });
    assert.equal(dr.raw_values.unread, true);
    assert.equal(dr.raw_values.count, 0);
    assert.equal(dr.output, undefined);
    // Advance to step 2; bare `current` must NOT reset or clear the dry run!
    await env.rt.dryRun.step({ action: 'next' });
    const cur = await env.rt.actions.methods.tourStep({ action: 'current' });
    assert.equal(cur.dry_run_state.step, 2);
    assert.equal(cur.dry_run_state.raw_values.count, 1);
    // Step 3 (repeated line 4): false stays Boolean and output appears at the end.
    const last = await env.rt.dryRun.step({ action: 'next' });
    assert.equal(last.line, 4);
    assert.equal(last.raw_values.unread, false);
    assert.deepEqual(last.raw_output, { count: 1 });
    assert.equal(env.stats().panelsCreated, 0);
  } finally { env.cleanup(); }
});

test('T4.05: embedded ArchitectureMap emits scopedView with cycle detection and missing start', async () => {
  const env = makeEnv({
    'a.js': 'import { b } from "./b.js";\nexport const a = () => b();\n',
    'b.js': 'import { a } from "./a.js";\nexport const b = () => a();\n',
  });
  try {
    await env.rt.map.show({ level: 'files' });
    const sv = env.rt.map.scopedView('a.js');
    assert.equal(sv.focusId, 'a.js');
    assert.equal(sv.hasCycle, true);
    assert.ok(sv.edges.some(e => e.cycle));
    const missing = env.rt.map.scopedView('does-not-exist.js');
    assert.equal(missing.missingStart, 'does-not-exist.js');
    assert.equal(env.stats().panelsCreated, 0);
  } finally { env.cleanup(); }
});

test('T4.08: four-stop Reject walkthrough fixture emits zero review commands', async () => {
  const env = makeEnv({
    'sidebar.js': 'function renderCard() { return "Reject"; }\n',
    'extension.js': 'function resolveChange(cid, at) { return cid && at >= 0; }\n',
    'tracker.js': 'function apply(action) { return action === "reject" ? 10 : 20; }\n',
    'undo.js': 'function saveUndo(entry) { return [entry]; }\n',
  });
  try {
    await env.rt.actions.methods.startTour({
      title: 'When I click Reject, which copy changes?',
      scenario: 'config.js limit 10 -> 20',
      steps: [
        { path: 'sidebar.js', start_line: 1, end_line: 1, title: '1 · Which edit did I pick?', explain: ['Sends cid and position.'] },
        { path: 'extension.js', start_line: 1, end_line: 1, title: '2 · Is it still the same edit?', explain: ['Verifies cid and at; refuses stale edit.'] },
        { path: 'tracker.js', start_line: 1, end_line: 1, title: '3 · Who changes the file?', explain: ['Tracker restores 10 on disk; accepted stays 10.'] },
        { path: 'undo.js', start_line: 1, end_line: 1, title: '4 · Why did the badge clear?', explain: ['Undo recorded; copies match.'] },
      ],
    });
    for (let i = 0; i < 3; i++) await env.rt.next();
    assert.equal(env.rt.actions.tour.index, 3);
    assert.equal(env.events.some(e => e.type === 'review'), false);
    assert.equal(env.stats().panelsCreated, 0);
  } finally { env.cleanup(); }
});

test('T4.07: all four tour generators run in embedded runtime with zero panels and preserve ordering/kind', async () => {
  const { execFileSync } = require('child_process');
  const env = makeEnv({
    'app.js': 'function boom() {\n  throw new Error("bad");\n}\nfunction caller() {\n  return boom();\n}\ncaller();\n',
  });
  const g = (...a) => execFileSync('git', ['-C', env.root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' });
  try {
    g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'init');
    fs.writeFileSync(path.join(env.root, 'app.js'), 'function boom() {\n  throw new Error("worse");\n}\nfunction caller() {\n  return boom();\n}\ncaller();\n');
    const diffRes = await env.rt.actions.methods.startDiffTour({ base: 'HEAD' });
    assert.equal(env.rt.actions.tour.kind, 'diff');
    assert.ok(diffRes.total >= 1);

    // History tour uses walkthrough-rev URI, never conflating with working file.
    const histRes = await env.rt.actions.methods.startHistoryTour({ path: 'app.js', symbol: 'boom' });
    assert.equal(env.rt.actions.tour.kind, 'history');
    assert.ok(histRes.total >= 1);
    assert.ok(env.rt.actions.tour.steps.every(s => !s.uri || String(s.uri).startsWith('walkthrough-rev:')));

    const stackRes = await env.rt.actions.methods.startStackTraceTour({
      trace: `Error: worse\n    at boom (${path.join(env.root, 'app.js')}:2:9)\n    at caller (${path.join(env.root, 'app.js')}:5:10)\n`,
    });
    assert.equal(env.rt.actions.tour.kind, 'stacktrace');
    assert.ok(stackRes.total >= 1);

    const dfRes = await env.rt.actions.methods.startDataFlowTour({ path: 'app.js', line: 5, expression: 'boom' });
    assert.equal(env.rt.actions.tour.kind, 'dataflow');
    assert.ok(dfRes.total >= 1);
    assert.equal(env.stats().panelsCreated, 0);
  } finally { env.cleanup(); }
});
