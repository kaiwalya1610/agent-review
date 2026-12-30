'use strict';
// A story: how replies are read, what is made ahead of the reader, what never reaches a provider, and the lock on the tab.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { LIMITS, SPLIT, readScript, readFirstPage, readScriptOrRequest, readPage, readAside, artist, aside } = require('../src/story/prompts');
const { createStory, PAGES_AHEAD } = require('../src/story/session');
const data = require('../src/story/data');
const { readResults, profileFor } = data;
const { pageHtml, openPanel } = require('../src/story/panel');

const beats = (...says) => says.map(say => ({ say }));
const page = (n, over = {}) => ({ title: `Page ${n}`, beats: beats(`p${n} first`, `p${n} second`), draw: `drawing ${n}`, uses: [], ...over });
const raw = (over = {}) => ({ title: 'The till', look: 'ink', opening: ['open one', 'open two'], pages: [1, 2, 3, 4, 5, 6].map(n => page(n)), ideas: ['Why?'], ...over });
const script = over => readScript(JSON.stringify(raw(over))).payload;

// ---- Reading replies ----

test('a script is read from a fenced or prefixed reply, and an em dash in what is said becomes a comma', () => {
  const json = JSON.stringify(raw({ pages: [page(1, { beats: beats('one \u2014 two') }), page(2, { beats: [] })] }));
  for (const reply of [`\`\`\`json\n${json}\n\`\`\``, `Here is the story: ${json}`]) {
    const s = readScript(reply);
    assert.equal(s.ok, true);
    assert.equal(s.payload.pages[0].beats[0].say, 'one, two');
    assert.deepEqual(s.payload.pages.map(p => p.id), ['p1']); // the page without beats is dropped
  }
});

test('a script without a title or pages is refused, and pages and beats are capped', () => {
  assert.equal(readScript(JSON.stringify(raw({ title: '' }))).ok, false);
  assert.equal(readScript(JSON.stringify(raw({ pages: [] }))).ok, false);
  assert.equal(readScript('no json').ok, false);
  const many = Array.from({ length: LIMITS.pages + 3 }, (_, i) => page(i + 1, { beats: beats(...Array(LIMITS.beats + 3).fill('x')) }));
  const s = readScript(JSON.stringify(raw({ pages: many }))).payload;
  assert.equal(s.pages.length, LIMITS.pages);
  assert.equal(s.pages[0].beats.length, LIMITS.beats);
});

test('the first page is read as soon as it closes, and braces or quotes inside strings do not fool it', () => {
  const first = page(1, { draw: 'a } brace, a { brace and "quoted }" words \\ here' });
  const json = JSON.stringify(raw({ pages: [first, page(2)] }));
  const end = json.indexOf(JSON.stringify(first)) + JSON.stringify(first).length;
  for (let n = 0; n < end; n++) assert.equal(readFirstPage(json.slice(0, n)), null, `after ${n} characters`);
  const got = readFirstPage(json.slice(0, end));
  assert.equal(got.pages.length, 1);
  assert.equal(got.pages[0].draw, first.draw);
  assert.equal(readFirstPage('{"read":[{"file":"a.js"}]}'), null);
});

test('a reply that may ask for files is either the request or the script', () => {
  const asked = readScriptOrRequest('{"read":[{"file":"a.js","lines":[1,2]}]}');
  assert.equal(asked.ok, true);
  assert.equal(asked.read[0].file, 'a.js');
  assert.equal(asked.payload, undefined);
  const s = readScriptOrRequest(JSON.stringify(raw()));
  assert.equal(s.payload.title, 'The till');
  assert.equal(s.read, undefined);
});

test('a page loses its fence and leading sentence, and is refused without a tag or when too large', () => {
  assert.deepEqual(readPage('Here you go:\n```html\n<p>hi</p>\n```\nDone.'), { ok: true, payload: '<p>hi</p>' });
  assert.deepEqual(readPage('Sure. <p>hi</p>'), { ok: true, payload: '<p>hi</p>' });
  assert.equal(readPage('I cannot draw that.').ok, false);
  assert.equal(readPage(`<p>${'x'.repeat(LIMITS.html)}</p>`).ok, false);
});

