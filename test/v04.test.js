'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const { diff, acceptLines, rejectLines, hunkKey } = require('../src/diff');
const { riskReport, categorize, formatFeedbackPrompt } = require('../src/summary');
const { annotateHunks, scanSymbols } = require('../src/symbols');
const { Tracker } = require('../src/tracker');
const { pageScript } = require('../src/sidebar');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-v04-')));
const git = (root, ...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' }).toString();

async function setup(files, isGit = false) {
  const dir = tmp(), root = path.join(dir, 'p'), storeDir = path.join(dir, 's');
  fs.mkdirSync(root);
  const w = (p, t) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), t); };
  for (const [p, t] of Object.entries(files)) w(p, t);
  if (isGit) { git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init'); }
  const open = async o => { const t = new Tracker({ root, storeDir }); await t.start(o); return t; };
  return { dir, root, storeDir, w, open, r: p => fs.readFileSync(path.join(root, p), 'utf8'), t: await open() };
}

test('diff boundary shifting aligns inserted functions cleanly on blank lines', () => {
  const oldText = 'function a() {\n  return 1;\n}\n\nfunction c() {\n  return 3;\n}\n';
  const newText = 'function a() {\n  return 1;\n}\n\nfunction b() {\n  return 2;\n}\n\nfunction c() {\n  return 3;\n}\n';
  const [h] = diff(oldText, newText);
  assert.ok(h.newText.startsWith('function b()'), JSON.stringify(h.newText));
});

test('acceptLines & rejectLines handle partial hunk selections on modified, created, and original sides', () => {
  // Pure insertion: accept middle lines 2..3
  const base = 'a\nz\n', cur = 'a\n1\n2\n3\n4\nz\n';
  const acc = acceptLines(base, cur, 2, 3, 'modified');
  assert.equal(acc.baseline, 'a\n2\n3\nz\n');
  assert.equal(diff(acc.baseline, cur).length, 2);

  // Pure insertion: reject middle lines 2..3
  const rej = rejectLines(base, cur, 2, 3, 'modified');
  assert.equal(rej.current, 'a\n1\n4\nz\n');

  // Replacement hunk: accept only first added line, reject only last added line
  const b2 = 'top\nold1\nold2\nend\n', c2 = 'top\nnew1\nnew2\nnew3\nend\n';
  const rA = acceptLines(b2, c2, 1, 1, 'modified');
  assert.equal(rA.baseline, 'top\nnew1\nold1\nold2\nend\n');
  const rR = rejectLines(b2, c2, 3, 3, 'modified');
  assert.equal(rR.current, 'top\nnew1\nnew2\nend\n');

  // Original side (red deleted lines): restore only 1 deleted line, accept deletion of another
  const b3 = 'top\ndel1\ndel2\ndel3\nend\n', c3 = 'top\nend\n';
  const restoreOne = rejectLines(b3, c3, 2, 2, 'original');
  assert.equal(restoreOne.current, 'top\ndel2\nend\n');
  const acceptDelOne = acceptLines(b3, c3, 2, 2, 'original');
  assert.equal(acceptDelOne.baseline, 'top\ndel1\ndel3\nend\n');
});

test('tiered riskReport catches multiple matches per line, structural files, and filters test noise', () => {
  const hs = diff('', '// TODO: remove console.log(api_key)\ncur.execute("DROP TABLE users")\n');
  const rep = riskReport('src/db.py', hs, 'modified', 10);
  assert.equal(rep.level, 'critical');
  const labels = rep.labels.map(x => x.toLowerCase());
  assert.ok(labels.includes('api_key'));
  assert.ok(labels.includes('drop table'));
  assert.ok(labels.includes('console.log'));
  assert.ok(labels.includes('todo'));
  assert.ok(rep.byHunk[0].length >= 4);

  // Test file suppresses console.log and dummy password noise, keeps .only()
  const testHs = diff('', 'console.log(password)\nit.only("x", () => {})\n');
  const testRep = riskReport('test/auth.test.js', testHs, 'modified', 5);
  assert.equal(testRep.level, 'hygiene');
  assert.deepEqual(testRep.labels, ['.only']);

  // Structural risk: workflow & package.json
  assert.equal(riskReport('.github/workflows/ci.yml', diff('a\n', 'b\n'), 'modified').level, 'critical');
  assert.equal(riskReport('package.json', diff('a\n', 'b\n'), 'modified').level, 'caution');
  assert.equal(categorize('migrations/001_init.sql'), 'data');
  assert.equal(categorize('src/app.test.ts'), 'test');

  const prompt = formatFeedbackPrompt([{ path: 'src/auth.js', lineStart: 9, lineEnd: 14, symbol: 'verify', note: 'keep strict check', snippet: 'verify=False' }]);
  assert.match(prompt, /`src\/auth\.js` \(lines 10-15, `verify`\)/);
  assert.match(prompt, /keep strict check/);
});

