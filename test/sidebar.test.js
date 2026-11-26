'use strict';
const test = require('node:test'), assert = require('node:assert');
const { Sidebar, client } = require('../src/sidebar');
// A tiny stand-in for the page, enough to draw and click.
function page() {
  class N { constructor(t) { this.tag = t; this.kids = []; this.dataset = {}; this.style = {}; this.attrs = {}; this.className = ''; this._t = ''; }
    set textContent(v) { this._t = String(v); this.kids = []; } get textContent() { return this._t + this.kids.map(k => typeof k === 'string' ? k : k.textContent).join(''); }
    set innerHTML(v) { throw new Error('innerHTML used'); }
    append(...k) { this.kids.push(...k); } replaceChildren() { this.kids = []; } setAttribute(k, v) { this.attrs[k] = v; } focus() { doc.activeElement = this; }
    all() { return [this, ...this.kids.filter(k => k instanceof N).flatMap(k => k.all())]; } }
  const root = new N('main'), sent = []; let handler;
  const doc = { activeElement: null, getElementById: () => root, createElement: t => new N(t), querySelector: () => root.all().find(n => n.className === 'name'), querySelectorAll: q => root.all().filter(n => q === 'button' ? n.tag === 'button' : n.tag === 'details' && n.open) };
  new Function('document', 'window', 'acquireVsCodeApi', `(${client})()`)(doc, { addEventListener: (k, f) => { handler = f; } }, () => ({ postMessage: m => sent.push(m) }));
  return { root, sent, doc, draw: data => handler({ data }), click: (type, id) => root.all().find(n => n.dataset.key === `${type}|${id || ''}`).onclick() };
}
const file = o => ({ id: 'r\0a.py', name: '<img src=x onerror=1>.py', dir: 'src', where: '', kind: 'modified', added: 2, removed: 1, changes: 2, flags: ['token'], active: false, ...o });
const state = o => ({ decided: 4, total: 9, tracking: true, notices: [], ignored: [], canUndo: true, groups: [{ time: 1, files: [file()] }], ...o });
test('draws progress, file names as text, and flags', () => {
  const p = page(); p.draw(state()); const t = p.root.textContent;
  assert.match(t, /4 of 9 decided/); assert.ok(t.includes('<img src=x onerror=1>.py')); assert.match(t, /check/); assert.match(t, /\+2 −1 · 2 changes · src/);
});
test('buttons send only the action and the file id', () => {
  const p = page(); p.draw(state({ ignored: [{ id: 'r\0l', name: 'l' }] })); for (const a of ['accept', 'reject', 'ignore', 'open']) p.click(a, 'r\0a.py'); p.click('undo'); p.click('acceptAll'); p.click('unignore', 'r\0l');
  assert.deepEqual(p.sent.map(m => m.type), ['ready', 'accept', 'reject', 'ignore', 'open', 'undo', 'acceptAll', 'unignore']);
});
test('empty state, notices, and focus stays put on redraw', () => {
  const p = page(); p.draw(state({ groups: [], canUndo: false, notices: ['x: over 1 MB'] })); assert.match(p.root.textContent, /No agent changes/); assert.match(p.root.textContent, /over 1 MB/);
  p.draw(state()); const b = p.root.all().find(n => n.dataset.key === 'accept|r\0a.py'); p.doc.activeElement = b; p.draw(state()); assert.equal(p.doc.activeElement.dataset.key, 'accept|r\0a.py'); assert.notEqual(p.doc.activeElement, b);
});
test('each hunk has a Why button that sends its index, explained hunks are marked, and w is a shortcut', () => {
  const p = page();
  const hunk = { index: 0, symbol: 'add', lineStart: 1, lineEnd: 1, added: 1, removed: 1, preview: 'return a + b', risks: [], explained: true };
  p.draw(state({ groups: [{ time: 1, files: [file({ hunks: [hunk, { ...hunk, index: 1, lineStart: 5, lineEnd: 5, explained: false }] })] }] }));
  p.click('expand', 'r\0a.py');
  const why = p.root.all().filter(n => n.dataset.key === 'explainHunk|r\0a.py');
  assert.equal(why.length, 2); assert.equal(why[0].textContent, 'Why');
  why[1].onclick();
  assert.deepEqual(p.sent.at(-1), { type: 'explainHunk', id: 'r\0a.py', index: 1 });
  assert.equal(p.root.textContent.split('✦').length - 1, 1);
  assert.match(String(client), /case 'w': if \(cur\) api\.postMessage\(\{ type: 'explainHunk', id: cur\.id, index: 0 \}\)/);
});
test('the page is locked down', () => {
  const v = { webview: { onDidReceiveMessage() {} }, onDidDispose() {}, onDidChangeVisibility() {} }; new Sidebar({ summary: [] }).resolveWebviewView(v);
  assert.match(v.webview.html, /default-src 'none'; style-src 'nonce-[0-9a-f]{32}'; script-src 'nonce-[0-9a-f]{32}'"/); assert.deepEqual(v.webview.options.localResourceRoots, []); assert.ok(!/https?:/.test(v.webview.html));
});