test('an answer is its words, the split line and its page', () => {
  const head = JSON.stringify({ title: 'Because', beats: beats('yes'), uses: ['e1'] });
  assert.deepEqual(readAside(`${head}\n${SPLIT}\n<p>drawn</p>`).payload, { title: 'Because', beats: beats('yes'), uses: ['e1'], html: '<p>drawn</p>' });
  assert.equal(readAside(head).payload.html, null);
  assert.equal(readAside(`{"title":"x","beats":[]}\n${SPLIT}\n<p>a</p>`).ok, false);
});

// ---- Telling ----

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
const ready = payload => ({ status: 'ready', payload });
const failed = { status: 'error', message: 'model is down' };
// Every AI call and every clip waits until the test answers it.
function teller({ material = { evidence: [], results: null } } = {}) {
  const calls = [], sent = [];
  const story = createStory({
    question: 'why?', log: () => {}, send: m => sent.push(m),
    ask: req => new Promise(resolve => calls.push({ ...req, answer: resolve, page: req.data.script && req.data.page })),
  });
  const of = type => sent.filter(m => m.type === type);
  const pages = () => calls.filter(c => c.instructions === artist);
  // Answers the page calls made so far that have no answer yet.
  const drawAll = async () => { for (const c of pages()) if (!c.done) { c.done = true; c.answer(ready(`<p>drawn ${c.page}</p>`)); } await flush(); };
  const begin = over => story.begin({ write: async () => ready(script(over)), material: () => material });
  return { story, calls, sent, of, pages, drawAll, begin };
}
function voice() {
  const clips = [], v = { clips, disposed: false, running: 0, most: 0 };
  v.clip = text => new Promise((resolve, reject) => {
    v.most = Math.max(v.most, ++v.running);
    clips.push({ text, ok: () => { v.running--; resolve(Buffer.from(text)); }, fail: () => { v.running--; reject(new Error('no voice')); } });
  });
  v.dispose = () => { v.disposed = true; };
  return v;
}
const clipKeys = t => t.of('clip').map(m => m.key);

test('page 1 is drawn while the script is still being written, once when the page stays the same', async () => {
  const t = teller(), json = JSON.stringify(raw());
  let hear, finish;
  const begun = t.story.begin({ write: (signal, onText) => { hear = onText; return new Promise(r => { finish = r; }); }, material: () => ({ evidence: [], results: null }) });
  hear(json.slice(0, 40));
  assert.equal(t.calls.length, 0);
  hear(json.slice(0, json.indexOf('"Page 2"')));
  hear(json.slice(0, json.indexOf('"Page 3"')));
  assert.deepEqual(t.pages().map(c => c.page), [1]);
  finish(ready(script()));
  await begun;
  t.story.show();
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3]);
});

test('when the final first page differs, the early drawing never reaches the page', async () => {
  const t = teller(), json = JSON.stringify(raw());
  let hear, finish;
  const begun = t.story.begin({ write: (signal, onText) => { hear = onText; return new Promise(r => { finish = r; }); }, material: () => ({ evidence: [], results: null }) });
  hear(json.slice(0, json.indexOf('"Page 2"')));
  finish(ready(script({ pages: [page(1, { draw: 'another picture' }), page(2)] })));
  await begun;
  t.story.show();
  const [early, again] = t.pages().filter(c => c.page === 1);
  assert.equal(again.data.script.pages[0].draw, 'another picture');
  early.answer(ready('<p>stale</p>'));
  again.answer(ready('<p>final</p>'));
  await flush();
  assert.deepEqual(t.of('page').map(m => m.html), ['<p>final</p>']);
});

test('no page is sent before show, and pages are asked for only so far ahead of the reader', async () => {
  const t = teller();
  await t.begin();
  t.story.setVoice({ on: false });
  await t.drawAll();
  assert.equal(t.of('page').length, 0);
  assert.equal(t.of('story').length, 0);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3]);
  assert.equal(PAGES_AHEAD, 3);
  t.story.show();
  assert.deepEqual(t.of('page').map(m => m.scene), ['p1', 'p2', 'p3']);
  assert.equal(t.pages().length, 3);
  t.story.at('p1', 0);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4]);
  t.story.at('p3', 1);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4, 5, 6]);
});