test('symbols annotate hunks via regex fallback and VS Code DocumentSymbol trees', () => {
  const src = 'class AuthService {\n  validate(tok) {\n    return true;\n  }\n}\n\nfunction helper() {\n  return 1;\n}\n';
  assert.ok(scanSymbols(src).some(s => s.name === 'AuthService'));
  const hs = diff(src, src.replace('return true;', 'return !!tok;').replace('return 1;', 'return 2;'));
  const ann = annotateHunks(hs, src.replace('return true;', 'return !!tok;').replace('return 1;', 'return 2;'));
  assert.equal(ann[0].symbol, 'AuthService.validate');
  assert.equal(ann[1].symbol, 'helper');
  assert.match(ann[0].preview, /return !!tok/);
});

test('tracker: SHA undo/redo persists compactly, preserves original time group, and supports selective undo', async () => {
  const x = await setup({ 'a.txt': '1\n2\n3\n4\n', 'b.txt': 'x\ny\n' });
  x.w('a.txt', '1\nA\n3\n4\n');
  await x.t.changed(['a.txt']);
  const origTimeA = x.t.times.get('a.txt');
  await new Promise(r => setTimeout(r, 25));
  x.w('b.txt', 'x\nB\n');
  await x.t.changed(['b.txt']);

  await x.t.decide('accept', [{ path: 'a.txt' }], { batchId: 'batch-1' });
  await x.t.decide('reject', [{ path: 'b.txt' }], { batchId: 'batch-2' });
  assert.equal(x.t.stats.accepted, 1);
  assert.equal(x.t.stats.rejected, 1);

  // Selective undo of batch-1 (older entry!) while batch-2 stays intact
  const u1 = await x.t.undo('batch-1');
  assert.equal(u1.count, 1);
  assert.equal(x.t.has('a.txt'), true);
  assert.equal(x.t.has('b.txt'), false);
  assert.equal(x.t.times.get('a.txt'), origTimeA); // restored to original batch time!
  assert.equal(x.t.redoStack.length, 1);

  // Reload from disk and verify undo & redo survive prune()!
  const t2 = await x.open();
  assert.equal(t2.undoStack.length, 1);
  assert.equal(t2.redoStack.length, 1);
  const rd = await t2.redo();
  assert.equal(rd.count, 1);
  assert.equal(t2.has('a.txt'), false);

  // Verify SHA undo.json stays tiny even after large edits
  const undoSize = fs.statSync(path.join(x.storeDir, 'undo.json')).size;
  assert.ok(undoSize < 10000, `expected compact SHA undo.json, got ${undoSize} bytes`);
});

test('tracker: git-tracked files in build/ and target/ are reviewed, and committed hash is recorded', async () => {
  const x = await setup({ '.gitignore': 'dist/\n', 'src/target/parser.js': 'v1\n', 'app/build/step.py': 'p1\n' }, true);
  x.w('src/target/parser.js', 'v2\n');
  x.w('app/build/step.py', 'p2\n');
  x.w('dist/bundle.js', 'ignored\n');
  git(x.root, 'commit', '-qam', 'agent update parser');
  await x.t.changed(['src/target/parser.js', 'app/build/step.py', 'dist/bundle.js']);
  assert.deepEqual(x.t.pendingPaths(), ['app/build/step.py', 'src/target/parser.js']);
  const c = x.t.committed.get('src/target/parser.js');
  assert.ok(c && c.hash.length === 7 && /agent update parser/.test(c.subject));
});

test('tracker: selection-level decide on modified and created files + adopt pre-existing file', async () => {
  const x = await setup({ 'a.txt': 'top\nend\n' });
  x.w('a.txt', 'top\nL1\nL2\nL3\nend\n');
  await x.t.changed(['a.txt']);
  await x.t.decide('accept', [{ path: 'a.txt', selection: { start: 1, end: 1, side: 'modified' } }]);
  assert.equal(await x.t.base('a.txt'), 'top\nL1\nend\n');
  await x.t.decide('reject', [{ path: 'a.txt', selection: { start: 3, end: 3, side: 'modified' } }]);
  assert.equal(x.r('a.txt'), 'top\nL1\nL2\nend\n');

  // Partial accept/reject on a created file
  x.w('new.txt', 'keep\ndrop\n');
  await x.t.changed(['new.txt']);
  await x.t.decide('reject', [{ path: 'new.txt', selection: { start: 1, end: 1, side: 'modified' } }]);
  assert.equal(x.r('new.txt'), 'keep\n');
  assert.equal(x.t.kind('new.txt'), 'created');

  // Adopt an unreviewable file
  x.t.others.set('pre.txt', '1:1');
  x.w('pre.txt', 'initial\n');
  const ok = await x.t.adopt('pre.txt');
  assert.equal(ok, true);
  x.w('pre.txt', 'updated\n');
  await x.t.changed(['pre.txt']);
  assert.ok(x.t.has('pre.txt'));
});

