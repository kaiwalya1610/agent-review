'use strict';
const test = require('node:test'), assert = require('node:assert');
const { Sidebar, client, pageScript, CSS } = require('../src/sidebar');
// A tiny stand-in for the page, enough to draw, click, type and press keys. It runs pageScript(), the exact text the webview gets.
function page(kept) {
  class N { constructor(t) { this.tag = t; this.kids = []; this.dataset = {}; this.style = {}; this.attrs = {}; this.className = ''; this._t = ''; this.value = ''; this.selectionStart = null; this.selectionEnd = null; }
    set textContent(v) { this._t = String(v); this.kids = []; } get textContent() { return this._t + this.kids.map(k => typeof k === 'string' ? k : k.textContent).join(''); }
    set innerHTML(v) { throw new Error('innerHTML used'); }
    append(...k) { this.kids.push(...k); }
    // Some engines fire blur on the focused node while a redraw removes it: let that happen, so the page has to cope.
    replaceChildren() { const a = doc.activeElement; if (a && a.onblur && this.all().includes(a)) a.onblur({}); this.kids = []; } setAttribute(k, v) { this.attrs[k] = String(v); } focus() { doc.activeElement = this; }
    setSelectionRange(s, e) { this.selectionStart = s; this.selectionEnd = e; } scrollIntoView() { win.scrolledTo = this; }
    contains(n) { return this.all().includes(n); }
    all() { return [this, ...this.kids.filter(k => k instanceof N).flatMap(k => k.all())]; } }
  // One handler per event name, as in a real page: a later listener for another event must not replace the message handler.
  const listeners = {}, docListeners = {};
  const win = { addEventListener: (k, f) => { listeners[k] = f; }, scrollTo: (x, y) => { win.at = y; } }, root = new N('main'), live = new N('div'), sent = [];
  const doc = { activeElement: null, getElementById: id => id === 'root' ? root : id === 'ar-live' ? live : root.all().find(n => n.id === id), createElement: t => new N(t), createElementNS: (ns, t) => new N(t), addEventListener: (k, f) => { docListeners[k] = f; }, querySelector: () => root.all().find(n => n.className === 'name'), querySelectorAll: q => root.all().filter(n => q === 'button' ? n.tag === 'button' : n.tag === 'details' && n.open) };
  new Function('document', 'window', 'acquireVsCodeApi', pageScript())(doc, win, () => ({ postMessage: m => sent.push(m), getState: () => kept, setState: v => { win.saved = v; } }));
  const find = (type, id) => root.all().find(n => n.dataset.key === `${type}|${id || ''}`);
  const byKey = k => root.all().find(n => n.dataset.key === k);
  // Keys travel like in a page: the focused node first, then the document unless it stopped them.
  const press = (node, k, extra) => {
    const e = { key: k, target: { tagName: node.tag.toUpperCase(), dataset: node.dataset }, stopped: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    if (node.onkeydown) node.onkeydown(e);
    if (!e.stopped) docListeners.keydown(e);
    return e;
  };
  return { root, sent, doc, win, live, find, byKey, press, listeners, connected: n => root.all().includes(n),
    draw: data => listeners.message({ data }), click: (type, id) => find(type, id).onclick(), clickKey: k => byKey(k).onclick(),
    key: (k, extra) => docListeners.keydown({ key: k, target: { tagName: 'DIV' }, preventDefault() {}, ...extra }),
    type: (node, text, sel) => { node.value = text; node.selectionStart = sel ? sel[0] : text.length; node.selectionEnd = sel ? sel[1] : text.length; node.oninput({}); },
    blur: node => { if (doc.activeElement === node) doc.activeElement = null; if (node.onblur) node.onblur({}); } };
}
const file = o => ({ id: 'r\0a.py', name: '<img src=x onerror=1>.py', dir: 'src', where: '', kind: 'modified', added: 2, removed: 1, changes: 2, flags: ['token'], active: false, ...o });
const state = o => ({ decided: 4, total: 9, tracking: true, notices: [], ignored: [], canUndo: true, groups: [{ time: 1, files: [file()] }], ...o });
const hunk = o => ({ index: 0, cid: 'c1', at: 7, symbol: 'add', lineStart: 1, lineEnd: 1, added: 1, removed: 1, preview: 'return a + b', risks: [], state: { seen: false, deferred: false, updated: false }, ...o });
const card = o => ({
  cid: 'c1', at: 12, fileId: 'r\0a.py', path: 'src/pay.js', label: 'pay.js', symbol: 'calcDiscount()', title: 't', lines: 'Lines 84–91', change: 'modified',
  what: 'Discount now rounds down', before: ['return Math.round(x)'], after: ['return Math.floor(x)'], behavior: 'Totals can drop by one cent', structural: false,
  related: { items: [{ cid: 'c9', label: 'checkout.js:42', relation: 'reference', exact: true, symbol: 'checkout' }, { cid: 'c8', label: 'pay.test.js:3', relation: 'filename', exact: false, symbol: '' }], testsInDiff: false },
  checks: [{ key: 'k1', text: 'Confirm rounding in <b>tax</b>', checked: false }, { key: 'k2', text: 'Check refunds', checked: true }],
  risks: [{ key: 'r1', level: 'critical', label: 'eval', trigger: '<script>eval(x)</script>', line: 3, why: 'Runs arbitrary code', verify: 'Check the input source', checked: false, count: 2 }],
  state: { seen: true, deferred: false, updated: true }, position: { index: 2, total: 14 }, canBack: true, ...o });
const guided = o => state({ guide: { active: true, index: 2, total: 14, cid: 'c1', done: '' }, card: card(), ...o });
const sentTypes = p => p.sent.map(m => m.type);

test('draws header, progress, file names as text, and flags', () => {
  const p = page(); p.draw(state({ totals: { files: 12, changes: 34, added: 482, removed: 126 } })); const t = p.root.textContent;
  assert.match(t, /VETTED/); assert.match(t, /12 files · 34 changes/); assert.match(t, /\+482/); assert.match(t, /−126/); assert.match(t, /4\/9/);
  const bar = p.root.all().find(n => n.attrs.role === 'progressbar'); assert.equal(bar.attrs['aria-valuetext'], '4 of 9 decided');
  assert.ok(t.includes('<img src=x onerror=1>.py')); assert.match(t, /check/); assert.match(t, /\+2 −1 · 2 changes · src/);
});
test('buttons send only the action and the file id; bulk accept only from a briefing, bulk reject nowhere', () => {
  const p = page(); p.draw(state({ ignored: [{ id: 'r\0l', name: 'l' }] })); for (const a of ['accept', 'reject', 'ignore', 'open']) p.click(a, 'r\0a.py'); p.click('undo'); p.click('unignore', 'r\0l');
  assert.deepEqual(sentTypes(p), ['ready', 'accept', 'reject', 'ignore', 'open', 'undo', 'unignore']);
  const keys = p.root.all().map(n => n.dataset.key || ''); assert.ok(!keys.some(k => /^(acceptAll|rejectAll|acceptGroup|rejectGroup)\|/.test(k)));
  assert.ok(!/rejectAll|acceptGroup|rejectGroup/.test(pageScript()));
});
test('gear sends manageStorage, ellipsis sends moreActions, and both have aria-labels', () => {
  const p = page(); p.draw(state({ groups: [] }));
  assert.equal(p.find('manageStorage').attrs['aria-label'], 'Manage review storage'); assert.equal(p.find('moreActions').attrs['aria-label'], 'More actions');
  p.click('manageStorage'); p.click('moreActions'); assert.deepEqual(sentTypes(p), ['ready', 'manageStorage', 'moreActions']);
});
test('empty state, notices, and focus stays put on redraw', () => {
  const p = page(); p.draw(state({ groups: [], canUndo: false, notices: ['x: over 1 MB'] })); assert.match(p.root.textContent, /No agent changes/); assert.match(p.root.textContent, /over 1 MB/);
  p.draw(state()); const b = p.root.all().find(n => n.dataset.key === 'accept|r\0a.py'); p.doc.activeElement = b; p.draw(state()); assert.equal(p.doc.activeElement.dataset.key, 'accept|r\0a.py'); assert.notEqual(p.doc.activeElement, b);
});
test('old-shape state (no totals, overview, guide, card, hunk state) still renders', () => {
  const p = page(); p.draw(state({ groups: [{ time: 0, files: [file({ hunks: [{ index: 0, symbol: 's', lineStart: 1, lineEnd: 1, added: 1, removed: 0 }] })] }] }));
  assert.match(p.root.textContent, /1 file · 9 changes/); assert.ok(p.find('guidedStart')); assert.ok(!/REVIEW OVERVIEW/.test(p.root.textContent));
  p.click('expand', 'r\0a.py'); assert.ok(p.find('openHunk', 'r\0a.py'));
});
test('each hunk has a Why button that asks for its own picture, and w is a shortcut for the picked file', () => {
  const p = page();
  p.draw(state({ groups: [{ time: 1, files: [file({ hunks: [hunk(), hunk({ index: 1, cid: 'c2', at: 9, lineStart: 5, lineEnd: 5 })] })] }] }));
  p.click('expand', 'r\0a.py');
  const why = p.root.all().filter(n => n.dataset.key === 'visualizeChange|r\0a.py');
  assert.equal(why.length, 2); assert.equal(why[0].textContent, 'Why'); assert.equal(p.root.all().filter(n => n.dataset.key === 'explainHunk|r\0a.py').length, 0);
  why[0].onclick(); assert.deepEqual(p.sent.at(-1), { type: 'visualizeChange', id: 'r\0a.py', index: 0, cid: 'c1', at: 7 });
  why[1].onclick(); assert.deepEqual(p.sent.at(-1), { type: 'visualizeChange', id: 'r\0a.py', index: 1, cid: 'c2', at: 9 }); // the second row asks for the second change
  for (const t of ['openHunk', 'acceptHunk', 'rejectHunk', 'rejectHunkNote']) { p.root.all().filter(n => n.dataset.key === `${t}|r\0a.py`)[0].onclick(); assert.deepEqual(p.sent.at(-1), { type: t, id: 'r\0a.py', index: 0, cid: 'c1', at: 7 }); }
  assert.match(String(client), /case 'w': if \(sel\) api\.postMessage\(\{ type: 'visualizeFile', id: sel\.id \}\)/);
  assert.ok(!/index: 0 \}\)/.test(pageScript())); // no hunk is guessed for a file
});
test('hunk rows show state tags', () => {
  const p = page();
  p.draw(state({ groups: [{ time: 1, files: [file({ hunks: [hunk({ state: { seen: true, deferred: false, updated: true } }), hunk({ index: 1, cid: 'c2', state: { seen: true, deferred: true, updated: false } })] })] }] }));
  p.click('expand', 'r\0a.py'); const t = p.root.textContent; assert.match(t, /UPDATED/); assert.match(t, /SEEN/); assert.match(t, /DEFERRED/);
  const dot = p.root.all().find(n => n.attrs.role === 'img'); assert.equal(dot.attrs['aria-label'], 'Has unseen or updated changes');
});
test('overview counts only list non-zero rows and clicking one filters the list to those cids', () => {
  const z = { count: 0, ids: [] };
  const ov = { functionsModified: { count: 2, ids: ['c1', 'c2'] }, functionsAdded: z, functionsRemoved: z, conditions: { count: 1, ids: ['c3'] }, configChanges: z, dependencyChanges: z, testFiles: z, deletedCode: z, risks: { high: { count: 1, ids: ['c3'] }, medium: z, low: z } };
  const A = file({ id: 'A', name: 'A.js', hunks: [hunk({ cid: 'c1' }), hunk({ index: 1, cid: 'c9', symbol: 'other' })] }), B = file({ id: 'B', name: 'B.js', hunks: [hunk({ cid: 'c3', symbol: 'cond' })] }), C = file({ id: 'C', name: 'C.js', hunks: [hunk({ cid: 'c7' })] });
  const p = page(); p.draw(state({ overview: ov, groups: [{ time: 1, files: [A, B, C] }] }));
  let t = p.root.textContent; assert.match(t, /REVIEW OVERVIEW/); assert.match(t, /1 High/); assert.ok(!/2 functions modified/.test(t)); // counts start closed
  p.clickKey('local|overview'); t = p.root.textContent; assert.match(t, /2 functions modified/); assert.match(t, /1 condition changed/); assert.ok(!/new function/.test(t)); assert.match(t, /1 High/);
  for (const n of ['A.js', 'B.js', 'C.js']) assert.ok(t.includes(n));
  p.click('local|ov', 'functionsModified');
  t = p.root.textContent; assert.ok(t.includes('A.js')); assert.ok(!t.includes('B.js')); assert.ok(!t.includes('C.js'));
  assert.ok(t.includes('add')); assert.ok(!t.includes('other')); assert.match(t, /2 functions modified ×/);
  p.clickKey('local|idfilter'); assert.ok(p.root.textContent.includes('C.js'));
  p.click('local|ov', 'risk-high'); t = p.root.textContent; assert.ok(t.includes('B.js')); assert.ok(!t.includes('A.js'));
  p.clickKey('local|overview'); assert.ok(!/1 condition changed/.test(p.root.textContent));
});
test('guided card renders every section and a/x send the card cid, not a file id', () => {
  const p = page(); p.draw(guided()); const t = p.root.textContent;
  assert.match(t, /← Guided review/); assert.match(t, /3 of 14/); assert.match(t, /pay\.js · calcDiscount\(\)/); assert.match(t, /Lines 84–91/); assert.match(t, /MODIFIED/); assert.match(t, /UPDATED SINCE VIEWED/);
  assert.match(t, /Discount now rounds down/); assert.ok(!/− return Math\.round\(x\)/.test(t)); assert.ok(!/\+ return Math\.floor\(x\)/.test(t)); assert.match(t, /Totals can drop by one cent/);
  assert.match(t, /HIGH · eval/);
  assert.match(t, /checkout\.js:42/); assert.match(t, /possible \(filename match\)/); assert.match(t, /No related tests appear in the pending changes\./);
  assert.doesNotMatch(t, /Risk prompts|What to verify|Check refunds|Check the input source|REVIEW OVERVIEW/);
  assert.equal(p.find('guidedStart'), undefined);
  assert.equal(p.find('toggleCheck', 'c1|k1'), undefined);
  p.key('a'); p.key('x'); p.key('n'); p.key('d'); p.key('w');
  assert.deepEqual(p.sent.slice(-5), ['changeAccept', 'changeReject', 'changeNote', 'changeDefer', 'visualizeChange'].map(type => ({ type, cid: 'c1', at: 12 })));
  p.key('j'); p.key('k'); p.key('b'); p.key('Escape');
  assert.deepEqual(sentTypes(p).slice(-4), ['guidedNext', 'guidedPrev', 'back', 'guidedExit']);
  for (const [t2, id] of [['changeAccept', 'c1'], ['changeReject', 'c1'], ['changeNote', 'c1'], ['changeDefer', 'c1']]) { p.click(t2, id); assert.deepEqual(p.sent.at(-1), { type: t2, cid: 'c1', at: 12 }); }
  p.click('guidedPrev'); p.click('guidedNext'); p.click('back'); p.click('guidedExit');
  assert.deepEqual(sentTypes(p).slice(-4), ['guidedPrev', 'guidedNext', 'back', 'guidedExit']);
});
test('guided position is announced in the live region and the card replaces nothing when absent', () => {
  const p = page(); p.draw(guided()); assert.equal(p.live.textContent, 'Change 3 of 14: pay.js calcDiscount()');
  p.draw(guided({ card: null, guide: { active: true, index: 14, total: 14, cid: null, done: true } }));
  assert.match(p.root.textContent, /Guided review finished — deferred and unresolved items are listed below/); assert.ok(p.find('guidedExit')); assert.equal(p.live.textContent, 'Guided review finished'); assert.match(p.find('guidedStart').textContent, /Start guided review/); // a finished walk begins again
  p.draw(state({ guide: { active: true, index: 0, total: 3, cid: null, done: '' } })); assert.match(p.find('guidedStart').textContent, /Resume guided review/);
});
test('related click sends openRelated with from, and canBack gates back', () => {
  const p = page(); p.draw(guided()); p.click('openRelated', 'c9'); assert.deepEqual(p.sent.at(-1), { type: 'openRelated', cid: 'c9', from: 'c1' }); assert.ok(p.find('back'));
  p.draw(guided({ card: card({ canBack: false }) })); assert.equal(p.find('back'), undefined); const n = p.sent.length; p.key('b'); p.key('Backspace'); assert.equal(p.sent.length, n);
});
test('focus message replaces only the card; browse card is compact, hideable, and keeps list keys', () => {
  const p = page(); p.draw(state({ groups: [{ time: 1, files: [file(), file({ id: 'B', name: 'B.js' })] }] }));
  assert.ok(!p.root.textContent.includes('Discount now rounds down'));
  p.draw({ kind: 'focus', card: card() });
  const t = p.root.textContent; assert.match(t, /Discount now rounds down/); assert.ok(t.includes('<img src=x onerror=1>.py')); assert.match(t, /4\/9/);
  assert.ok(p.find('openChange', 'c1')); assert.ok(p.find('changeExplain', 'c1')); assert.equal(p.find('guidedNext'), undefined); assert.equal(p.find('guidedPrev'), undefined);
  p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'changeAccept', cid: 'c1', at: 12 });
  p.key('j'); p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'accept', id: 'r\0a.py' }); // the row that is highlighted, not the card
  p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'changeAccept', cid: 'c1', at: 12 }); // the row was let go
  p.clickKey('local|hideCard'); assert.ok(!p.root.textContent.includes('Discount now rounds down'));
  p.key('j'); p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'accept', id: 'r\0a.py' });
  p.draw({ kind: 'focus', card: card({ what: 'second' }) }); assert.match(p.root.textContent, /second/); p.key('Escape'); assert.ok(!/second/.test(p.root.textContent));
  p.draw({ kind: 'focus', card: null }); assert.ok(!p.root.textContent.includes('Discount now rounds down'));
});
test('focus before any state is ignored', () => { const p = page(); p.draw({ kind: 'focus', card: card() }); assert.equal(p.root.textContent, ''); });
test('recap says suggested checks and sends copySummary, reviewChecks, manageStorage', () => {
  const p = page(); p.draw(state({ groups: [], decided: 5, total: 5, recap: { filesReviewed: 5, accepted: 4, rejected: 1, notesCount: 1, flaggedInspected: 2, openChecks: 3, testFilesChanged: 1, addedKept: 40, addedReverted: 10, risksCaught: 1 } }));
  const t = p.root.textContent; assert.match(t, /Review complete/); assert.match(t, /5 files reviewed · 4 changes accepted · 1 change rejected · 1 feedback note/);
  assert.match(t, /2 flagged changes inspected · 3 suggested checks still open · 1 test file changed/); assert.ok(!/tests? passed/i.test(t));
  p.click('reviewChecks'); p.click('copySummary'); p.click('manageStorage', 'recap'); p.click('dismissRecap');
  assert.deepEqual(sentTypes(p), ['ready', 'reviewChecks', 'copySummary', 'manageStorage', 'dismissRecap']);
  p.draw(state({ groups: [], recap: { filesReviewed: 1, accepted: 1, rejected: 0, openChecks: 0 } })); assert.equal(p.find('reviewChecks'), undefined);
});
test('file names and quiz answers with HTML render as text and never hit innerHTML', () => {
  const p = page(); p.draw(guided({ autoExplain: true, groups: [{ time: 1, files: [file({ name: '<b>x</b>.js' })] }] }));
  p.draw({ ...lesson, quiz: [{ ...quizItem, options: ['<script>eval(x)</script>', '2', '3'] }] });
  const t = p.root.textContent; assert.ok(t.includes('<b>x</b>.js')); assert.ok(t.includes('<script>eval(x)</script>'));
});
test('the page is locked down', () => {
  const v = { webview: { onDidReceiveMessage() {} }, onDidDispose() {}, onDidChangeVisibility() {} }; new Sidebar({ summary: [] }).resolveWebviewView(v);
  assert.match(v.webview.html, /default-src 'none'; style-src 'nonce-[0-9a-f]{32}'; script-src 'nonce-[0-9a-f]{32}'"/); assert.deepEqual(v.webview.options.localResourceRoots, []); assert.ok(!/https?:/.test(v.webview.html.replaceAll('http://www.w3.org/2000/svg', '')));
});
test('card actions carry where the change was seen, so a stale card cannot decide a twin', () => {
  const p = page(); p.draw(guided({ card: card({ at: 40 }) }));
  for (const t of ['changeAccept', 'changeReject', 'changeNote', 'changeDefer']) { p.click(t, 'c1'); assert.deepEqual(p.sent.at(-1), { type: t, cid: 'c1', at: 40 }); }
  for (const [k, type] of [['a', 'changeAccept'], ['x', 'changeReject'], ['n', 'changeNote'], ['d', 'changeDefer']]) { p.key(k); assert.deepEqual(p.sent.at(-1), { type, cid: 'c1', at: 40 }); }
  p.draw(state({ groups: [{ time: 1, files: [file({ hunks: [hunk({ at: 40 })] })] }] })); p.click('expand', 'r\0a.py');
  for (const t of ['acceptHunk', 'rejectHunk', 'rejectHunkNote']) { p.root.all().find(n => n.dataset.key === `${t}|r\0a.py`).onclick(); assert.deepEqual(p.sent.at(-1), { type: t, id: 'r\0a.py', index: 0, cid: 'c1', at: 40 }); }
});
test('held keys are ignored: one press, one action', () => {
  const p = page(); p.draw(guided()); const n = p.sent.length;
  for (const k of ['a', 'x', 'n', 'd', 'j', 'k', 'Escape']) p.key(k, { repeat: true });
  assert.equal(p.sent.length, n);
  p.draw(state()); p.key('j'); p.key('j', { repeat: true }); p.key('a', { repeat: true }); assert.equal(p.sent.length, n);
  p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'accept', id: 'r\0a.py' });
});
test('file keys act only on a row picked with j/k, never on the first one by default', () => {
  const p = page(); p.draw(state({ groups: [{ time: 1, files: [file(), file({ id: 'B', name: 'B.js' })] }] }));
  const n = p.sent.length;
  for (const k of ['a', 'x', 'n', 'd', 'w']) p.key(k);
  assert.equal(p.sent.length, n);
  p.key('j'); p.key('j');
  for (const [k, type] of [['n', 'rejectNote'], ['d', 'defer'], ['w', 'visualizeFile']]) { p.key(k); assert.deepEqual(p.sent.at(-1), { type, id: 'B' }); }
  p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'accept', id: 'B' });
  const m = p.sent.length; p.key('a'); p.key('x'); assert.equal(p.sent.length, m); // a second press never decides the file that moved up
  p.key('j'); p.key('x'); assert.deepEqual(p.sent.at(-1), { type: 'reject', id: 'B' });
  p.key('j'); p.key('w');
  p.key('ArrowRight'); assert.equal(p.sent.at(-1).type, 'visualizeFile'); // expanding still works from the first row
});
test('the overview filter drops ids that are gone, and itself when none are left', () => {
  const z = { count: 0, ids: [] };
  const ov = { functionsModified: { count: 2, ids: ['c1', 'c2'] }, functionsAdded: z, functionsRemoved: z, conditions: z, configChanges: z, dependencyChanges: z, testFiles: z, deletedCode: z, risks: { high: z, medium: z, low: z } };
  const A = file({ id: 'A', name: 'A.js', hunks: [hunk({ cid: 'c1' }), hunk({ index: 1, cid: 'c2', symbol: 'second' })] }), B = file({ id: 'B', name: 'B.js', hunks: [hunk({ cid: 'c7' })] });
  const p = page(); p.draw(state({ overview: ov, groups: [{ time: 1, files: [A, B] }] }));
  p.clickKey('local|overview'); p.click('local|ov', 'functionsModified'); assert.ok(!p.root.textContent.includes('B.js')); assert.match(p.root.textContent, /2 functions modified ×/);
  p.draw(state({ overview: ov, groups: [{ time: 1, files: [file({ id: 'A', name: 'A.js', hunks: [hunk({ cid: 'c2', symbol: 'second' })] }), B] }] }));
  assert.ok(!p.root.textContent.includes('B.js')); assert.ok(p.root.textContent.includes('A.js'));
  p.draw(state({ overview: ov, groups: [{ time: 1, files: [B] }] }));
  assert.ok(p.root.textContent.includes('B.js')); assert.ok(!/functions modified ×/.test(p.root.textContent)); assert.equal(p.find('local|idfilter'), undefined);
  p.draw(state({ overview: ov, groups: [{ time: 1, files: [B, file({ id: 'A', name: 'A.js', hunks: [hunk({ cid: 'c1' })] })] }] }));
  assert.ok(p.root.textContent.includes('B.js')); // the filter is not resurrected
});
test('after a card action focus lands on the new card\'s Accept; other focus stays where it was', () => {
  const p = page(); p.draw(guided());
  for (const t of ['changeReject', 'changeNote', 'changeDefer', 'changeAccept']) {
    p.find(t, 'c1').focus();
    p.draw(guided({ card: card({ cid: 'c2' }), guide: { active: true, index: 3, total: 14, cid: 'c2', done: '' } }));
    assert.equal(p.doc.activeElement.dataset.key, 'changeAccept|c2', t);
    p.draw(guided());
  }
  p.find('guidedNext').focus(); p.draw(guided({ card: card({ cid: 'c2' }) }));
  assert.equal(p.doc.activeElement.dataset.key, 'guidedNext|');
  p.find('changeReject', 'c2').focus(); p.draw(state({ guide: { active: false, index: 0, total: 3, cid: null, done: false, resume: true } }));
  assert.notEqual(p.doc.activeElement.dataset.key, 'changeAccept|c2'); // no card, nowhere to land
  assert.equal((String(client).match(/\.focus\(\)/g) || []).length, 2); // only the two focus calls that bring a user to a spot on purpose scroll
  assert.match(String(client), /again\.focus\(\{ preventScroll: true \}\)/); assert.match(String(client), /sInp\.focus\(\{ preventScroll: true \}\)/);
});
test('a hidden guided review offers Resume; a fresh one offers Start', () => {
  const p = page(); p.draw(state({ guide: { active: false, index: 2, total: 5, cid: null, done: false, resume: true } }));
  assert.match(p.find('guidedStart').textContent, /Resume guided review/);
  p.draw(state({ guide: { active: false, index: 0, total: 5, cid: null, done: false, resume: false } }));
  assert.match(p.find('guidedStart').textContent, /Start guided review/);
});
test('guided review: the next change starts at its top, focus never falls on a file row, and a held Enter decides once', () => {
  const p = page(); p.win.scrollY = 300;
  p.draw(guided()); assert.equal(p.win.at, 0);
  p.draw(guided({ decided: 5 })); assert.equal(p.win.at, 300); // the same card again: the reader stays where they were
  p.draw(guided({ card: card({ cid: 'c2' }) })); assert.equal(p.win.at, 0);
  p.draw(state()); p.doc.activeElement = p.find('guidedStart'); p.draw(guided());
  assert.equal(p.doc.activeElement.dataset.key, 'guidedNext|');
  let stopped = 0; const held = { repeat: true, target: { tagName: 'BUTTON' }, preventDefault() { stopped++; } }, n = p.sent.length;
  p.key('Enter', held); assert.equal(stopped, 1);
  p.key('ArrowDown', held); assert.equal(stopped, 1); assert.equal(p.sent.length, n); // scrolling with a held arrow still works
});
test('a second press right after the card changed does not decide the next change', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  const p = page(), next = n => guided({ card: card({ cid: n }) });
  p.draw(guided()); p.click('changeAccept', 'c1'); p.draw(next('c2'));
  const n = p.sent.length;
  p.click('changeAccept', 'c2'); p.key('a'); p.key('x'); assert.equal(p.sent.length, n);
  p.draw(next('c2')); t.mock.timers.tick(400); // a redraw of the same card does not hold it longer
  p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'changeAccept', cid: 'c2', at: 12 });
  p.draw(next('c3')); t.mock.timers.tick(400); p.click('guidedNext'); p.draw(next('c4'));
  p.key('x'); assert.equal(p.sent.at(-1).cid, 'c4'); // moving on without deciding holds nothing
});
test('the two copy actions are named for what they copy', () => {
  const p = page(); p.draw(state({ groups: [], notes: [{ id: 'n', path: 'a', note: 'x' }], recap: { accepted: 1, rejected: 1, notesCount: 1 } }));
  assert.equal(p.find('copySummary').textContent, 'Copy review summary'); assert.equal(p.find('copyFeedback').textContent, 'Copy prompt for agent');
});