test('clips are made nearest first, three at once, only two pages ahead, and a failed one is sent as silence', async () => {
  const t = teller(), v = voice();
  await t.begin();
  t.story.show();
  t.story.setVoice({ on: true }, v);
  assert.deepEqual(v.clips.map(c => c.text), ['open one', 'open two', 'p1 first']);
  v.clips[0].fail();
  await flush();
  assert.deepEqual(t.of('clip').map(m => [m.key, m.audio]), [['cover:0', null]]);
  for (let i = 1; i < v.clips.length; i++) { v.clips[i].ok(); await flush(); }
  assert.deepEqual(v.clips.map(c => c.text), ['open one', 'open two', 'p1 first', 'p1 second', 'p2 first', 'p2 second']);
  assert.equal(v.most, 3);
  assert.equal(Buffer.from(t.of('clip')[1].audio).toString(), 'open two');
});

test('clips start from the place reached', async () => {
  const t = teller(), v = voice();
  await t.begin();
  t.story.at('p2', 1);
  t.story.setVoice({ on: true }, v);
  assert.deepEqual(v.clips.map(c => c.text), ['p2 second', 'p3 first', 'p3 second']);
});

test('a broken page is drawn once more with its error, and a second break gives a plain page with no script', async () => {
  const t = teller();
  await t.begin({ pages: [page(1, { title: 'A <b> & "c"', beats: beats('if a < b & c') })] });
  t.story.show();
  await t.drawAll();
  t.story.broke('p1', 'boom is not defined');
  const again = t.pages().at(-1);
  assert.equal(t.pages().length, 2);
  assert.equal(again.data.broken.error, 'boom is not defined');
  assert.equal(again.data.broken.html, '<p>drawn 1</p>');
  again.answer(ready('<p>mended</p><script>x()</script>'));
  await flush();
  t.story.broke('p1', 'again');
  await flush();
  assert.equal(t.pages().length, 2);
  const plain = t.of('page').at(-1).html;
  assert.doesNotMatch(plain, /<script|<real-code/);
  assert.match(plain, /A &lt;b> &amp; &quot;c&quot;/);
  assert.match(plain, /if a &lt; b &amp; c/);
  t.story.broke('p1', 'once more'); // a plain page has nothing to mend
  assert.equal(t.of('page').length, 3);
});

test('a page call that fails twice gives the plain page, with the real code when the page uses some', async () => {
  const evidence = [{ id: 'e1', rel: 'a.js', startLine: 3, text: 'one\ntwo' }];
  const t = teller({ material: { evidence, results: null } });
  await t.begin({ pages: [page(1, { uses: ['e1'] })] });
  t.story.show();
  t.pages()[0].answer(failed);
  await flush();
  assert.equal(t.pages().length, 2);
  assert.equal(t.of('page').length, 0);
  t.pages()[1].answer(failed);
  await flush();
  assert.equal(t.pages().length, 2);
  const [sent] = t.of('page');
  assert.match(sent.html, /<real-code ref="e1" lines="3-4"/);
  assert.match(sent.html, /p1 first/);
  assert.equal(sent.code.e1.text, 'one\ntwo');
});

test('an answer becomes a page right after the one asked on; a new question drops the one before', async () => {
  const t = teller();
  await t.begin();
  t.story.show();
  await t.drawAll();
  t.story.ask({ question: 'first?', scene: 'p1', beat: 1 });
  t.story.ask({ question: 'second?', circled: 'that', scene: 'p1', beat: 1 });
  const [one, two] = t.calls.filter(c => c.instructions === aside);
  assert.equal(one.signal.aborted, true);
  assert.equal(two.signal.aborted, false);
  assert.deepEqual(two.data.here, { page: 1, title: 'Page 1', beat: 1, saying: 'p1 second', html: '<p>drawn 1</p>' });
  one.answer(ready({ title: 'old', beats: beats('old'), uses: [], html: '<p>old</p>' }));
  await flush();
  assert.equal(t.of('aside').length, 0);
  const from = t.sent.length;
  two.answer(ready({ title: 'new', beats: beats('new'), uses: [], html: '<p>new</p>' }));
  await flush();
  assert.deepEqual(t.sent.slice(from).map(m => m.type), ['aside', 'page']);
  const extra = t.of('aside')[0].scene;
  assert.deepEqual(extra.back, { scene: 'p1', beat: 1 });
  assert.equal(t.sent.at(-1).scene, extra.id);
  t.story.show();
  assert.deepEqual(t.of('story').at(-1).story.scenes.slice(0, 4).map(s => s.id), ['cover', 'p1', extra.id, 'p2']);
});