test('sidebar: expands hunks, filters, toggles tree view, formats time=0 as Earlier, renders recap card', () => {
  class N {
    constructor(t) { this.tag = t; this.kids = []; this.dataset = {}; this.style = {}; this.attrs = {}; this.className = ''; this._t = ''; this.value = ''; }
    set textContent(v) { this._t = String(v); this.kids = []; }
    get textContent() { return this._t + this.kids.map(k => typeof k === 'string' ? k : k.textContent).join(''); }
    set innerHTML(v) { throw new Error('innerHTML used'); }
    append(...k) { this.kids.push(...k); }
    replaceChildren() { this.kids = []; }
    setAttribute(k, v) { this.attrs[k] = v; }
    focus() { doc.activeElement = this; }
    all() { return [this, ...this.kids.filter(k => k instanceof N).flatMap(k => k.all())]; }
  }
  const root = new N('main'), sent = []; let handler;
  const doc = {
    activeElement: null,
    getElementById: id => id === 'root' ? root : root.all().find(n => n.id === id),
    createElement: t => new N(t), createElementNS: (ns, t) => new N(t),
    querySelector: () => root.all().find(n => n.className === 'name'),
    querySelectorAll: q => root.all().filter(n => q === 'button' ? n.tag === 'button' : n.tag === 'details' && n.open),
  };
  new Function('document', 'window', 'acquireVsCodeApi', pageScript())(doc, { addEventListener: (k, f) => { handler = f; } }, () => ({ postMessage: m => sent.push(m) }));
  const click = key => root.all().find(n => n.dataset.key === key).onclick();

  handler({
    data: {
      decided: 2, total: 5, tracking: true, writing: true, canUndo: true, canRedo: true,
      stats: { accepted: 1, rejected: 1 },
      notices: [{ text: 'old.csv: was here before tracking', id: 'r\0old.csv', canAdopt: true }],
      ignored: [], notes: [{ id: 'n1', path: 'a.py', lineStart: 4, note: 'fix retry' }],
      history: [{ id: 'b1', label: 'Accepted a.py (1 change)', time: 0 }],
      groups: [{
        time: 0,
        files: [{
          id: 'r\0a.py', name: 'a.py', dir: 'src', where: '', kind: 'modified', category: 'source',
          added: 4, removed: 1, changes: 1, edits: 3, committed: { hash: 'abc1234', subject: 'wip' },
          deferred: false, flags: ['DROP TABLE'], riskLevel: 'critical', active: false,
          hunks: [{ index: 0, symbol: 'runQuery', lineStart: 10, lineEnd: 13, added: 4, removed: 1, preview: 'DROP TABLE x', risks: [{ level: 'critical', label: 'DROP TABLE' }] }],
        }],
      }],
    },
  });

  const text = root.textContent;
  assert.match(text, /Agent writing/);
  assert.match(text, /Earlier, 1 file/);
  assert.match(text, /commit abc1234/);
  assert.match(text, /3x/);
  assert.match(text, /HIGH · DROP TABLE/);
  assert.match(text, /Rejection feedback/);

  // Expand hunks -> click hunk accept -> click redo -> click adopt -> click copyFeedback
  click('expand|r\0a.py');
  assert.match(root.textContent, /runQuery · L11-14/);
  click('acceptHunk|r\0a.py');
  click('redo|');
  click('adopt|r\0old.csv');
  click('copyFeedback|');
  assert.deepEqual(sent.map(m => m.type), ['ready', 'acceptHunk', 'redo', 'adopt', 'copyFeedback']);

  // Recap card when all changes finished
  handler({
    data: {
      decided: 5, total: 5, tracking: true, canUndo: true, canRedo: false,
      recap: { filesReviewed: 5, accepted: 4, rejected: 1, notesCount: 1, flaggedInspected: 2, openChecks: 3, testFilesChanged: 1, addedKept: 40, addedReverted: 10, risksCaught: 1 },
      notices: [], ignored: [], notes: [], history: [], groups: [],
    },
  });
  assert.match(root.textContent, /Review complete/);
  assert.match(root.textContent, /5 files reviewed · 4 changes accepted · 1 change rejected · 1 feedback note/);
  assert.match(root.textContent, /3 suggested checks still open/);
  click('manageStorage|');
  assert.equal(sent.at(-1).type, 'manageStorage');
});

test('annotated keys are the per-hunk keys, also for identical changes', () => {
  const after = 'a\nB\nc\na\nB\nc\nd\nE\n';
  const hs = diff('a\nb\nc\na\nb\nc\nd\ne\n', after);
  assert.deepEqual(annotateHunks(hs, after).map(a => a.key), hs.map(h => hunkKey(h, hs)));
});