// ---- the local before/after picture ----
const GEV = { type: 'threshold', field: 'amount', input: 750, presets: [499, 500, 1000], before: { op: '>=', bound: 1000 }, after: { op: '>=', bound: 500 }, lines: { before: 2, after: 2 } };
const tcard = o => card({
  cid: 'c1', at: 2, symbol: 'f()', label: 'pay.js', lines: 'Line 2', what: 'Threshold for `amount` (>=) changed from 1000 to 500. (+1 more)', before: ['  if (amount >= 1000) {'], after: ['  if (amount >= 500) {'],
  behavior: 'For amount = 750, this condition previously evaluated to false. It now evaluates to true.', visual: GEV, counts: { before: 1, after: 1 }, related: { items: [], testsInDiff: true }, checks: [], risks: [], canBack: false, ...o,
});
// The host's state carries the card it shows; the page shows it only after a focus message asked for it.
const withCard = o => state({ card: tcard(), ...o });
const shown = (p, o) => { p.draw(state()); p.draw({ kind: 'focus', card: tcard(o) }); return p; };
const amountOf = p => p.byKey('local|amount'), capOf = p => p.byKey('local|caption');
const at = (p, k) => p.root.textContent.indexOf(k);

test('the threshold card answers first: 750 fails the old check and passes the new, before any message', () => {
  const p = shown(page()), t = p.root.textContent;
  assert.equal(capOf(p).textContent, '750 passes this check now.'); assert.equal(capOf(p).attrs.role, 'status'); assert.equal(capOf(p).attrs.tabindex, '-1');
  assert.match(t, /≥ 1000/); assert.match(t, /≥ 500/);
  assert.ok(!p.root.all().find(n => n.className === 'vgrid').textContent.includes('amount')); // a long name in the grid would squeeze both sides assert.match(t, /✕ fails/); assert.match(t, /✓ passes/); assert.match(t, /Example/);
  assert.doesNotMatch(t, /No request attached/); assert.ok(!/gets through/.test(t));
  // top to bottom: locator, sentence, grid, bands, presets, input, then the longer sections (no raw diff lines in pane)
  const order = ['pay.js · f()', '750 passes this check now.', 'Check', 'Result', '< 500', '▲ 750', 'Try 499', 'Try your own value', 'Reset', 'What changed', 'As a table', 'Accept'].map(k => [k, at(p, k)]);
  for (const [k, i] of order) assert.ok(i >= 0, k);
  assert.ok(!/Exact lines/.test(t));
  assert.ok(!/if \(amount >= 1000\)/.test(t));
  assert.ok(!/if \(amount >= 500\)/.test(t));
  assert.deepEqual(order.map(x => x[1]), [...order.map(x => x[1])].sort((a, b) => a - b), order.map(x => x[0]).join(' < '));
  assert.ok(!/Behavior/.test(t)); assert.ok(!t.includes('For amount = 750'));
  assert.match(t, /\+1 more/); // other findings still announced by the existing What changed line
  assert.deepEqual(p.root.all().filter(n => n.tag === 'button' && /^Try /.test(n.textContent)).map(n => n.textContent), ['Try 499', 'Try 500', 'Try 1000']);
  const inp = amountOf(p); assert.equal(inp.type, 'text'); assert.equal(inp.attrs.inputmode, 'decimal'); assert.equal(inp.value, '750'); assert.equal(inp.dataset.exp, 'c1|2');
  assert.equal(p.root.all().find(n => n.tag === 'label' && n.attrs.for === inp.id).textContent, 'Try your own value');
  assert.deepEqual(sentTypes(p), ['ready']); assert.equal(p.doc.activeElement, null); // nothing sent, nothing focused: Accept and Reject never get initial focus
});
test('As a table is a details block with a stable key; Exact lines diff is omitted from the pane', () => {
  const p = shown(page()), ds = p.root.all().filter(n => n.tag === 'details');
  assert.deepEqual(ds.map(d => d.dataset.key), ['table|c1', 'view']);
  const tab = ds[0].all().find(n => n.tag === 'table');
  const rows = tab.all().filter(n => n.tag === 'tr').map(r => r.textContent); assert.equal(rows.length, 4); // header and three bands
  assert.ok(/500 to < 1000.*✕ fails.*✓ passes.*750/.test(rows[2])); assert.ok(!/750/.test(rows[1]) && !/750/.test(rows[3]));
  p.clickKey('local|preset|1000'); assert.ok(/1000/.test(tab.all().filter(n => n.tag === 'tr')[3].textContent) && !/750/.test(tab.textContent));
  ds[0].open = true; p.draw(withCard()); p.draw({ kind: 'focus', card: tcard() });
  assert.equal(p.root.all().find(n => n.tag === 'details' && n.dataset.key === 'table|c1').open, true); // expanded state survives a redraw
});
test('presets and typing update the result in place: 499 then 500, blank never evaluates as zero', () => {
  const p = shown(page()), cap = capOf(p), inp = amountOf(p);
  p.clickKey('local|preset|499'); assert.equal(capOf(p), cap); assert.ok(p.connected(cap)); // the same nodes, not a redraw
  assert.equal(cap.textContent, '499 fails both checks.'); assert.equal(inp.value, '499'); assert.ok(!/Example/.test(p.root.textContent));
  assert.equal(p.root.all().find(n => n.className === 'vgrid').kids.filter(k => /✕ fails/.test(k.textContent)).length, 2); // the Result row, both columns
  p.clickKey('local|preset|500'); assert.equal(cap.textContent, '500 passes this check now.'); assert.match(p.root.textContent, /✕ fails/); assert.match(p.root.textContent, /✓ passes/);
  p.type(inp, '1000'); assert.equal(cap.textContent, '1000 passes both checks.');
  p.type(inp, ''); assert.equal(cap.textContent, '1000 passes both checks.'); assert.match(p.root.textContent, /Editing, still showing 1000/);
  p.type(inp, '-'); assert.equal(cap.textContent, '1000 passes both checks.');
  p.type(inp, '499.'); assert.equal(cap.textContent, '1000 passes both checks.'); assert.equal(inp.value, '499.');
  p.type(inp, '499.5'); assert.equal(cap.textContent, '499.5 fails both checks.'); assert.ok(!/Editing, still/.test(p.root.textContent));
  assert.ok(p.byKey('local|preset|499').attrs['aria-pressed'] === 'false');
  assert.deepEqual(sentTypes(p), ['ready']); // all of it local
});
test('a half-typed number survives a state redraw and a focus redraw: text, focus and both selection ends', () => {
  const p = shown(page()), first = amountOf(p);
  first.focus(); p.type(first, '499.', [1, 3]);
  for (const redraw of [() => p.draw(withCard({ decided: 5 })), () => p.draw({ kind: 'focus', card: tcard() }), () => p.draw(withCard())]) {
    redraw();
    const now = amountOf(p); assert.notEqual(now, first, 'redrawn'); assert.equal(p.doc.activeElement, now); assert.ok(p.connected(p.doc.activeElement));
    assert.equal(now.value, '499.'); assert.deepEqual([now.selectionStart, now.selectionEnd], [1, 3]); assert.match(p.root.textContent, /Editing, still showing 750/);
    assert.equal(capOf(p).textContent, '750 passes this check now.');
  }
  p.draw(state({ card: null, guide: { active: false } })); // the card went away: focus lands somewhere that exists, never on a node that is gone
  assert.ok(!p.doc.activeElement || p.connected(p.doc.activeElement));
  assert.deepEqual(sentTypes(p), ['ready']);
});
test('a redraw that brings another change keeps the focus out of that change\'s amount field, and each change keeps its own experiment', () => {
  const p = shown(page()), a = amountOf(p); a.focus(); p.type(a, '300');
  p.draw({ kind: 'focus', card: tcard({ cid: 'c2', at: 9 }) });
  assert.equal(amountOf(p).value, '750'); assert.notEqual(p.doc.activeElement, amountOf(p));
  p.draw({ kind: 'focus', card: tcard() }); assert.equal(amountOf(p).value, '300'); assert.equal(capOf(p).textContent, '300 fails both checks.');
});
test('the search box also keeps both selection ends through a redraw', () => {
  const p = page(); p.draw(state({ groups: [{ time: 1, files: [file(), file({ id: 'B', name: 'B.js' })] }] }));
  const s = p.byKey('local|search'); s.focus(); p.type(s, 'abcdef', [2, 5]);
  const now = p.byKey('local|search'); assert.equal(p.doc.activeElement, now); assert.deepEqual([now.selectionStart, now.selectionEnd], [2, 5]); assert.equal(now.value, 'abcdef');
});
test('Enter commits once and decides nothing; Escape returns to the committed value and leaves the search alone', () => {
  const p = page(); p.draw(state({ groups: [{ time: 1, files: [file(), file({ id: 'B', name: 'B.js' })] }] }));
  const s = p.byKey('local|search'); p.type(s, 'B'); assert.equal(p.byKey('local|search').value, 'B');
  p.draw({ kind: 'focus', card: tcard() }); const inp = amountOf(p), n = p.sent.length; inp.focus();
  p.type(inp, '600'); const enter = p.press(inp, 'Enter'); assert.equal(enter.prevented, true); assert.equal(p.sent.length, n);
  p.type(inp, '700'); assert.equal(capOf(p).textContent, '700 passes this check now.');
  const esc = p.press(inp, 'Escape'); assert.equal(esc.stopped, true);
  assert.equal(inp.value, '600'); assert.equal(capOf(p).textContent, '600 passes this check now.'); assert.equal(p.byKey('local|search').value, 'B'); // the Inbox search stays
  assert.equal(amountOf(p), inp); assert.equal(p.sent.length, n);
  for (const k of ['a', 'x', 'n', 'd', 'w', 'j']) p.press(inp, k); assert.equal(p.sent.length, n); // typing letters in the field never decides
  p.press(inp, 'Enter', { repeat: true }); assert.equal(p.sent.length, n);
});
test('blur commits the typed value; an unfinished one falls back to what is shown; blur during a redraw commits nothing', () => {
  const p = shown(page()), inp = amountOf(p); inp.focus();
  p.type(inp, '480'); p.blur(inp); assert.equal(inp.value, '480');
  p.type(inp, '300'); p.press(inp, 'Escape'); assert.equal(inp.value, '480'); assert.equal(capOf(p).textContent, '480 fails both checks.');
  p.type(inp, '12.'); p.blur(inp); assert.equal(inp.value, '480'); assert.ok(!/Editing, still/.test(p.root.textContent));
  p.type(inp, '510'); p.draw(withCard()); p.press(amountOf(p), 'Escape'); assert.equal(amountOf(p).value, '480'); // the redraw was not a commit
  assert.deepEqual(sentTypes(p), ['ready']);
});
test('Reset returns to the original example, and nothing is sent', () => {
  const p = shown(page()), inp = amountOf(p);
  p.clickKey('local|preset|499'); p.type(inp, '123'); p.clickKey('local|reset');
  assert.equal(inp.value, '750'); assert.equal(capOf(p).textContent, '750 passes this check now.'); assert.match(p.root.textContent, /Example/);
  p.press(inp, 'Escape'); assert.equal(inp.value, '750'); // the committed value went back too
  assert.deepEqual(sentTypes(p), ['ready']);
});
test('every card gets Show source for the sides it has, Show exact diff and Ask in chat; Accept and Reject sit in their own footer', () => {
  const p = shown(page()), t = p.root.textContent;
  p.click('showSource', 'c1|old'); p.click('showSource', 'c1|new');
  assert.deepEqual(p.sent.slice(-2), [{ type: 'showSource', cid: 'c1', at: 2, side: 'old' }, { type: 'showSource', cid: 'c1', at: 2, side: 'new' }]);
  assert.match(p.find('showSource', 'c1|old').textContent, /Accepted/); assert.match(p.find('showSource', 'c1|new').textContent, /Current/);
  p.click('openChange', 'c1'); assert.deepEqual(p.sent.at(-1), { type: 'openChange', cid: 'c1' }); assert.match(p.find('openChange', 'c1').textContent, /Show exact diff/);
  p.click('changeExplain', 'c1'); assert.deepEqual(p.sent.at(-1), { type: 'changeExplain', cid: 'c1' }); assert.match(p.find('changeExplain', 'c1').textContent, /Ask in chat/);
  const foot = p.root.all().find(n => n.className === 'cfoot'), ids = foot.all().map(n => n.dataset.key).filter(Boolean);
  assert.ok(ids.includes('changeAccept|c1') && ids.includes('changeReject|c1')); assert.ok(!ids.some(k => /^(showSource|changeExplain|openChange)/.test(k)));
  // creation has no accepted side, deletion no current side
  p.draw({ kind: 'focus', card: tcard({ cid: 'c3', visual: { type: 'compare', lines: { before: null, after: 4 } } }) });
  assert.equal(p.find('showSource', 'c3|old'), undefined); assert.ok(p.find('showSource', 'c3|new'));
  p.draw({ kind: 'focus', card: tcard({ cid: 'c4', visual: { type: 'compare', lines: { before: 4, after: null } } }) });
  assert.ok(p.find('showSource', 'c4|old')); assert.equal(p.find('showSource', 'c4|new'), undefined);
  assert.ok(t.length > 0);
});
test('a plain comparison omits raw diff lines from the pane and claims no behaviour when structural', () => {
  const p = page(); p.draw(state());
  const many = Array.from({ length: 12 }, (_, i) => `line ${i}`);
  p.draw({ kind: 'focus', card: card({ visual: { type: 'compare', lines: { before: 3, after: 3 } }, before: many, after: ['x'], counts: { before: 40, after: 1 }, structural: true, behavior: null }) });
  const t = p.root.textContent;
  assert.ok(!/Before/.test(t)); assert.ok(!/After/.test(t)); assert.ok(!/line 0/.test(t)); assert.ok(!/\+ x/.test(t));
  assert.match(t, /open the diff in the editor; no behavior is inferred/);
  assert.equal(p.byKey('local|amount'), undefined);
  assert.equal(p.root.all().filter(n => n.tag === 'details' && /^(exact|table)/.test(n.dataset.key)).length, 0);
  assert.ok(p.find('openChange', 'c1')); // Show exact diff button stays to jump into the IDE editor
});
test('an explicit launch reveals the picture: focus goes to the caption, never Accept or Reject, and cursor sync never steals focus', () => {
  const p = shown(page()); p.doc.activeElement = null; p.win.scrolledTo = null;
  p.draw({ kind: 'focus', card: tcard() }); assert.equal(p.doc.activeElement, null); assert.equal(p.win.scrolledTo, null); // ordinary focus message
  p.draw({ kind: 'focus', card: tcard(), reveal: true });
  assert.equal(p.doc.activeElement, capOf(p)); assert.equal(p.win.scrolledTo, capOf(p)); assert.ok(!/^change(Accept|Reject)/.test(p.doc.activeElement.dataset.key));
  p.doc.activeElement = null; p.draw(withCard()); assert.equal(p.doc.activeElement, null); // and it does not repeat on the next redraw
  p.draw({ kind: 'focus', card: card({ cid: 'c5', visual: { type: 'compare', lines: { before: 1, after: 1 } } }), reveal: true });
  assert.ok(p.doc.activeElement && !/^change(Accept|Reject)/.test(p.doc.activeElement.dataset.key || '')); // a plain card reveals its heading
  p.draw({ kind: 'focus', card: tcard(), reveal: true }); p.draw({ kind: 'focus', card: null, reveal: true }); assert.ok(p.connected(p.doc.activeElement) || !p.doc.activeElement);
});
test('the reveal keeps focus on the picture through the redraws that follow opening the editor', () => {
  const p = shown(page()); p.draw({ kind: 'focus', card: tcard(), reveal: true });
  const was = capOf(p); assert.equal(p.doc.activeElement, was);
  for (const redraw of [() => p.draw(withCard()), () => p.draw(withCard({ decided: 6 })), () => p.draw({ kind: 'focus', card: tcard() })]) {
    redraw(); assert.notEqual(capOf(p), was); assert.equal(p.doc.activeElement, capOf(p)); assert.ok(p.connected(p.doc.activeElement));
    p.doc.activeElement = capOf(p);
  }
  p.draw({ kind: 'focus', card: tcard({ cid: 'c9', at: 5 }) }); assert.notEqual(p.doc.activeElement, capOf(p)); // another change: focus is not pulled onto it
  const plain = card({ cid: 'c5', visual: { type: 'compare', lines: { before: 1, after: 1 } } });
  p.draw({ kind: 'focus', card: plain, reveal: true }); const title = p.doc.activeElement; assert.ok(title && title.tag === 'h3');
  p.draw({ kind: 'focus', card: plain }); assert.ok(p.connected(p.doc.activeElement)); assert.equal(p.doc.activeElement.tag, 'h3');
  assert.deepEqual(sentTypes(p), ['ready']);
});
test('the page script carries the shared helpers beside the client, and the css keeps the example visible at small sizes', () => {
  const s = pageScript();
  for (const f of ['passes', 'readNumber', 'outcome', 'caption', 'bands', 'bandOf', 'renderThreshold']) assert.match(s, new RegExp(`function ${f}\\(`), f);
  assert.ok(s.endsWith(')()')); assert.ok(!/<\/script|<!--/i.test(s)); // nothing that could end or confuse the inline script
  const v = { webview: { onDidReceiveMessage() {} }, onDidDispose() {}, onDidChangeVisibility() {} }; new Sidebar({ summary: [] }).resolveWebviewView(v);
  assert.ok(v.webview.html.includes(s)); // the webview runs exactly what the tests ran
  assert.match(CSS, /@media \(max-height:\s*640px\)\{[^}]*\.cfoot\{position:static/);
  assert.match(CSS, /\.vgrid>\*\{[^}]*min-width:0/); assert.ok(!/style="/.test(v.webview.html)); assert.ok(!/innerHTML/.test(s));
  assert.match(CSS, /overflow-wrap:anywhere/);
});
test('the shared helpers also work with the experiment state kept per change and cid|at', () => {
  const p = shown(page()); p.clickKey('local|preset|499');
  p.draw({ kind: 'focus', card: tcard({ at: 6 }) }); assert.equal(amountOf(p).value, '750'); // same id, moved: a new experiment
  p.draw({ kind: 'focus', card: tcard() }); assert.equal(amountOf(p).value, '499');
});

// ---- T2: persistent header, Inbox/Explore isolation, presentation restore ----
test('empty Inbox opens Explore, preserves typed text across review refresh and focus messages, and returns to empty Inbox', () => {
  const p = page();
  p.draw(state({ groups: [], canUndo: false }));
  assert.match(p.root.textContent, /No agent changes/);
  p.clickKey('local|tabExplore');
  assert.equal(p.sent.at(-1).type, 'walkthrough');
  assert.equal(p.sent.at(-1).action, 'setMode');
  assert.equal(p.sent.at(-1).mode, 'explore');
  const ask = p.byKey('wt|ask');
  assert.ok(ask);
  ask.focus();
  p.win.scrollY = 240;
  p.type(ask, 'reject', [1, 4]);
  assert.equal(ask.value, 'reject');
  assert.deepEqual([ask.selectionStart, ask.selectionEnd], [1, 4]);
  // Host sends a review state update and focus message while Explore is open.
  p.draw(state({ totals: { files: 2, changes: 5, added: 3, removed: 1 } }));
  p.draw({ kind: 'focus', card: card() });
  // Same connected input node, value, selection, scroll, and updated Inbox badge.
  assert.equal(p.byKey('wt|ask'), ask);
  assert.ok(p.connected(ask));
  assert.equal(ask.value, 'reject');
  assert.deepEqual([ask.selectionStart, ask.selectionEnd], [1, 4]);
  assert.equal(p.win.scrollY, 240);
  assert.equal(p.byKey('local|tabInbox').textContent, 'Inbox 5');
  // Return to Inbox and verify original empty state when empty.
  p.draw(state({ groups: [], canUndo: false }));
  p.clickKey('local|tabInbox');
  assert.equal(p.byKey('local|tabInbox').textContent, 'Inbox');
  assert.match(p.root.textContent, /No agent changes/);
});

test('a question typed in Ask is still there after a visit to any other pane, and gone once the walkthrough ends', () => {
  const p = page();
  p.draw(state({ groups: [] }));
  const host = (revision, mode, presentation, extra) => p.draw({ kind: 'walkthrough', sessionId: 's1', revision, mode, status: 'local', view: null, presentation, ...extra });
  p.clickKey('local|tabExplore'); host(1, 'explore', null);
  p.type(p.byKey('wt|ask'), 'how does load work');
  const saved = { sessionId: 's1', draftSeq: 1, questionDraft: 'how does load work', numericDraft: '' };
  let revision = 1;
  for (const tab of ['tabInbox', 'tabInsights', 'tabAi']) {
    p.clickKey(`local|${tab}`); host(++revision, 'inbox', saved); // the host answers every pane change
    p.clickKey('local|tabExplore'); host(++revision, 'explore', saved);
    assert.equal(p.byKey('wt|ask').value, 'how does load work', tab);
  }
  host(++revision, 'inbox', null, { ended: true });
  p.clickKey('local|tabExplore');
  assert.equal(p.byKey('wt|ask').value, '');
  // A suggestion that was pressed is never saved as typed text, but its walkthrough is still there.
  host(++revision, 'explore', null);
  p.clickKey('wt|How are errors handled?');
  p.clickKey('local|tabInbox');
  p.draw({ kind: 'walkthrough', sessionId: 's1', revision: ++revision, mode: 'inbox', status: 'waiting', view: { title: 'How are errors handled?' }, presentation: null });
  p.clickKey('local|tabExplore');
  assert.equal(p.byKey('wt|ask').value, 'How are errors handled?');
});

test('Explore isolates keyboard shortcuts from Inbox file and card handlers', () => {
  const p = page();
  p.draw(state({ groups: [{ time: 1, files: [file(), file({ id: 'B', name: 'B.js' })] }] }));
  const search = p.byKey('local|search');
  p.type(search, 'keep');
  p.clickKey('local|tabExplore');
  const n = p.sent.length;
  for (const k of ['a', 'x', 'n', 'd', 'w', 'u', 'r', 'j', 'k']) p.key(k);
  assert.equal(p.sent.length, n);
  // Escape inside Ask draft clears only Explore draft, never Inbox search.
  const ask = p.byKey('wt|ask');
  p.type(ask, 'how does it work');
  p.press(ask, 'Escape');
  assert.equal(ask.value, '');
  assert.equal(p.byKey('local|search').value, 'keep');
});

test('walkthrough projection ignores stale revision and restores unfinished numeric draft and question selection', () => {
  const p = page();
  p.draw(state({ groups: [] }));
  p.draw({
    kind: 'walkthrough', sessionId: 's1', revision: 5, mode: 'explore', status: 'ready', viewInstanceId: 'v2',
    view: { currentStopId: 'st1', title: 'Guard check', numericInput: 750 },
    presentation: { sessionId: 's1', viewInstanceId: 'v2', draftSeq: 3, questionDraft: 'what about B?', numericDraft: '499.', selectionStart: 2, selectionEnd: 4, controlId: 'wt|numeric', scrollAnchor: 120 },
  });
  assert.equal(p.byKey('wt|ask').value, 'what about B?');
  assert.equal(p.byKey('wt|numeric').value, '499.');
  assert.deepEqual([p.byKey('wt|numeric').selectionStart, p.byKey('wt|numeric').selectionEnd], [2, 4]);
  assert.equal(p.win.at, 120);
  // Stale revision for the same session is ignored.
  p.draw({ kind: 'walkthrough', sessionId: 's1', revision: 4, mode: 'explore', status: 'ready', view: { title: 'OLD' } });
  assert.match(p.root.textContent, /Guard check/);
  assert.ok(!p.root.textContent.includes('OLD'));
  // Ending walkthrough clears Explore and returns to Inbox.
  p.draw({ kind: 'walkthrough', sessionId: 's1', revision: 6, mode: 'inbox', status: 'local', view: null });
  assert.equal(p.byKey('wt|ask'), undefined);
});

test('T5: Explore renders typed trace, hides answer before reveal, renders route/record/cases and import preview safely', () => {
  const p = page();
  p.draw(state({ groups: [] }));
  p.draw({
    kind: 'walkthrough', sessionId: 's2', revision: 1, mode: 'explore', status: 'ready', questionsEnabled: true,
    importPreview: { id: 'imp1', type: 'trace', label: 'Queue demo', frameCount: 6, hasBindings: false },
    view: {
      currentStopId: 'st1',
      title: 'Queue filter',
      trace: {
        blockId: 'q1', label: 'Which items reach the queue?', origin: 'calculated', isTrial: false, viewMode: 'visual',
        playing: false, speed: 1, frameId: 'guard:B', frameIndex: 2, visibleTotal: 3, positionLabel: 'Frame 3',
        line: 4, hidden: true, question: { prompt: 'Will B join the queue?', choices: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] },
        caption: 'Will B join the queue?', note: '', diff: {}, canPrev: true, canNext: true, canReset: false,
        structures: [{ id: 'queue', kind: 'queue', label: 'Queue', value: ['A'], itemIds: ['A'] }, { id: 'count', kind: 'scalar', label: 'Count', value: 1 }],
      },
      blocks: [
        { id: 'r1', type: 'route', label: 'Call path', nodes: [{ id: 'n1', label: '<b>btn</b>' }, { id: 'n2', label: 'handler' }], edges: [{ from: 'n1', to: 'n2', kind: 'call', label: 'Call site' }] },
        { id: 'rec1', type: 'record', label: 'Config', fields: [{ key: 'limit', before: 10, after: 20 }] },
        { id: 'cs1', type: 'cases', label: 'Cases', columns: ['Input', 'Before', 'After', 'Why'], rows: [{ input: 500, before: false, after: true, explanation: 'Boundary' }] },
      ],
    },
  });
  const txt = p.root.textContent;
  assert.match(txt, /Load example/);
  assert.match(txt, /Will B join the queue\?/);
  assert.match(txt, /Frame 3/);
  assert.match(txt, /Show answer/);
  assert.ok(txt.includes('<b>btn</b>')); // rendered as literal text, never HTML
  assert.match(txt, /Illustrative/);
  p.clickKey('wt|choice|no');
  assert.equal(p.sent.at(-1).action, 'reveal');
  assert.equal(p.sent.at(-1).choiceId, 'no');
  p.clickKey('wt|confirmImport');
  assert.equal(p.sent.at(-1).action, 'confirmImport');
  assert.equal(p.sent.at(-1).previewId, 'imp1');
});

// ---- The rebuilt panel: review strip, views, table, offer, local explanation ----
const tableState = () => state({ groups: [{ time: 1, files: [
  file({ id: 'A', name: 'a.js', path: 'src/a.js', dir: 'src', added: 9, removed: 1, flags: [], riskLevel: undefined, hunks: [hunk({ cid: 'a1', added: 9, removed: 1 })] }),
  file({ id: 'B', name: 'b.js', path: 'lib/b.js', dir: 'lib', added: 1, removed: 0, riskLevel: 'critical', hunks: [hunk({ cid: 'b1', at: 3, index: 4, risks: [{ level: 'critical', label: 'eval' }] })] }),
] }] });
const strip = p => p.root.all().find(n => n.className === 'strip');
const names = p => p.root.all().filter(n => n.className === 'fname').map(n => n.textContent);

test('the review strip has one bar per change, riskiest first; a click opens exactly that change and arrow keys only move', () => {
  const p = page(); p.draw(tableState());
  const bars = strip(p).kids; assert.equal(bars.length, 2);
  assert.match(bars[0].attrs['aria-label'], /^b\.js · add\. High risk, 2 lines$/); assert.match(bars[1].attrs['aria-label'], /No risk found/);
  assert.deepEqual(bars.map(b => b.attrs.tabindex), ['0', '-1']);
  const before = p.sent.length; p.doc.activeElement = bars[0];
  const e = p.press(bars[0], 'ArrowRight'); assert.ok(e.stopped); assert.equal(p.doc.activeElement, bars[1]); assert.equal(p.sent.length, before);
  bars[0].onclick(); assert.deepEqual(p.sent.at(-1), { type: 'visualizeChange', id: 'B', index: 4, cid: 'b1', at: 3 });
});
test('the table sorts by risk first, then by the header that is pressed, and says so', () => {
  const p = page(); p.draw(tableState()); p.clickKey('local|view|table');
  assert.deepEqual(names(p), ['b.js', 'a.js']);
  const th = () => p.root.all().filter(n => n.tag === 'th' && n.attrs['aria-sort']).map(n => [n.textContent, n.attrs['aria-sort']]);
  assert.deepEqual(th(), [['File', 'none'], ['Lines', 'none'], ['Risk', 'descending']]);
  p.clickKey('sort|lines'); assert.deepEqual(names(p), ['a.js', 'b.js']);
  p.clickKey('sort|lines'); assert.deepEqual(names(p), ['b.js', 'a.js']); assert.deepEqual(th()[1], ['Lines', 'ascending']);
  p.clickKey('sort|name'); assert.deepEqual(names(p), ['a.js', 'b.js']);
});
test('picking rows offers Review and Defer, never a joint decision, and a file that is gone leaves the selection', () => {
  const p = page(); p.draw(tableState()); p.clickKey('local|view|table');
  p.byKey('pick|A').onchange(); p.byKey('pick|B').onchange();
  const bar = p.root.all().find(n => n.className === 'row selbar'); assert.match(bar.textContent, /2 selected/);
  assert.deepEqual(bar.all().filter(n => n.tag === 'button').map(n => n.textContent), ['Review', 'Defer', 'Clear']);
  const s = tableState(); s.groups[0].files.shift(); p.draw(s);
  p.clickKey('local|reviewPicked'); assert.deepEqual(p.sent.at(-1), { type: 'reviewSelected', ids: ['B'] });
  assert.equal(p.byKey('local|reviewPicked'), undefined);
});
test('long tables come in pages of 25 and keys act on the row that is shown', () => {
  const p = page(), files = Array.from({ length: 30 }, (_, i) => file({ id: `F${i}`, name: `f${String(i).padStart(2, '0')}.js`, flags: [] }));
  p.draw(state({ groups: [{ time: 1, files }] })); p.clickKey('local|view|table'); p.clickKey('sort|name');
  assert.equal(names(p).length, 25); assert.match(p.root.textContent, /1–25 of 30/);
  p.clickKey('page|Next page'); assert.deepEqual(names(p), ['f25.js', 'f26.js', 'f27.js', 'f28.js', 'f29.js']);
  p.key('j'); p.key('a'); assert.deepEqual(p.sent.at(-1), { type: 'accept', id: 'F25' });
});
test('an offer sends nothing until it is answered, and says what would be sent', () => {
  const p = page(); p.draw(state({ autoExplain: true, preview: card({ local: { sections: [{ title: 'What it does now', text: 'Rounds down.' }], steps: [] } }) }));
  assert.match(p.root.textContent, /Rounds down\./); assert.match(p.root.textContent, /without AI/);
  assert.deepEqual(p.sent.at(-1), { type: 'explanation', cid: 'c1', at: 12 });
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'offer', provider: { id: 'claude', label: 'Claude Code' } });
  assert.match(p.root.textContent, /Let Claude Code review changes automatically\?/); assert.match(p.root.textContent, /known secrets removed/); assert.match(p.root.textContent, /Rounds down\./);
  assert.deepEqual(p.sent.at(-1), { type: 'explanation', cid: 'c1', at: 12 });
  p.clickKey('local|approveAI'); assert.equal(p.sent.at(-1).action, 'approveAI'); assert.equal(p.sent.at(-1).cid, 'c1');
  p.clickKey('local|declineAI'); assert.equal(p.sent.at(-1).action, 'declineAI');
});
test('an answer for a change that is no longer shown is ignored; a failed one can be tried again', () => {
  const p = page(), s = state({ autoExplain: true, preview: card({ local: { sections: [{ title: 'What it does now', text: 'Rounds down.' }], steps: [] } }) }); p.draw(s);
  p.draw({ kind: 'explanation', cid: 'c1', at: 11, status: 'ready', sections: [{ title: 'Old', text: 'LATE' }], steps: [], provider: 'X' }); assert.ok(!/LATE/.test(p.root.textContent));
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'error', message: 'Claude Code could not explain this: timed out' });
  assert.match(p.root.textContent, /timed out/); assert.match(p.root.textContent, /Rounds down\./);
  const n = p.sent.length; p.clickKey('local|retryAI'); assert.deepEqual(p.sent.slice(n), [{ type: 'explanation', cid: 'c1', at: 12 }]);
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'ready', sections: [{ title: 'Why', text: 'Uses `floor` <b>now</b>' }], steps: [], provider: 'Claude Code' });
  assert.match(p.root.textContent, /Explained by Claude Code/); assert.ok(p.root.textContent.includes('Uses floor <b>now</b>')); assert.equal(p.root.all().find(n => n.tag === 'code' && n.textContent === 'floor').textContent, 'floor');
});
test('an answer that arrives while its card is off screen is there when the card returns', () => {
  const p = page(), shown = state({ autoExplain: true, preview: card({ local: { sections: [{ title: 'What it does now', text: 'Rounds down.' }], steps: [] } }) });
  p.draw(shown); p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'loading' });
  p.type(p.byKey('local|search'), 'zzz'); assert.ok(!/Checking this change/.test(p.root.textContent));
  p.draw({ kind: 'explanation', cid: 'c1', at: 11, status: 'ready', sections: [{ title: 'Old', text: 'STALE' }], steps: [], provider: 'X' });
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'ready', sections: [{ title: 'Why', text: 'ARRIVED' }], steps: [], provider: 'X' });
  assert.ok(!/ARRIVED/.test(p.root.textContent));
  const n = p.sent.length;
  p.type(p.byKey('local|search'), '');
  assert.match(p.root.textContent, /ARRIVED/); assert.doesNotMatch(p.root.textContent, /STALE|Checking this change/);
  assert.equal(p.sent.slice(n).filter(m => m.type === 'explanation').length, 0);
});
test('1, 2 and 3 switch panes, and no key on Insights decides anything', () => {
  const p = page(); p.draw(tableState()); p.key('j'); p.key('3');
  assert.equal(p.byKey('local|tabInsights').attrs['aria-selected'], 'true');
  const n = p.sent.length; for (const k of ['a', 'x', 'n', 'd', 'u', 'r', 'Enter', 'w']) p.key(k); assert.equal(p.sent.length, n);
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'inbox', status: 'local', view: null });
  assert.equal(p.byKey('local|tabInsights').attrs['aria-selected'], 'true'); // a late message does not pull the reader away
  p.key('1'); assert.equal(p.byKey('local|tabInbox').attrs['aria-selected'], 'true');
});
test('a walkthrough answer shows its steps and asks the follow-up that is pressed', () => {
  const p = page(); p.draw(tableState());
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: { title: 'How?', question: 'How?', provider: 'Claude Code', sections: [{ title: 'Now', text: 'It adds.' }], steps: ['Read `a`', 'Return'], followUps: ['What about negatives?'] } });
  const t = p.root.textContent; assert.match(t, /Answered by Claude Code/); assert.match(t, /It adds\./);
  assert.deepEqual(p.root.all().filter(n => n.tag === 'li').map(n => n.textContent), ['Read a', 'Return']);
  p.clickKey('wt|next|What about negatives?'); assert.equal(p.sent.at(-1).action, 'explore'); assert.equal(p.sent.at(-1).question, 'What about negatives?');
});
test('dashes become a list, and the steps come before the long detail', () => {
  const p = page(); p.draw(tableState());
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: { title: 'How?', question: 'How?', sections: [{ title: 'Now', text: 'It adds.' }, { title: 'Risks', text: 'Two things:\n- It throws\n- It `rounds`\nThat is all.' }], steps: ['Read', 'Return'] } });
  assert.deepEqual(p.root.all().filter(n => n.tag === 'li').map(n => n.textContent), ['Read', 'Return', 'It throws', 'It rounds']);
  assert.match(p.root.textContent, /Two things:/); assert.match(p.root.textContent, /That is all\./);
});
test('AI tab switches via 4, renders provider chain, reorders, presets OpenAI-compatible, and displays fallbackFrom', () => {
  const p = page();
  p.draw(state({ autoExplain: true, preview: card({ local: { sections: [{ title: 'What it does now', text: 'Rounds down.' }], steps: [] } }) }));
  p.draw({
    kind: 'explanation', cid: 'c1', at: 12, status: 'ready',
    sections: [{ title: 'Why', text: 'Uses `floor`' }, { title: 'Example', text: '1.9 -> 1' }],
    steps: [], provider: 'Codex', providerId: 'codex',
    fallbackFrom: [{ id: 'agy', label: 'Antigravity', error: 'Please sign in' }],
  });
  assert.match(p.root.textContent, /Explained by Codex \(fallback from Antigravity\)/);

  p.key('4');
  assert.equal(p.byKey('local|tabAi').attrs['aria-selected'], 'true');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'refresh' });

  p.draw({
    kind: 'ai', trusted: true, autoExplain: true, fallback: true,
    order: ['agy', 'codex', 'openai', 'claude', 'editor'],
    chain: ['agy', 'codex'],
    workspaceName: 'demo',
    providers: [
      { id: 'agy', label: 'Antigravity', kind: 'cli', isolation: 'Plan mode', enabled: true, installed: true, available: true, model: '', defaultModel: '', deepModel: '', binaryPath: '', detectedPath: '/bin/agy', statusText: 'Ready', test: null },
      { id: 'codex', label: 'Codex', kind: 'cli', isolation: 'Read-only sandbox', enabled: true, installed: true, available: true, model: '', defaultModel: '', deepModel: '', binaryPath: '', detectedPath: '/bin/codex', statusText: 'Ready', test: { status: 'ok', detail: 'Codex', latencyMs: 1200 } },
      { id: 'openai', label: 'OpenAI-compatible', kind: 'http', isolation: 'HTTPS', enabled: false, installed: false, available: false, endpoint: '', model: '', configured: false, hasKey: false, authorized: false, statusText: 'Needs setup', presets: [{ id: 'ollama', label: 'Ollama', endpoint: 'http://127.0.0.1:11434/v1/chat/completions', model: 'qwen2.5-coder:7b' }], test: null },
      { id: 'claude', label: 'Claude Code', kind: 'cli', isolation: 'All tools off', enabled: false, installed: true, available: true, model: '', defaultModel: 'haiku', deepModel: 'sonnet', binaryPath: '', detectedPath: '/bin/claude', statusText: 'Installed', test: null },
      { id: 'editor', label: 'Editor model', kind: 'editor', isolation: 'Built-in API', enabled: false, installed: false, available: false, model: '', editorModels: [], statusText: 'No editor model', test: null },
    ],
  });
  const t = p.root.textContent;
  assert.match(t, /Order: Antigravity → Codex/);
  assert.match(t, /#1 Default/);
  assert.match(t, /Connected · Codex · 1\.2s/);

  p.clickKey('ai|default|codex');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setDefault', id: 'codex' });
  p.clickKey('ai|up|codex');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'move', id: 'codex', delta: -1 });
  p.clickKey('ai|test|agy');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'testProvider', id: 'agy' });
  p.clickKey('ai|preset|ollama');
  p.clickKey('ai|saveOpenAi');
  assert.deepEqual(p.sent.at(-1), {
    type: 'ai', action: 'saveOpenAi',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'qwen2.5-coder:7b',
    apiKey: '',
    authorizeWorkspace: false,
  });
  p.key('1');
  assert.equal(p.byKey('local|tabInbox').attrs['aria-selected'], 'true');
});
test('offer box includes Choose provider button that opens AI tab', () => {
  const p = page(); p.draw(state({ autoExplain: true, preview: card({ local: { sections: [{ title: 'What it does now', text: 'Rounds down.' }], steps: [] } }) }));
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'offer', provider: { id: 'agy', label: 'Antigravity' }, available: [{ id: 'agy', label: 'Antigravity' }, { id: 'codex', label: 'Codex' }] });
  assert.match(p.root.textContent, /Also available: Codex/);
  p.clickKey('local|chooseAI');
  assert.equal(p.byKey('local|tabAi').attrs['aria-selected'], 'true');
});
test('text size defaults to 14px, clamps live updates, and adjusts via AI tab controls', () => {
  const pkg = require('../package.json');
  const fsProp = pkg.contributes.configuration.properties['agentReview.fontSize'];
  assert.ok(fsProp, 'agentReview.fontSize must be registered in package.json');
  assert.equal(fsProp.type, 'number');
  assert.equal(fsProp.default, 14);
  assert.equal(fsProp.minimum, 11);
  assert.equal(fsProp.maximum, 20);
  assert.equal(fsProp.scope, 'application');
  assert.match(CSS, /--fs:14px;/);
  assert.match(CSS, /--t3:var\(--fs\);/);
  const props = {};
  const p = page();
  p.doc.body = { style: { setProperty: (k, v) => { props[k] = v; } } };
  p.draw(state({ fontSize: 16 }));
  assert.equal(props['--fs'], '16px');
  p.draw({ kind: 'fontSize', fontSize: 40 });
  assert.equal(props['--fs'], '20px');
  p.draw({ kind: 'fontSize', fontSize: 4 });
  assert.equal(props['--fs'], '11px');
  p.key('4');
  p.draw({ kind: 'ai', trusted: true, autoExplain: true, fontSize: 16, fallback: true, order: [], chain: [], providers: [] });
  assert.match(p.root.textContent, /16 px/);
  p.clickKey('ai|fontInc');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setFontSize', fontSize: 17 });
  p.clickKey('ai|fontDec');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setFontSize', fontSize: 15 });
  p.clickKey('ai|fontReset');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setFontSize', fontSize: 14 });
});
test('a narrow table hides Lines and Risk until the reader asks for them, keeping Decide in view', () => {
  const p = page(); p.win.innerWidth = 300;
  p.draw(tableState()); p.clickKey('local|view|table');
  const heads = () => p.root.all().filter(n => n.tag === 'th').map(n => n.textContent);
  assert.deepEqual(heads(), ['', 'File', 'Decide']);
  assert.match(p.root.textContent, /Columns \(2 hidden\)/);
  assert.match(p.root.textContent, /Lines and Risk hidden to fit this narrow panel/);
  const table = p.root.all().find(n => n.tag === 'table');
  assert.equal(table.style.minWidth, '196px');
  // Checking a hidden column pins it open even at narrow width.
  const linesBox = p.byKey('col|lines'); linesBox.checked = true; linesBox.onchange();
  assert.deepEqual(heads(), ['', 'File', 'Lines', 'Decide']);
  assert.match(p.root.textContent, /Columns \(1 hidden\)/);
  // Widening restores the remaining selected column automatically.
  p.win.innerWidth = 420; p.draw(tableState());
  assert.deepEqual(heads(), ['', 'File', 'Lines', 'Risk', 'Decide']);
  assert.match(CSS, /overflow-x:clip/);
  assert.match(CSS, /@media \(max-width:260px\)\{[^}]*\.tabs\{[^}]*overflow-x:auto/);
});