test('a failed answer says why', async () => {
  const t = teller();
  await t.begin();
  t.story.show();
  t.story.ask({ question: 'q?', scene: 'p1', beat: 0 });
  t.calls.at(-1).answer(failed);
  await flush();
  assert.deepEqual(t.of('noAside'), [{ type: 'noAside', text: 'model is down' }]);
});

test('showing again resends the pages and clips made so far and the place reached', async () => {
  const t = teller(), v = voice();
  await t.begin();
  t.story.show();
  t.story.setVoice({ on: true }, v);
  await t.drawAll();
  v.clips[0].ok();
  await flush();
  t.story.at('p1', 1);
  t.sent.length = 0;
  t.story.show();
  assert.deepEqual(t.sent[0].at, { scene: 'p1', beat: 1 });
  assert.deepEqual(t.of('page').map(m => m.scene), ['p1', 'p2', 'p3']);
  assert.deepEqual(clipKeys(t), ['cover:0']);
});

test('a new voice drops the old clips, new settings alone keep them', async () => {
  const t = teller(), old = voice(), next = voice();
  await t.begin();
  t.story.show();
  t.story.setVoice({ rate: 1 }, old);
  old.clips[0].ok();
  await flush();
  t.story.setVoice({ rate: 2 });
  assert.equal(old.disposed, false);
  assert.deepEqual(t.of('voice').at(-1), { type: 'voice', voice: { rate: 2 }, fresh: false });
  t.sent.length = 0;
  t.story.show();
  assert.deepEqual(clipKeys(t), ['cover:0']);
  t.story.setVoice({ rate: 2 }, next);
  assert.equal(old.disposed, true);
  t.sent.length = 0;
  old.clips[1].ok(); // made by the voice that was dropped
  await flush();
  t.story.show();
  assert.deepEqual(clipKeys(t), []);
  next.clips[0].ok();
  await flush();
  assert.equal(Buffer.from(t.of('clip')[0].audio).toString(), 'open one'); // made again, not remembered
});

test('ending a story silences the voice and everything still on its way', async () => {
  const t = teller(), v = voice();
  await t.begin();
  t.story.show();
  t.story.setVoice({ on: true }, v);
  t.story.ask({ question: 'q?', scene: 'p1', beat: 0 });
  t.sent.length = 0;
  t.story.end();
  assert.equal(v.disposed, true);
  assert.equal(t.story.signal.aborted, true);
  const made = t.calls.length;
  for (const c of t.calls) c.answer(ready(c.instructions === aside ? { title: 'a', beats: beats('a'), uses: [], html: '<p>a</p>' } : '<p>late</p>'));
  for (const c of v.clips) c.ok();
  await flush();
  assert.deepEqual(t.sent, []);
  assert.equal(t.calls.length, made);
});

test('a secret in the evidence code reaches neither the page nor a provider', async () => {
  const SECRET = 'hunter2hunter2xyz';
  const evidence = [{ id: 'e1', rel: 'a.js', startLine: 1, text: `const password = "${SECRET}";` }];
  const t = teller({ material: { evidence, results: null } });
  await t.begin({ pages: [page(1, { uses: ['e1'] })] });
  t.story.show();
  t.story.ask({ question: 'what is it?', scene: 'p1', beat: 0 });
  assert.equal(t.calls.length, 2);
  for (const c of t.calls) {
    assert.match(c.data.code[0].code, /^1\| const password = "\[REDACTED\]";$/);
    assert.ok(!JSON.stringify([c.data, c.question]).includes(SECRET));
  }
  await t.drawAll();
  assert.equal(t.of('page')[0].code.e1.text, 'const password = "[REDACTED]";');
});