const quizItem = { question: 'What does floor(2.9) return?', options: ['3', '2', '2.9'], correct: 1, explanation: 'The new floor call rounds down.' };
const lesson = {
  kind: 'explanation', cid: 'c1', at: 12, status: 'ready', provider: 'Test model',
  excerpt: 'Excerpt · new lines 84–91', sections: [{ title: 'Why', text: 'A cent can disappear.' }, { title: 'Gotcha', text: 'Watch negative amounts.' }],
  steps: ['Read 1.8', '⚡ floor(1.8) → 1', 'Return 1'], quiz: [quizItem, { ...quizItem, question: 'What about 2.1?' }], followUps: ['What happens on refunds?'],
};
test('a diff quiz grades locally, hides the key until answered, and survives a redraw', () => {
  const p = page(), s = guided({ autoExplain: true });
  p.draw(s); p.draw(lesson);
  const before = p.sent.length, t = p.root.textContent;
  assert.match(t, /Why.*A cent can disappear.*Step through it.*Gotcha.*Boss fight.*floor\(2.9\).*Excerpt · new lines 84–91.*Explained by Test model/);
  assert.doesNotMatch(t, /rounds down|What about 2.1|Not quite|Your pick/);
  for (const key of ['a', 'x', 'd', '2']) p.press(p.byKey('quiz|0|0'), key);
  p.clickKey('quiz|0|0');
  assert.match(p.root.textContent, /Not quite · B is correct.*floor call rounds down.*0 of 1 correct/);
  p.draw(s);
  assert.equal(p.doc.activeElement, p.byKey('quiz|feedback'));
  p.draw(lesson); assert.equal(p.doc.activeElement, p.byKey('quiz|feedback'));
  p.press(p.doc.activeElement, 'a');
  assert.equal(p.byKey('quiz|0|1').disabled, true);
  p.clickKey('quiz|next'); p.draw(s); assert.equal(p.doc.activeElement, p.byKey('quiz|question')); p.clickKey('quiz|1|1');
  assert.match(p.root.textContent, /Correct.*1 of 2 correct.*Try again/);
  p.clickKey('quiz|next');
  assert.doesNotMatch(p.root.textContent, /Your pick|1 of 2 correct/);
  assert.deepEqual(p.sent.slice(before), [{ type: 'quiz', cid: 'c1', at: 12, index: 0, pick: 0 }, { type: 'quiz', cid: 'c1', at: 12, index: 1, pick: 1 }]);
  p.clickKey('local|deeper|0');
  assert.equal(p.sent.at(-1).cid, 'c1'); assert.equal(p.sent.at(-1).question, lesson.followUps[0]);
});
test('quiz picks do not leak across revisions, disabled AI, or incomplete answers', () => {
  const p = page();
  p.draw(state({ autoExplain: true, preview: card() })); p.draw(lesson); p.clickKey('quiz|0|1');
  p.draw(state({ autoExplain: true, preview: card({ at: 13 }) }));
  p.draw(lesson); assert.doesNotMatch(p.root.textContent, /Boss fight/);
  p.draw({ ...lesson, at: 13 }); assert.doesNotMatch(p.root.textContent, /Your pick/);
  p.draw({ ...lesson, at: 13, quiz: [] }); p.clickKey('local|regenerate');
  assert.deepEqual(p.sent.at(-1), { type: 'explanation', cid: 'c1', at: 13, refresh: true });
  p.draw(state({ autoExplain: false, preview: card() })); p.draw(lesson);
  assert.doesNotMatch(p.root.textContent, /Boss fight/);
});

test('Ask shows a source location and drives the walkthrough before the overview', () => {
  const p = page(); p.draw(tableState());
  const draw = index => p.draw({ kind: 'walkthrough', sessionId: 'tour', revision: index + 1, mode: 'explore', status: 'ready',
    view: { title: 'Why?', stopTitle: 'Call', location: 'entry.js:3', explanation: 'Pass 3.', stopIndex: index, stopTotal: 2, sections: [{ title: 'Summary', text: 'Result' }] } });
  draw(0);
  assert.match(p.root.textContent, /entry.js:3/);
  p.clickKey('wt|showStop'); assert.equal(p.sent.at(-1).action, 'showStop');
  p.clickKey('wt|nextStop'); assert.equal(p.sent.at(-1).delta, 1);
  draw(1);
  p.clickKey('wt|prevStop'); assert.equal(p.sent.at(-1).delta, -1);
  p.clickKey('wt|finish'); assert.equal(p.sent.at(-1).action, 'resumeReview'); assert.equal(p.sent.at(-1).end, true);
});

// ---- stay on par: the card reads top to bottom ----
const local = { sections: [{ title: 'What it does now', text: 'LOCAL reading.' }], steps: [] };
const code = { removed: ['if (a > 3) {', '<b>old</b> `tick`'], added: ['if (a >= 3) {'], more: 2 };
const whyText = 'Product asked to block <img src=x> from the `third` try.';
const exp = p => p.root.all().find(n => n.className === 'explanation');
const auto = o => state({ autoExplain: true, ...o });
const rich1 = card({ local, code, why: whyText });
const shapes = {
  preview: p => p.draw(auto({ preview: rich1 })),
  focused: p => { p.draw(auto()); p.draw({ kind: 'focus', card: rich1 }); },
  guided: p => p.draw(guided({ autoExplain: true, card: rich1 })),
};
const answerOf = o => ({ ...lesson, requiresExplanation: true, sections: [{ title: 'Refunds can lose a cent', text: 'A cent can disappear.' }, { title: 'Gotcha', text: 'Watch negative amounts.' }], ...o });
const skip = answerOf({ requiresExplanation: false, sections: [], steps: [], quiz: [], followUps: [] });
const loading = { kind: 'explanation', cid: 'c1', at: 12, status: 'loading' };