test('a provider gets the profile of the results, the page gets the rows', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'art-story-')), 'run.csv');
  fs.writeFileSync(file, `step,equity\n${Array.from({ length: 400 }, (_, i) => `${i},${(i * 7919) % 100003}`).join('\n')}\n`);
  const results = await readResults([file]), id = results.datasets[0].id;
  const t = teller({ material: { evidence: [], results } });
  await t.begin({ pages: [page(1, { uses: [id] })] });
  t.story.show();
  t.story.ask({ question: 'q?', scene: 'p1', beat: 0 });
  const profile = profileFor(results, 14_000);
  for (const c of t.calls) assert.deepEqual(c.data.results, profile);
  const unsent = results.datasets[0].rows.map(r => r[1]).find(x => x > 1000 && !JSON.stringify(profile).includes(String(x)));
  assert.ok(unsent, 'some row is in no profile');
  for (const c of t.calls) assert.ok(!JSON.stringify(c.data).includes(String(unsent)));
  await t.drawAll();
  assert.ok(t.of('page')[0].data[id].rows.some(r => r[1] === unsent));
});

// ---- The tab and its lock ----

test('the tab allows no network, no frames and no eval', () => {
  const html = pageHtml({ nonce: 'N0NCE', source: 'https://cdn.test', asset: name => `https://cdn.test/${name}` });
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  const rules = Object.fromEntries(csp.split(';').map(r => r.trim().split(' ')).map(([name, ...values]) => [name, values]));
  for (const name of ['default-src', 'connect-src', 'frame-src', 'form-action', 'base-uri']) assert.deepEqual(rules[name], ["'none'"], name);
  assert.deepEqual(rules['script-src'], ["'nonce-N0NCE'"]);
  assert.doesNotMatch(csp, /unsafe-eval|\*/);
  assert.deepEqual([...new Set(csp.match(/https?:[^\s;]*/g))], ['https://cdn.test']);
});

test('messages wait for the page, the kit goes first, and a fresh page holds them again', () => {
  const posted = [], got = [];
  let receive, closed = 0;
  const web = { cspSource: 'x:', asWebviewUri: u => u.p, postMessage: m => posted.push(m.host), onDidReceiveMessage: f => { receive = f; } };
  const vscode = {
    ViewColumn: { Active: -1 }, Uri: { file: p => ({ p }) },
    window: { createWebviewPanel: () => ({ webview: web, onDidDispose: f => { closed = f; }, reveal() {}, dispose() {} }) },
  };
  const onClosed = () => {};
  const tab = openPanel(vscode, { on: m => got.push(m), closed: onClosed });
  assert.equal(closed, onClosed);
  const first = web.html;
  tab.send({ type: 'status' });
  assert.deepEqual(posted, []);
  receive({ type: 'ready' });
  assert.deepEqual(posted.map(m => m.type), ['kit', 'status']);
  tab.send({ type: 'story' });
  assert.equal(posted.at(-1).type, 'story');
  tab.fresh();
  assert.notEqual(web.html, first);
  posted.length = 0;
  tab.send({ type: 'status' });
  assert.deepEqual(posted, []);
  receive({ type: 'ready' });
  assert.deepEqual(posted.map(m => m.type), ['kit', 'status']);
  receive({ type: 'at' });
  assert.deepEqual(got, [{ type: 'at' }]);
});

test('the drawn page is locked the same way inside and outside', () => {
  const media = name => fs.readFileSync(path.join(__dirname, '../media/story', name), 'utf8');
  const kit = media('kit.js'), notebook = media('notebook.js');
  const banned = /const NOT_HERE = \[([^\]]*)\]/.exec(kit)[1].match(/[a-z]+/g);
  const inert = /const inert = [^\n]*?\(\?:iframe\|([a-z|]*)\)/.exec(notebook)[1].split('|');
  assert.deepEqual(['iframe', ...inert].sort(), [...banned].sort());
  assert.ok(banned.length >= 10);

  const lock = /const LOCK = "([^"]*)"/.exec(notebook)[1];
  assert.match(lock, /^default-src 'none';/);
  assert.match(lock, /require-trusted-types-for 'script'/);
  assert.match(lock, /script-src 'unsafe-inline';/);
  assert.doesNotMatch(lock, /https?:|nonce|\*|unsafe-eval|'self'/);

  // Host messages: only from outside this window's frames. isInside is run as written, on stand-in windows.
  assert.equal(notebook.match(/fromHost\[e\.data\.host\.type\]\(/g).length, 1);
  assert.match(notebook, /if \(!isInside\(e\.source\) && e\.data\?\.host && [^\n]*fromHost\[e\.data\.host\.type\]\(/);
  const top = {}; top.parent = top;
  const window = { parent: { parent: top } }, child = { parent: window };
  const isInside = new Function('window', `${/const isInside = [^\n]*/.exec(notebook)[0]}\nreturn isInside;`)(window);
  assert.equal(isInside(child), true);
  assert.equal(isInside({ parent: child }), true);
  assert.equal(isInside(null), true);
  assert.equal(isInside(window), false);
  assert.equal(isInside(window.parent), false);
  assert.equal(isInside({ parent: top }), false);

  assert.deepEqual(notebook.match(/setAttribute\('sandbox',[^)]*\)/g), ["setAttribute('sandbox', 'allow-scripts')"]);
  assert.doesNotMatch(notebook, /\.sandbox\b|allow-same-origin/);
});