for (const [name, show] of Object.entries(shapes)) {
  test(`${name}: a minor change leaves the explanation empty and keeps everything needed to decide`, () => {
    const p = page(); show(p);
    assert.match(exp(p).textContent, /LOCAL reading/);
    p.draw(loading); assert.match(exp(p).textContent, /Checking this change…/); assert.doesNotMatch(p.root.textContent, /walkthrough and quiz/);
    p.draw(skip);
    assert.equal(exp(p).kids.length, 0);
    const t = p.root.textContent;
    assert.match(t, /pay\.js · calcDiscount\(\)/); assert.match(t, /if \(a >= 3\)/); assert.match(t, /Why, from your agent/); assert.match(t, /HIGH · eval/);
    assert.ok(p.find('askChange', '') || p.byKey('local|askChange'));
    assert.ok(name === 'preview' ? p.find('visualizeChange', 'c1') : p.find('openChange', 'c1') && p.find('changeAccept', 'c1'));
    assert.equal(p.byKey('local|readHere').hidden, true);
  });
  test(`${name}: path, changed lines, why, then the explanation`, () => {
    const p = page(); show(p); p.draw(answerOf({ followUps: ['Who calls `charge`?'] }));
    const t = p.root.textContent;
    const order = ['pay.js · calcDiscount()', 'if (a >= 3) {', 'Why, from your agent', 'Refunds can lose a cent', 'A cent can disappear.', 'Step through it', 'Gotcha', 'Boss fight', 'Who calls', 'Explained by Test model', 'Ask walkthrough'];
    const at = order.map(k => t.lastIndexOf(k));
    assert.ok(at.every(i => i >= 0), JSON.stringify(order.filter((k, i) => at[i] < 0)));
    assert.deepEqual(at, [...at].sort((a, b) => a - b));
    assert.equal(p.root.all().find(n => n.className === 'lead').textContent, 'Refunds can lose a cent');
    assert.ok(!exp(p).textContent.includes('Why, from your agent')); // the why is not part of the AI area
    assert.equal(p.byKey('local|deeper|0').all().find(n => n.tag === 'code').textContent, 'charge');
    assert.doesNotMatch(t, /`charge`/);
    p.clickKey('local|readHere'); assert.deepEqual(p.sent.at(-1), { type: 'readHere', cid: 'c1', at: 12 });
  });
}
test('changed lines are literal text, never code spans or HTML; the why is text with code', () => {
  const p = page(); shapes.focused(p);
  const strip = p.root.all().find(n => n.className === 'code');
  assert.match(strip.textContent, /<b>old<\/b> `tick`/); assert.match(strip.textContent, /\+2 more lines/); assert.match(strip.textContent, /−/);
  assert.equal(strip.all().filter(n => n.tag === 'code').length, 0);
  const why = p.root.all().find(n => n.className === 'why');
  assert.match(why.textContent, /<img src=x>/); assert.equal(why.all().find(n => n.tag === 'code').textContent, 'third');
});
test('a card without code, why or learning still offers its diff and draws no empty boxes', () => {
  const p = page(); p.draw(auto({ preview: card() }));
  assert.ok(p.find('visualizeChange', 'c1'));
  assert.equal(p.root.all().filter(n => n.className === 'code' || n.className === 'why').length, 0);
  p.draw(auto({ preview: card({ code: { removed: [], added: [], more: 0 }, why: '' }) }));
  assert.equal(p.root.all().filter(n => n.className === 'code' || n.className === 'why').length, 0);
});
test('true, answered, false, then the same true starts fresh; a stale false is ignored; a redraw asks nothing', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf());
  p.clickKey('local|step'); p.clickKey('quiz|0|1'); assert.match(p.root.textContent, /Your pick/);
  p.draw({ ...skip, at: 11 }); assert.match(p.root.textContent, /Your pick/);
  const n = p.sent.length; shapes.preview(p); assert.equal(p.sent.length, n);
  p.draw(skip); assert.equal(exp(p).kids.length, 0); p.draw(answerOf());
  assert.doesNotMatch(p.root.textContent, /Your pick/); assert.equal(p.root.all().filter(n => n.tag === 'li').length, 1);
});
test('the Ask walkthrough quiz is untouched by a minor change and never posts a grade', () => {
  const p = page(); shapes.preview(p); p.draw(skip);
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: { title: 'How?', quiz: [quizItem] } });
  const n = p.sent.length; p.clickKey('quiz|0|1'); assert.match(p.root.textContent, /Correct/); assert.equal(p.sent.length, n);
});
test('a diagram is drawn only when the answer has one', () => {
  const p = page(); p.doc.body = { matches: () => false };
  p.win.mermaid = { initialize() {}, render: () => new Promise(() => {}) };
  const figures = () => p.root.all().filter(n => n.tag === 'figure').length;
  p.draw(auto({ preview: card() })); p.draw(answerOf({ diagram: null })); assert.equal(figures(), 0);
  p.draw(answerOf({ diagram: { type: 'flow', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b' }] } })); assert.equal(figures(), 1);
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: { title: 'How?', steps: ['a', 'b'] } });
  assert.equal(figures() - 1, 0); // only the hidden Inbox figure remains
});
test('when an answer arrives the reader keeps their scroll position and focus', () => {
  const p = page(); shapes.focused(p);
  p.draw({ kind: 'explanation', cid: 'c1', at: 12, status: 'offer', provider: { id: 'claude', label: 'Claude Code' } });
  p.byKey('local|approveAI').focus(); p.win.scrollY = 320; p.win.at = 0;
  p.draw(loading); assert.equal(p.win.at, 320); assert.equal(p.doc.activeElement, p.byKey('local|title'));
  p.draw(answerOf()); p.byKey('local|deeper|0').focus(); p.draw(answerOf()); assert.equal(p.doc.activeElement, p.byKey('local|deeper|0'));
  p.byKey('local|askChange').focus(); const ask = p.doc.activeElement; p.draw(answerOf()); assert.equal(p.doc.activeElement, ask);
});
test('explanationReset forgets the answer and asks again only on the next draw; a direct approval is not asked twice', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf()); p.clickKey('quiz|0|1');
  const n = p.sent.length; p.draw({ kind: 'explanationReset' });
  assert.match(exp(p).textContent, /LOCAL reading/); assert.doesNotMatch(p.root.textContent, /Your pick|Refunds can lose/); assert.equal(p.sent.length, n);
  p.draw(loading); shapes.preview(p); assert.equal(p.sent.length, n); // the host is already on it
  p.draw({ kind: 'explanationReset' }); shapes.preview(p); assert.deepEqual(p.sent.slice(n), [{ type: 'explanation', cid: 'c1', at: 12 }]);
});

// ---- step through it ----
test('the dry run plays one step at a time, asks before the pivot, and keeps its place across redraws', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf());
  const steps = () => p.root.all().filter(n => n.tag === 'li').map(n => n.textContent), next = () => p.byKey('local|step');
  const list = p.root.all().find(n => n.tag === 'ol'); assert.equal(list.attrs['aria-live'], 'polite');
  assert.deepEqual(steps(), ['Read 1.8']); assert.equal(next().textContent, 'Reveal what happens'); assert.match(p.root.textContent, /Work out the next step/);
  const b = next(); b.focus(); b.onclick();
  assert.equal(next(), b); assert.equal(p.doc.activeElement, b); assert.equal(steps().length, 2);
  assert.equal(b.textContent, 'Next step'); assert.doesNotMatch(p.root.textContent, /Work out the next step/);
  shapes.preview(p); p.draw(answerOf()); assert.equal(steps().length, 2); assert.equal(p.doc.activeElement, next());
  next().onclick(); assert.equal(steps().length, 3); assert.equal(next().textContent, 'Run it again'); assert.equal(p.byKey('local|showAll').hidden, true);
  next().onclick(); assert.equal(steps().length, 1);
});
test('Show all reveals every step, is remembered for later cards, and Run it again goes back to stepping', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf());
  p.clickKey('local|showAll'); assert.equal(p.root.all().filter(n => n.tag === 'li').length, 3);
  assert.equal(p.doc.activeElement, p.byKey('local|step')); assert.equal(p.win.saved.showAll, true);
  const q = page({ showAll: true }); shapes.preview(q); q.draw(answerOf());
  assert.equal(q.root.all().filter(n => n.tag === 'li').length, 3);
  q.clickKey('local|step'); assert.equal(q.root.all().filter(n => n.tag === 'li').length, 1); assert.equal(q.win.saved.showAll, false);
});
test('a single step needs no buttons', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf({ steps: ['Only one'] }));
  assert.equal(p.byKey('local|step'), undefined);
});

// ---- the list and the AI tab ----
test('the file list names the top risk even when no line was flagged', () => {
  const p = page();
  p.draw(state({ groups: [{ time: 1, files: [file({ flags: [], riskLevel: 'critical', hunks: [hunk({ risks: [{ level: 'caution', label: 'loop' }] }), hunk({ index: 1, cid: 'c2', risks: [{ level: 'critical', label: 'permission check removed' }] })] })] }] }));
  const row = p.find('open', 'r\0a.py'); assert.match(row.textContent, /HIGH · permission check removed/); assert.match(row.attrs['aria-label'], /permission check removed/);
  p.draw(state({ groups: [{ time: 1, files: [file({ flags: [], riskLevel: 'hygiene' })] }] })); assert.doesNotMatch(p.find('open', 'r\0a.py').textContent, /check|LOW/);
});
test('the AI tab offers the instructions that record why', () => {
  const p = page(); p.draw(state()); p.key('4');
  p.draw({ kind: 'ai', trusted: true, providers: [], chain: [] });
  assert.match(p.root.textContent, /Why, from your agent/); assert.match(p.root.textContent, /stays on this machine/);
  p.clickKey('ai|copyWhy'); assert.deepEqual(p.sent.at(-1), { type: 'copyWhyInstructions' });
});

// ---- on par ----
const day = 86400000;
const fuzzy = () => [
  { id: 'f1', path: 'src/pay/retry.js', title: 'Payments retry five times', time: Date.now() - 2 * day - 1000, quiz: [quizItem] },
  { id: 'f2', path: 'src/session.js', title: 'Sessions last longer', time: Date.now() - 1000, quiz: [{ ...quizItem, question: 'How long is a session?' }] },
];
const learning = () => ({ got: 2, total: 4, fuzzy: fuzzy() });
const recap = o => ({ filesReviewed: 4, accepted: 6, rejected: 0, unread: 2, learned: [{ title: 'Block starts at three', path: 'src/rate.js', got: true }, { title: 'Payments retry five times', path: 'src/pay/retry.js', got: false }], ...o });

test('the recap says what you now know and what is still fuzzy', () => {
  const p = page(); p.draw(state({ groups: [], recap: recap(), learning: learning() }));
  const t = p.root.textContent;
  assert.match(t, /You're on par with 1 of 2 changes/); assert.match(t, /Got it.*Block starts at three.*rate\.js.*Still fuzzy.*Payments retry five times.*retry\.js/); assert.match(t, /2 accepted unread/);
  assert.doesNotMatch(t, /0 changes|0 feedback|0 flagged/);
  assert.equal(p.byKey('local|rematch').textContent, 'Rematch · 2 questions'); assert.match(p.byKey('local|rematch').className, /main/);
  assert.equal(p.root.all().filter(n => n.tag === 'button' && /\bmain\b/.test(n.className)).length, 1);
});
test('without learning the recap shows counts only', () => {
  const p = page(); p.draw(state({ groups: [], recap: { filesReviewed: 1, accepted: 1, rejected: 0 } }));
  assert.doesNotMatch(p.root.textContent, /on par|Got it|fuzzy|unread|Rematch/); assert.match(p.find('copySummary').className, /main/);
});
test('rematch asks one at a time, posts each pick, survives the host dropping the entry, and ends on par', () => {
  const p = page(), before = state({ groups: [], recap: recap(), learning: learning() }); p.draw(before);
  p.clickKey('local|rematch');
  assert.match(p.root.textContent, /From retry\.js, 2 days ago/); assert.doesNotMatch(p.root.textContent, /How long is a session|Review complete/);
  assert.equal(p.doc.activeElement, p.byKey('quiz|r0|question'));
  p.clickKey('local|openLearned'); assert.deepEqual(p.sent.at(-1), { type: 'openLearned', id: 'f1' });
  p.clickKey('quiz|r0|1'); assert.deepEqual(p.sent.at(-1), { type: 'rematch', id: 'f1', pick: 1 });
  assert.equal(p.doc.activeElement, p.byKey('quiz|r0|feedback'));
  p.draw(state({ groups: [], recap: recap(), learning: { got: 3, total: 4, fuzzy: fuzzy().slice(1) } }));
  assert.match(p.root.textContent, /From retry\.js/); assert.equal(p.doc.activeElement, p.byKey('quiz|r0|feedback'));
  p.clickKey('quiz|r0|next'); assert.match(p.root.textContent, /From session\.js, today/); assert.equal(p.doc.activeElement, p.byKey('quiz|r1|question'));
  p.clickKey('quiz|r1|1'); p.draw(state({ groups: [], recap: recap(), learning: { got: 4, total: 4, fuzzy: [] } }));
  p.clickKey('quiz|r1|next');
  assert.match(p.root.textContent, /You're on par\./); assert.equal(p.doc.activeElement, p.byKey('local|rematchDone'));
  p.clickKey('local|rematchDone'); assert.match(p.root.textContent, /Review complete/); assert.equal(p.doc.activeElement, p.byKey('copySummary|'));
});
test('a wrong rematch pick is said plainly and the end does not claim par', () => {
  const p = page(); p.draw(state({ groups: [], learning: { got: 0, total: 1, fuzzy: fuzzy().slice(0, 1) } }));
  p.clickKey('local|rematch'); p.clickKey('quiz|r0|0');
  assert.deepEqual(p.sent.at(-1), { type: 'rematch', id: 'f1', pick: 0 }); assert.match(p.root.textContent, /Not quite · B is correct/);
  p.clickKey('quiz|r0|next'); assert.match(p.root.textContent, /1 still fuzzy/); assert.doesNotMatch(p.root.textContent, /You're on par/);
});
test('the empty state offers the questions, and a rematch stays put when new changes arrive', () => {
  const p = page(); p.draw(state({ groups: [], learning: learning() }));
  assert.match(p.root.textContent, /While you wait: 2 questions on code you accepted/);
  p.clickKey('local|rematch'); p.draw(state({ learning: learning() }));
  assert.match(p.root.textContent, /From retry\.js/); p.clickKey('local|rematchClose'); assert.doesNotMatch(p.root.textContent, /From retry\.js/);
  p.draw(state({ groups: [], learning: learning() })); p.clickKey('local|rematch'); p.clickKey('local|rematchClose'); assert.equal(p.doc.activeElement, p.byKey('local|rematch'));
});
test('the threshold card keeps its example first and lets the changed lines replace What changed', () => {
  const p = page(); shown(p, { code, why: whyText });
  const t = p.root.textContent;
  assert.doesNotMatch(t, /What changed/);
  assert.ok(t.indexOf('750 passes this check now.') < t.indexOf('if (a >= 3)'));
});
test('only a step that was just asked for animates, and follow-ups in Ask show code, not backticks', () => {
  const p = page(); shapes.preview(p); p.draw(answerOf());
  const items = () => p.root.all().filter(n => n.tag === 'li').map(n => /enter/.test(n.className));
  p.clickKey('local|step'); assert.deepEqual(items(), [false, true]);
  p.draw(answerOf()); assert.deepEqual(items(), [false, false]);
  p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: { title: 'How?', followUps: ['Who calls `charge`?'] } });
  const b = p.byKey('wt|next|Who calls `charge`?'); assert.equal(b.textContent, 'Who calls charge?'); assert.equal(b.all().find(n => n.tag === 'code').textContent, 'charge');
});

// ---- whole-project scope in the Ask pane ----
const wtDraw = (p, o = {}) => p.draw({ kind: 'walkthrough', sessionId: 's', revision: 1, mode: 'explore', status: 'ready', view: null, ...o });
test('the Ask pane has a two-option scope control, remembered with the kept page state, and says what whole project sends', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const files = p.byKey('wt|scope|files'), project = p.byKey('wt|scope|project');
  assert.deepEqual([files.textContent, project.textContent], ['This code', 'Whole project']);
  assert.deepEqual([files.attrs['aria-pressed'], project.attrs['aria-pressed']], ['true', 'false']);
  assert.equal(files.tag, 'button'); // reachable and operable by keyboard
  assert.doesNotMatch(p.root.textContent, /list of file names/);
  project.onclick();
  assert.deepEqual([p.byKey('wt|scope|files').attrs['aria-pressed'], p.byKey('wt|scope|project').attrs['aria-pressed']], ['false', 'true']);
  assert.match(p.root.textContent, /Sends your question, a list of file names and the code it picks\. Secret and git-ignored files are left out\./);
  assert.equal(p.win.saved.scope, 'project');
  // the name of the provider appears once the page knows it, and not before
  p.draw({ kind: 'ai', defaultLabel: 'Claude Code', providers: [], chain: [] });
  assert.match(p.root.textContent, /the code it picks to Claude Code\. Secret/);
  p.byKey('wt|scope|files').onclick();
  assert.doesNotMatch(p.root.textContent, /list of file names/);
  assert.equal(p.win.saved.scope, 'files');
  // a returning page starts where the reader left it, and ignores anything else
  const back = page({ scope: 'project' }); back.draw(state({ groups: [] })); wtDraw(back);
  assert.equal(back.byKey('wt|scope|project').attrs['aria-pressed'], 'true');
  const odd = page({ scope: { x: 1 } }); odd.draw(state({ groups: [] })); wtDraw(odd);
  assert.equal(odd.byKey('wt|scope|files').attrs['aria-pressed'], 'true');
});