// ---- Pins and saved stories ----
const { locate } = require('../src/story/pins');
const { createShelf } = require('../src/story/saved');
const textDoc = text => { const lines = text.split('\n'); return { lineCount: lines.length, lineAt: i => ({ text: lines[i] }) }; };

test('pinned lines are found where they were or where they moved to, and never guessed', () => {
  const lines = ['  return n * 2;', '}'];
  assert.equal(locate(textDoc('f() {\n  return n * 2;\n}'), lines, 2), 2);
  assert.equal(locate(textDoc('a\nb\nc\nf() {\n  return n * 2;\n}'), lines, 2), 5);
  assert.equal(locate(textDoc('f() {\n  return n * 3;\n}'), lines, 2), null);
  assert.equal(locate(textDoc('x\ny\nz\n  return n * 2;\n}\n  return n * 2;\n}'), lines, 2), null);
  assert.equal(locate(textDoc('f() {\n  return n * 2;\n}'), ['}'], 1), null); // one brace could be any brace
  assert.equal(locate(textDoc('const key = "abc";'), ['const key = "[REDACTED]";'], 1), 1);
  assert.equal(locate(textDoc('x'), lines, 5), null);
  // Part of a line counts only for a selection, and only at its two ends.
  assert.equal(locate(textDoc('const limit = 1000;'), ['const limit = 1'], 1), null);
  assert.equal(locate(textDoc('const limit = 1;'), ['limit = 1'], 1, true), 1);
  assert.equal(locate(textDoc('  go(a,\n    b + 1,\n  c);'), ['go(a,', '    b', '  c)'], 1, true), null);
  assert.equal(locate(textDoc('  go(a,\n    b,\n  c);'), ['go(a,', '    b,', '  c)'], 1, true), 1);
  assert.equal(locate(textDoc('if (!ok) return null; // new\nx\nif (!ok) return null;'), ['if (!ok) return null;'], 1, true), 3); // it moved
});

test('a page cannot make pins without end', async () => {
  const t = teller({ material: { evidence: [{ id: 'e1', rel: 'a.js', startLine: 1, text: 'x\n'.repeat(400) }], results: null } });
  await t.begin({ pages: [page(1, { uses: ['e1'] })] });
  for (let i = 1; i <= 300; i++) t.story.pin('p1', 0, [{ ref: 'e1', startLine: i, endLine: i }]);
  assert.equal(t.story.pins.length, 200);
  assert.equal(t.story.pin('p1', 1, [{ ref: 'e1', startLine: 5, endLine: 5 }]).length, 1); // the ones there still answer
});

test('results are kept without secrets or folders, and say the same after a round trip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-kept-')), key = 'sk-ant-' + 'a1B2'.repeat(10);
  for (const [run, pnl] of [['before', 5], ['after', 9]]) {
    fs.mkdirSync(path.join(dir, run));
    fs.writeFileSync(path.join(dir, run, 'out.log'), `start ${path.join(dir, run)}/\napi_key=${key}\npnl: ${pnl}\n`);
    fs.writeFileSync(path.join(dir, run, 't.csv'), `id,api_key,pnl\n1,${key},${pnl}\n2,${key},3\n`);
    fs.writeFileSync(path.join(dir, run, 'm.json'), JSON.stringify({ api_key: key, pnl }));
  }
  const raw = await data.readResults([path.join(dir, 'before'), path.join(dir, 'after')]), kept = data.cleanResults(raw), disk = JSON.stringify(kept);
  assert.ok(JSON.stringify(raw).includes(key));
  assert.equal(disk.includes(key) || disk.includes(dir), false);
  assert.deepEqual(data.profileFor(JSON.parse(disk)), JSON.parse(JSON.stringify(data.profileFor(raw))));
  for (const [i, d] of raw.datasets.entries()) assert.deepEqual(data.pageData(JSON.parse(disk).datasets[i]), JSON.parse(JSON.stringify(data.pageData(d))));
});