test('research is offered for stories only, is remembered, travels with the question, and needs a coding agent', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const go = () => { p.type(p.byKey('wt|ask'), `q${p.sent.length}`); p.byKey('wt|go').onclick(); return p.sent.at(-1); };
  assert.equal(p.byKey('wt|research').attrs['aria-pressed'], 'false');
  assert.ok(!('research' in go()));
  p.byKey('wt|research').onclick();
  assert.deepEqual([p.byKey('wt|research').attrs['aria-pressed'], p.win.saved.research, go().research], ['true', true, true]);
  const ai = (chain, kind) => p.draw({ kind: 'ai', defaultLabel: 'X', chain, providers: [{ id: 'codex', label: 'Codex', kind: 'cli', enabled: true }, { id: 'openai', label: 'API', kind: 'http', enabled: true }] });
  ai(['openai', 'codex']);
  assert.match(p.root.textContent, /Codex reads this project and searches the web/);
  ai(['openai']);
  assert.equal(p.byKey('wt|research').disabled, true);
  assert.match(p.root.textContent, /Research needs Antigravity, Codex or Claude Code/);
  assert.ok(!('research' in go()));
  ai([]); // none switched on yet: asking brings the offer
  assert.equal(go().research, true);
  p.byKey('wt|format|tour').onclick();
  assert.equal(p.byKey('wt|research'), undefined);
  assert.ok(!('research' in go()));
});

test('the sources of a story are listed and open by their place in the list', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { view: { title: 'T', story: true, explanation: 'x', sources: [{ title: 'Report', site: 'esa.int' }], unresearched: 'Codex (usage limit)' } });
  assert.match(p.root.textContent, /Web sources \(1\).*Report \(esa\.int\)/s);
  assert.match(p.root.textContent, /Told without research\. Codex \(usage limit\)/);
  p.byKey('wt|source|0').onclick();
  assert.deepEqual([p.sent.at(-1).action, p.sent.at(-1).index], ['openWebSource', 0]);
});

test('the scope control keeps keyboard focus on itself when the pane is redrawn', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const project = p.byKey('wt|scope|project');
  project.focus(); project.onclick();
  assert.equal(p.doc.activeElement.dataset.key, 'wt|scope|project');
  assert.notEqual(p.doc.activeElement, project);
});

test('every question, follow-up and idea in the Ask pane carries the scope, and a typed question stays with the change on show', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { view: { title: 'How?', followUps: ['What next?'], cid: 'c1' } });
  p.byKey('wt|format|tour').onclick();
  const ask = p.byKey('wt|ask'); p.type(ask, 'how does login work?');
  p.byKey('wt|go').onclick();
  const plain = p.sent.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(plain)), { type: 'walkthrough', action: 'explore', sessionId: 's', revision: 1, question: 'how does login work?', cid: 'c1' });
  assert.equal(p.byKey('wt|ask').placeholder, 'Ask about this change');
  p.byKey('wt|next|What next?').onclick();
  assert.ok(!('scope' in p.sent.at(-1)));
  p.byKey('wt|scope|project').onclick();
  p.type(p.byKey('wt|ask'), 'how does login work?');
  p.byKey('wt|go').onclick();
  assert.equal(p.sent.at(-1).scope, 'project');
  assert.equal(p.sent.at(-1).question, 'how does login work?');
  p.byKey('wt|next|What next?').onclick();
  assert.deepEqual([p.sent.at(-1).scope, p.sent.at(-1).cid, p.sent.at(-1).question], ['project', 'c1', 'What next?']);
  p.byKey('wt|symbol').onclick();
  assert.equal(p.sent.at(-1).scope, 'project');
  // the page is a boundary: it only ever names the one scope
  assert.ok(p.sent.every(m => m.scope === undefined || m.scope === 'project'));

  // With no change on show, a typed question searches the code as it always did.
  const q = page(); q.draw(state({ groups: [] })); wtDraw(q, { view: { title: 'How?' } });
  assert.equal(q.byKey('wt|ask').placeholder, 'Ask about a feature or symbol');
  q.type(q.byKey('wt|ask'), 'how does login work?'); q.byKey('wt|go').onclick();
  assert.equal(q.sent.at(-1).cid, undefined);
});

test('while it works the page shows each step and cancel stops it; the answer lists the files read behind a collapsed heading', () => {
  const p = page(); p.draw(state({ groups: [] }));
  for (const step of ['Looking at the file list', 'Reading 3 files', 'Writing the walkthrough']) {
    wtDraw(p, { status: 'waiting', revision: p.sent.length + 2, view: { title: 'How?', question: 'How?', explanation: step } });
    assert.match(p.root.textContent, new RegExp(step));
    assert.ok(p.byKey('wt|cancel'));
  }
  p.byKey('wt|cancel').onclick();
  assert.equal(p.sent.at(-1).action, 'cancel');
  wtDraw(p, { revision: 99, view: { title: 'How?', question: 'How?', location: 'src/a.js:3–5', stopIndex: 0, stopTotal: 2, stopTitle: 'one', explanation: 'x', filesRead: ['src/a.js:1–7', 'src/b.js:2–9'] } });
  const list = p.byKey('wt|filesRead');
  assert.equal(list.tag, 'details');
  assert.notEqual(list.open, true);
  assert.equal(list.kids[0].textContent, 'Files read (2)');
  const items = list.all().filter(n => n.dataset.key?.startsWith('wt|read|'));
  assert.deepEqual(items.map(n => n.textContent), ['src/a.js:1–7', 'src/b.js:2–9']);
  items[1].onclick();
  assert.deepEqual([p.sent.at(-1).action, p.sent.at(-1).index], ['openRead', 1]);
  assert.ok(!('path' in p.sent.at(-1)) && !('file' in p.sent.at(-1)));
  wtDraw(p, { revision: 100, view: { title: 'How?', explanation: 'x' } });
  assert.equal(p.byKey('wt|filesRead'), undefined);
});

test('the scope control and file list use only classes the theme already styles', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { view: { title: 'How?', location: 'a.js:1–2', stopIndex: 0, stopTotal: 1, explanation: 'x', filesRead: ['a.js:1–2'] } });
  p.byKey('wt|scope|project').onclick();
  const used = new Set(p.root.all().filter(n => n.dataset.key?.startsWith('wt|scope|') || n.dataset.key?.startsWith('wt|read|')).map(n => n.className));
  assert.deepEqual([...used].sort(), ['', 'link mono']);
  assert.ok(p.byKey('wt|scope|files').all().every(n => n.tag === 'button')); // text only: no icons or emoji
  assert.match(CSS, /\.seg\{display:inline-flex/);
  assert.match(CSS, /\.seg button\[aria-pressed=true\]/);
  assert.match(CSS, /button\.link\b/);
});

test('a question asked from a change card follows the remembered scope', () => {
  for (const [kept, expected] of [[{ scope: 'project' }, 'project'], [undefined, undefined]]) {
    const p = page(kept); shapes.guided(p); p.draw(answerOf({ followUps: ['What about refunds?'] }));
    p.byKey('local|askChange').onclick();
    assert.equal(p.sent.at(-1).action, 'explore');
    assert.equal(p.sent.at(-1).cid, 'c1');
    assert.equal(p.sent.at(-1).scope, expected);
    p.byKey('local|deeper|0').onclick();
    assert.equal(p.sent.at(-1).scope, expected);
  }
});

test('the voice card edits, saves and plays the walkthrough voice', () => {
  const p = page(); p.draw(state()); p.key('4');
  const voice = { enabled: true, autoplay: false, engine: 'local', localVoice: '', localVoices: [{ name: 'Samantha', lang: 'en_US' }], model: 'm1', voice: 'v1', hasKey: false, playing: false, speed: 1.1, speeds: [1, 1.5, 2] };
  const ai = o => ({ kind: 'ai', trusted: true, providers: [], chain: [], voice: { ...voice, ...o } });
  const choose = (key, value) => { const n = p.byKey(key); n.value = value; n.onchange(); };
  p.draw(ai());
  const box = p.byKey('ai|voice|autoplay'); box.checked = true; box.onchange();
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setVoice', name: 'autoplay', on: true });
  assert.deepEqual(p.byKey('ai|voice|speed').kids.map(o => o.value), ['1', '1.1', '1.5', '2'], 'a speed typed in settings is listed too');
  choose('ai|voice|speed', '1.5');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setVoiceSpeed', speed: 1.5 });
  choose('ai|voice|local', 'Samantha');
  p.draw(ai()); // a late update keeps what is being edited
  assert.equal(p.byKey('ai|voice|local').value, 'Samantha');
  p.press(p.byKey('ai|voice|local'), '1');
  assert.equal(p.byKey('local|tabAi').attrs['aria-selected'], 'true', 'keys typed in a list are not shortcuts');
  p.clickKey('ai|voice|play');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'playVoice', engine: 'local', localVoice: 'Samantha', model: 'm1', voice: 'v1', apiKey: '' });
  p.draw(ai({ playing: true })); p.clickKey('ai|voice|play');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'stopVoice' });

  p.draw(ai()); choose('ai|voice|engine', 'openrouter');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'loadVoiceModels' }, 'the list is fetched only once OpenRouter is chosen');
  const before = p.sent.length;
  p.clickKey('ai|voice|save');
  assert.equal(p.sent.length, before, 'nothing is sent without a key');
  assert.match(p.root.textContent, /Enter an OpenRouter API key first/);
  p.type(p.byKey('ai|voice|key'), 'sk-or-1'); p.type(p.byKey('ai|voice|model'), 'm2');
  p.clickKey('ai|voice|save');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'saveVoice', engine: 'openrouter', localVoice: '', model: 'm2', voice: 'v1', apiKey: 'sk-or-1' });
  p.draw(ai({ engine: 'openrouter', hasKey: true }));
  assert.equal(p.byKey('ai|voice|key').value, '', 'the key does not stay on the page');
  p.clickKey('ai|voice|clearKey');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'clearVoiceKey' });
  const models = [{ id: 'g/flash', voices: ['Zephyr', 'Kore'] }, { id: 'm1', voices: ['v1'] }, { id: 'q/none', voices: [] }];
  p.draw(ai({ engine: 'openrouter', hasKey: true, models }));
  choose('ai|voice|model', 'g/flash');
  assert.equal(p.byKey('ai|voice|voice').value, 'Zephyr', 'a new model starts with a voice of its own');
  choose('ai|voice|voice', 'Kore'); p.clickKey('ai|voice|save');
  assert.deepEqual([p.sent.at(-1).model, p.sent.at(-1).voice], ['g/flash', 'Kore']);
  p.draw(ai({ engine: 'openrouter', hasKey: true, models, model: 'g/flash', voice: 'v1' }));
  assert.match(p.byKey('ai|voice|voice').textContent, /v1 \(not a voice of this model\)/);
  choose('ai|voice|model', 'q/none');
  assert.deepEqual([p.byKey('ai|voice|voice').tag, p.byKey('ai|voice|voice').value], ['input', '']);
  p.clickKey('ai|voice|save');
  p.draw(ai({ localVoices: [] }));
  assert.equal(p.byKey('ai|voice|local').tag, 'input', 'without a list the name is typed');
});

test('the pictures card saves the settings, asks for a key and keeps what is being edited', () => {
  const p = page(); p.draw(state()); p.key('4');
  const images = { enabled: false, model: 'g/lite', models: null, style: 'auto', styles: [{ id: 'auto', label: 'Let the writer choose' }, { id: 'comic', label: 'Comic' }], perStory: 3, hasKey: false, hasSearchKey: false, searchError: '', sounds: true };
  const ai = o => ({ kind: 'ai', trusted: true, providers: [], chain: [], images: { ...images, ...o } });
  const choose = (key, value) => { const n = p.byKey(key); n.value = value; n.onchange(); };
  const tick = on => { const n = p.byKey('ai|images|enabled'); n.checked = on; n.onchange(); };
  p.draw(ai());
  assert.equal(p.byKey('ai|images|model'), undefined);
  assert.equal(p.byKey('ai|images|clearKey'), undefined);
  assert.match(p.root.textContent, /Story pictures.*Let stories paint diagrams and find pictures/);
  tick(true);
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'loadImageModels' });
  assert.equal(p.byKey('ai|images|model').tag, 'input', 'without a list the name is typed');
  assert.match(p.root.textContent, /This costs credits, about 50 cents at most for one story/);
  assert.match(p.root.textContent, /Most diagrams in one story/);
  assert.equal(p.byKey('ai|images|transparency'), undefined);
  const before = p.sent.length;
  p.clickKey('ai|images|save');
  assert.equal(p.sent.length, before, 'nothing is sent without a key');
  assert.match(p.root.textContent, /Enter an OpenRouter API key first/);
  p.type(p.byKey('ai|images|key'), 'sk-or-1'); choose('ai|images|style', 'comic'); choose('ai|images|perStory', '5');
  p.draw(ai()); // a late update keeps what is being edited
  assert.deepEqual([p.byKey('ai|images|enabled').checked, p.byKey('ai|images|style').value, p.byKey('ai|images|perStory').value], [true, 'comic', '5']);
  p.clickKey('ai|images|save');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'saveImages', enabled: true, model: 'g/lite', style: 'comic', perStory: 5, apiKey: 'sk-or-1' });
  p.draw(ai({ enabled: true, hasKey: true }));
  assert.equal(p.byKey('ai|images|key').value, '', 'the key does not stay on the page');

  const models = [{ id: 'g/banana' }, { id: 'g/banana:batch' }, { id: 'g/lite' }];
  p.draw(ai({ enabled: true, hasKey: true, models }));
  assert.deepEqual(p.byKey('ai|images|model').kids.map(o => o.textContent), ['g/banana', 'g/lite']);
  p.draw(ai({ enabled: true, hasKey: true, models, model: 'my/own' }));
  assert.match(p.byKey('ai|images|model').textContent, /my\/own \(not listed\)/);
  p.clickKey('ai|images|clearKey');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'clearVoiceKey' });
});

test('sounds can be switched with pictures off, and more searches are asked for with an email', () => {
  const p = page(); p.draw(state()); p.key('4');
  const images = { enabled: false, model: 'g/lite', models: [], style: 'auto', styles: [], perStory: 3, hasKey: true, hasSearchKey: false, searchError: '', sounds: true };
  const ai = o => ({ kind: 'ai', trusted: true, providers: [], chain: [], images: { ...images, ...o } });
  p.draw(ai());
  const box = p.byKey('ai|images|sounds');
  assert.equal(box.checked, true);
  box.checked = false; box.onchange();
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'setSounds', on: false });
  assert.equal(p.byKey('ai|images|email'), undefined, 'only when pictures are on');

  p.draw(ai({ enabled: true }));
  assert.match(p.root.textContent, /email goes to Openverse.*link to click.*daily limit is small/);
  const before = p.sent.length;
  p.clickKey('ai|images|getSearches');
  assert.equal(p.sent.length, before, 'nothing is sent without an email');
  p.type(p.byKey('ai|images|email'), 'me@x.org');
  p.clickKey('ai|images|getSearches');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'getSearches', email: 'me@x.org' });
  p.draw(ai({ enabled: true, searchError: 'Openverse could not be reached. Try again later.' }));
  assert.match(p.root.textContent, /could not be reached/);
  assert.equal(p.byKey('ai|images|email').value, 'me@x.org', 'kept for another try');

  p.draw(ai({ enabled: true, hasSearchKey: true }));
  assert.equal(p.byKey('ai|images|email'), undefined);
  assert.match(p.root.textContent, /Registered with Openverse/);
  p.clickKey('ai|images|removeSearches');
  assert.deepEqual(p.sent.at(-1), { type: 'ai', action: 'removeSearchKey' });
  p.draw(ai({ enabled: true }));
  assert.equal(p.byKey('ai|images|email').value, '', 'used up once registered');
});

test('the Story or Code tour choice is remembered, and only Story adds a format to the question', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const ask = q => { p.type(p.byKey('wt|ask'), q); p.byKey('wt|go').onclick(); return p.sent.at(-1); };
  assert.equal(p.byKey('wt|format|story').attrs['aria-pressed'], 'true');
  assert.equal(ask('why?').format, 'story');
  p.byKey('wt|format|tour').onclick();
  assert.equal(p.win.saved.format, 'tour');
  assert.ok(!('format' in ask('why?')));
  assert.equal(p.byKey('wt|attach'), undefined); // results belong to a story
  const back = page({ format: 'tour' }); back.draw(state({ groups: [] })); wtDraw(back);
  assert.equal(back.byKey('wt|format|tour').attrs['aria-pressed'], 'true');
});
test('attached results show as names that can be removed by position, and more can be added', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p, { attachments: ['runs/a.csv', 'runs/b.csv'] });
  assert.match(p.root.textContent, /runs\/a\.csv.*runs\/b\.csv/);
  p.byKey('wt|unattach|1').onclick();
  assert.deepEqual([p.sent.at(-1).action, p.sent.at(-1).index], ['removeResult', 1]);
  p.byKey('wt|attach').onclick();
  assert.equal(p.sent.at(-1).action, 'addResults');
});
test('a story card opens the story or finishes, and lists the results read', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { view: { title: 'The till', story: true, explanation: 'Told in its own tab.', resultsRead: ['runs/a.csv', 'runs/b.csv'] } });
  const list = p.byKey('wt|resultsRead');
  assert.equal(list.kids[0].textContent, 'Results read (2)');
  assert.match(list.textContent, /runs\/a\.csv.*runs\/b\.csv/);
  assert.equal(p.byKey('wt|showStory').textContent, 'Open the story');
  p.byKey('wt|showStory').onclick();
  assert.equal(p.sent.at(-1).action, 'showStory');
  assert.equal(p.byKey('wt|finish').textContent, 'Finish');
  p.byKey('wt|finish').onclick();
  assert.deepEqual([p.sent.at(-1).action, p.sent.at(-1).end], ['resumeReview', true]);
});

test('saved stories and pinned code are listed, and open or delete by id', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { saved: [{ id: 'abc', title: 'Why five tries', question: 'why five?', made: Date.now() }], view: { title: 'T', story: true, pins: ['a.js:3'] } });
  for (const [key, action, extra] of [['wt|saved|abc', 'openSaved', { id: 'abc' }], ['wt|unsave|abc', 'deleteSaved', { id: 'abc' }], ['wt|pin|0', 'openPin', { index: 0 }]]) {
    p.byKey(key).onclick();
    const m = p.sent.at(-1);
    assert.equal(m.action, action);
    for (const k in extra) assert.equal(m[k], extra[k]);
  }
});

test('2.3: stale, cancelled and error cards in Ask show Ask again and post retry', () => {
  const p = page(); p.draw(state({ groups: [] }));
  // Stale banner: Ask again posts retry instead of explore with empty draft.
  wtDraw(p, { status: 'stale', staleReason: 'Code changed. Refresh explanation', view: null });
  assert.equal(p.byKey('wt|refresh').textContent, 'Ask again');
  p.byKey('wt|refresh').onclick();
  assert.equal(p.sent.at(-1).action, 'retry');

  // Cancelled card: shows title, question, and Ask again.
  wtDraw(p, { revision: 2, status: 'local', staleReason: null, view: { title: 'Cancelled', question: 'why five?', explanation: 'why five?', canRetry: true } });
  assert.match(p.root.textContent, /Cancelled/);
  assert.match(p.root.textContent, /why five\?/);
  assert.equal(p.byKey('wt|retry').textContent, 'Ask again');
  p.byKey('wt|retry').onclick();
  assert.equal(p.sent.at(-1).action, 'retry');

  // Error card also shows Ask again.
  wtDraw(p, { revision: 3, status: 'error', view: { title: 'Explanation failed', explanation: 'HTTP 500' } });
  assert.equal(p.byKey('wt|retry').textContent, 'Ask again');
  p.byKey('wt|retry').onclick();
  assert.equal(p.sent.at(-1).action, 'retry');
});

test('2.2: Escape outside input in Ask switches to Inbox like 1 without ending the session', () => {
  const p = page(); p.draw(state({ groups: [] }));
  wtDraw(p, { status: 'waiting', view: { title: 'q', explanation: 'Tracing' } });
  p.type(p.byKey('wt|ask'), 'keep this draft');
  p.press(p.byKey('wt|format|tour'), 'Escape');
  assert.equal(p.byKey('local|tabInbox').attrs['aria-selected'], 'true');
  assert.equal(p.sent.at(-1).action, 'setMode');
  assert.equal(p.sent.at(-1).mode, 'inbox');
  // Returning to Ask keeps the draft.
  p.clickKey('local|tabExplore');
  assert.equal(p.byKey('wt|ask').value, 'keep this draft');
  // Escape inside Ask input still clears the draft without leaving Ask.
  p.press(p.byKey('wt|ask'), 'Escape');
  assert.equal(p.byKey('local|tabExplore').attrs['aria-selected'], 'true');
  assert.equal(p.byKey('wt|ask').value, '');
});

test('2.5: Ask scope row wraps in narrow panes while keeping each choice whole', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const scope = p.root.all().find(n => n.className === 'ex-scope');
  assert.ok(scope && scope.kids[0]?.className === 'row');
  assert.equal(scope.kids[0].kids.filter(n => n.className === 'seg').length, 2);
  assert.match(CSS, /\.ex-scope>\.row\{[^}]*flex-wrap:wrap/);
  assert.match(CSS, /\.ex-scope \.seg\{[^}]*flex:none/);
});

test('2.8: Ask draft survives a tab round trip even without saved presentation, and clears only on ended', () => {
  const { WalkthroughSession } = require('../src/walkthrough/session');
  const p = page(); p.draw(state({ groups: [] }));
  const s = new WalkthroughSession();
  s.onReady({ viewInstanceId: 'v1' });
  p.draw({ kind: 'openPane', pane: 'explore' });
  s.setMode('explore'); p.draw(s.project());
  p.type(p.byKey('wt|ask'), 'does this retry?');
  s.start({ mode: 'explore' }); p.draw(s.project());
  assert.equal(p.byKey('wt|ask').value, 'does this retry?');
  s.setMode('inbox'); p.draw(s.project());
  s.setMode('explore'); p.draw(s.project());
  assert.equal(p.byKey('wt|ask').value, 'does this retry?');
  s.end(); p.draw(s.project());
  p.draw({ kind: 'openPane', pane: 'explore' });
  assert.equal(p.byKey('wt|ask').value, '');
});

test('2.9a: Ask redraw keeps focus on the same button, moves to its row replacement when gone, else card main button', () => {
  const p = page(); p.draw(state({ groups: [] }));
  // Same button kept across stop redraw (stop 0 -> stop 1).
  wtDraw(p, { revision: 1, view: { title: 'A', location: 'a.js:1', stopIndex: 0, stopTotal: 3, explanation: 'x' } });
  p.byKey('wt|nextStop').focus();
  wtDraw(p, { revision: 2, view: { title: 'A', location: 'a.js:2', stopIndex: 1, stopTotal: 3, explanation: 'y' } });
  assert.ok(p.connected(p.doc.activeElement));
  assert.equal(p.doc.activeElement.dataset.key, 'wt|nextStop');

  // Focused button disappears on last stop -> moves to the button that took its place in that row (Finish).
  wtDraw(p, { revision: 3, view: { title: 'A', location: 'a.js:3', stopIndex: 2, stopTotal: 3, explanation: 'z' } });
  assert.ok(p.connected(p.doc.activeElement));
  assert.equal(p.doc.activeElement.dataset.key, 'wt|finish');

  // Previous stop focused on stop 1 -> disappears on stop 0 -> moves to Next stop in that row.
  wtDraw(p, { revision: 4, view: { title: 'A', location: 'a.js:2', stopIndex: 1, stopTotal: 3, explanation: 'y' } });
  p.byKey('wt|prevStop').focus();
  wtDraw(p, { revision: 5, view: { title: 'A', location: 'a.js:1', stopIndex: 0, stopTotal: 3, explanation: 'x' } });
  assert.ok(p.connected(p.doc.activeElement));
  assert.equal(p.doc.activeElement.dataset.key, 'wt|nextStop');

  // Focused button and its row disappear (Cancel -> Cancelled card) -> moves to the card's main button (Ask again).
  wtDraw(p, { revision: 6, status: 'waiting', view: { title: 'q', question: 'q', explanation: 'Tracing' } });
  p.byKey('wt|cancel').focus();
  wtDraw(p, { revision: 7, status: 'local', view: { title: 'Cancelled', question: 'q', explanation: 'q', canRetry: true } });
  assert.ok(p.connected(p.doc.activeElement));
  assert.equal(p.doc.activeElement.dataset.key, 'wt|retry');
});

test('2.9b: Find symbol with an empty box posts nothing, focuses the input, and shows a hint until typed', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const asks = () => p.sent.filter(m => m.action === 'explore');
  const before = p.sent.length;
  p.clickKey('wt|symbol');
  assert.equal(p.sent.length, before);
  assert.equal(p.doc.activeElement, p.byKey('wt|ask'));
  assert.match(p.root.textContent, /Name a function or class/);
  p.type(p.byKey('wt|ask'), 'retry');
  assert.ok(!p.root.textContent.includes('Name a function or class'));
  p.clickKey('wt|symbol');
  assert.equal(asks().length, 1);
  assert.equal(asks()[0].mode, 'symbol');
  assert.equal(asks()[0].question, 'retry');
});

test('2.9c: a second press of Ask while the first is being sent is ignored until it settles or a different question is asked', () => {
  const p = page(); p.draw(state({ groups: [] })); wtDraw(p);
  const asks = () => p.sent.filter(m => m.action === 'explore');
  p.type(p.byKey('wt|ask'), 'why five?');
  p.clickKey('wt|go');
  p.clickKey('wt|go');
  p.press(p.byKey('wt|ask'), 'Enter');
  assert.equal(asks().length, 1);
  // Still ignored while waiting.
  wtDraw(p, { revision: 2, status: 'waiting', view: { title: 'why five?', explanation: 'Looking for the code' } });
  p.clickKey('wt|go');
  assert.equal(asks().length, 1);
  // A different question is allowed to take over.
  p.type(p.byKey('wt|ask'), 'why six?');
  p.clickKey('wt|go');
  assert.equal(asks().length, 2);
  assert.equal(asks().at(-1).question, 'why six?');
  // Once settled, asking the same question again works.
  wtDraw(p, { revision: 3, status: 'ready', view: { title: 'why six?', explanation: 'Done' } });
  p.clickKey('wt|go');
  assert.equal(asks().length, 3);
});

// ---- The briefing ----
const place = (cid, where, o) => ({ cid, at: 3, where, symbol: 'pay', level: null, seen: false, ...o });
const brief = o => ({
  key: 'k1', told: true, title: 'Refunds over 500 need a `manager`', total: 34, fresh: 0, loading: false, provider: 'Claude Code', read: 20, of: 34, rest: { text: 'import order', count: 1, places: [place('c5', 'z.js:1')] }, unseen: { count: 2, places: [] },
  flows: [{ name: 'Refund', count: 3, steps: [
    { text: 'Customer asks', state: 'same', count: 0, places: [], done: '' }, { text: 'Amount <b>check</b>', state: 'changed', was: 'over 1000', now: 'over 500', count: 2, places: [place('c1', 'pay.js:4'), place('c2', 'pay.js:9')], done: '' },
    { text: 'Manager approves', state: 'new', count: 1, places: [place('c3', 'ok.js:1')], done: '' }] }],
  peek: [place('c3', 'ok.js:1', { say: 'Empty amount skips it', level: 'critical' })], tests: { command: 'npm test', runs: 'node --test', status: '', old: false }, ...o });
const briefed = o => state({ autoExplain: true, brief: brief(o) });

test('a batch opens on its briefing: a step unfolds its changes, a peek opens one, Accept all names the batch', () => {
  const p = page(); p.draw(briefed()); const text = p.root.textContent;
  assert.match(text, /In shortRefunds over 500 need a manager/); assert.match(text, /Amount <b>check<\/b>/); assert.match(text, /Also 1 more change: import order/); assert.match(text, /read 20 of 34 closely/); assert.match(text, /2 changes the AI did not see/);
  assert.equal(p.find('guidedStart').textContent, 'One by one');
  assert.doesNotMatch(text, /pay\.js:9/);
  p.clickKey('local|briefStep|0|1'); assert.equal(p.byKey('local|briefStep|0|1').attrs['aria-expanded'], 'true');
  p.click('openChange', 'c2'); assert.deepEqual(p.sent.at(-1), { type: 'openChange', cid: 'c2', at: 3 });
  p.clickKey('peek|c3'); assert.deepEqual(p.sent.at(-1), { type: 'openChange', cid: 'c3', at: 3 });
  p.click('acceptAll'); assert.equal(p.sent.at(-1).type, 'acceptAll'); assert.equal(p.sent.at(-1).key, 'k1');
  p.draw({ ...briefed(), card: card() }); p.draw({ kind: 'focus', card: card() });
  assert.doesNotMatch(p.root.textContent, /Worth a peek/); p.clickKey('local|toBrief'); assert.match(p.root.textContent, /Worth a peek/);
});
test('the flow plays once, goes on through a redraw and plays again on request', () => {
  const p = page(), balls = () => p.root.all().filter(x => x.className === 'bf-ball'), now = Date.now; let t = 1e6; Date.now = () => t;
  try {
    p.draw(briefed()); assert.equal(balls().length, 2); assert.deepEqual(balls().map(b => b.style.animationDelay), ['0ms', '420ms']);
    t += 300; p.draw(briefed()); assert.deepEqual(balls().map(b => b.style.animationDelay), ['-300ms', '120ms']);
    t += 9000; p.draw(briefed()); assert.equal(balls().length, 0);
    p.clickKey('local|briefPlay|0'); assert.equal(balls().length, 2);
  } finally { Date.now = now; }
});
test('the briefing says what it is waiting for, what is new and how the tests went', () => {
  const p = page(), t = o => ({ ...brief().tests, ...o });
  p.draw(briefed({ told: false, loading: true })); assert.match(p.root.textContent, /Reading the whole batch/); assert.equal(p.byKey('local|briefPlay|0'), undefined);
  p.draw(briefed({ told: false, status: 'error', message: 'Timed out' })); assert.match(p.root.textContent, /Timed out/); assert.equal(p.find('brief').textContent, 'Try again');
  p.draw(briefed({ told: false, status: 'offer', offer: { id: 'claude', label: 'Claude Code' }, available: [] })); assert.match(p.root.textContent, /Let Claude Code review changes automatically/);
  p.draw(briefed({ fresh: 2 })); assert.equal(p.find('brief').textContent, '2 new since · Update');
  p.draw(briefed({ tests: t({ status: 'running' }) })); assert.equal(p.find('runTests').disabled, true);
  p.draw(briefed({ tests: t({ status: 'failed', old: true }) })); assert.match(p.root.textContent, /Tests failed, but the code changed since/); assert.ok(p.find('showTests'));
  p.draw(briefed({ tests: null })); assert.equal(p.find('runTests'), undefined);
});