test('lines shown on a page become one pin each, with everything said over them', async () => {
  const t = teller({ material: { evidence: [{ id: 'e1', rel: 'a.js', startLine: 10, text: 'a\nb\nc' }], results: null } });
  await t.begin({ pages: [page(1, { uses: ['e1'] })] });
  const card = (startLine, endLine, ref = 'e1') => [{ ref, startLine, endLine }];
  assert.deepEqual(t.story.pin('p1', 0, card(1, 99)).map(p => [p.start, p.end]), [[10, 12]]); // kept inside what was sent
  t.story.pin('p1', 1, card(10, 12)); t.story.pin('p1', 1, card(10, 12));
  assert.deepEqual(t.story.pins.map(p => p.says.map(s => s.say)), [['p1 first', 'p1 second']]);
  for (const bad of [card(1, 2, 'nope'), card(NaN, NaN), card(12, 11), card(40, 50)]) assert.deepEqual(t.story.pin('p1', 0, bad), []);
  assert.deepEqual(t.story.pin('p9', 0, card(10, 10)), []);
});

test('a saved story is told again with its pages, place and pins, and no call to an AI', async () => {
  const t = teller({ material: { evidence: [{ id: 'e1', rel: 'a.js', startLine: 1, text: 'x' }], results: null } });
  await t.begin({ pages: [page(1), page(2)] });
  t.story.show();
  await t.drawAll();
  t.story.pin('p1', 0, [{ ref: 'e1', startLine: 1, endLine: 1 }]);
  t.story.at('p2', 0);
  const again = teller(), kept = JSON.stringify(t.story.snapshot());
  again.story.restore(JSON.parse(kept));
  again.story.show();
  assert.deepEqual(again.of('page').map(m => m.html), ['<p>drawn 1</p>', '<p>drawn 2</p>']);
  assert.deepEqual([again.of('story')[0].at, again.calls.length, again.story.pins.length], [{ scene: 'p2', beat: 0 }, 0, 1]);
  t.story.at('p2', 1);
  const over = teller();
  over.story.restore(JSON.parse(JSON.stringify(t.story.snapshot())));
  over.story.show();
  assert.equal(over.of('story')[0].at.scene, 'cover'); // heard to the end, so it starts from the title page
});

test('the shelf lists the newest first, skips what it cannot read, and buys no clip twice', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-shelf-')), shelf = createShelf(dir), id = n => `00000000-0000-4000-8000-00000000000${n}`;
  assert.deepEqual(await createShelf(path.join(dir, 'none')).list(), []);
  await shelf.save(id(1), { title: 'one', made: 1 }, { a: 1 });
  await shelf.save(id(2), { title: 'two', made: 2 }, { a: 2 });
  fs.mkdirSync(path.join(dir, id(3)));
  assert.deepEqual((await shelf.list()).map(s => [s.id, s.title]), [[id(2), 'two'], [id(1), 'one']]);
  assert.deepEqual((await shelf.load(id(1))).story, { a: 1 });
  let made = 0;
  const speech = { clip: async () => { made++; return Object.assign(Buffer.from('wav'), { paid: true }); }, dispose() {} };
  for (let i = 0; i < 2; i++) assert.equal(String(await shelf.voice(id(1), speech, ['m', 'v']).clip('hello')), 'wav');
  assert.equal(made, 1);
  await shelf.voice(id(1), speech, ['m', 'other']).clip('hello');
  assert.equal(made, 2);
  await shelf.remove(id(1));
  assert.deepEqual((await shelf.list()).map(s => s.title), ['two']);
  await shelf.voice(id(1), speech, ['m', 'v'], () => false).clip('hello'); // deleted while it is still being heard
  assert.equal(fs.existsSync(path.join(dir, id(1))), false);
  const voice = shelf.voice(id(2), speech, ['m', 'v']);
  await voice.clip('cut off');
  const wav = fs.readdirSync(path.join(dir, id(2))).find(f => f.endsWith('.wav'));
  fs.writeFileSync(path.join(dir, id(2), wav), '');
  assert.equal(String(await voice.clip('cut off')), 'wav');
});
