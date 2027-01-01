'use strict';
// A story: how replies are read, what is made ahead of the reader, what never reaches a provider, and the lock on the tab.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm');
const { LIMITS, SPLIT, readScript, readFirstPage, readScriptOrRequest, readPage, readAside, artist, aside } = require('../src/story/prompts');
const { createStory, PAGES_AHEAD } = require('../src/story/session');
const { MAX_ARG_PROMPT_BYTES } = require('../src/explain/cli');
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
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4, 5]);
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
  await t.begin({ pages: [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => page(n)) });
  t.story.setVoice({ on: false });
  await t.drawAll();
  assert.equal(t.of('page').length, 0);
  assert.equal(t.of('story').length, 0);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4, 5]);
  assert.equal(PAGES_AHEAD, 5);
  t.story.show();
  assert.deepEqual(t.of('page').map(m => m.scene), ['p1', 'p2', 'p3', 'p4', 'p5']);
  assert.equal(t.pages().length, 5);
  t.story.at('p1', 0);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4, 5, 6]);
  t.story.at('p3', 1);
  assert.deepEqual(t.pages().map(c => c.page), [1, 2, 3, 4, 5, 6, 7, 8]);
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
  assert.deepEqual(t.of('noAside'), [{ type: 'noAside', text: 'model is down', question: 'q?' }]);
});

test('a question about a big story still fits what every provider takes: this page\'s code first, and what is left out is named', async () => {
  const big = (id, n) => ({ id, rel: `${id}.py`, startLine: 11, text: Array(n).fill('x = "é" + y  # a line of code').join('\n') });
  const t = teller({ material: { evidence: [big('e1', 900), big('e2', 900), big('e3', 900), big('e4', 20)], results: null } });
  await t.begin({ pages: [page(1, { uses: ['e3'] }), page(2)] });
  t.story.show();
  t.pages()[0].answer(ready(`<p>${'"drawn"'.repeat(5000)}</p>`));
  await flush();
  const size = c => Buffer.byteLength(`${c.instructions}\n\nINPUT_JSON:\n${JSON.stringify({ question: c.question, ...c.data, evidence: [] })}`);
  t.story.ask({ question: 'é'.repeat(600), circled: { words: 'é'.repeat(600), place: [1, 2, 3, 4] }, scene: 'p1', beat: 0 });
  const asked = t.calls.at(-1);
  assert.ok(size(asked) <= MAX_ARG_PROMPT_BYTES, `${size(asked)} bytes`);
  assert.deepEqual(asked.data.code.map(c => c.id), ['e3', 'e4']);
  assert.deepEqual(asked.data.leftOut, ['e1.py, lines 11-910', 'e2.py, lines 11-910']);
  t.story.ask({ question: 'on the cover?', scene: 'cover', beat: 0 }); // it has no code and no drawing of its own
  assert.ok(size(t.calls.at(-1)) <= MAX_ARG_PROMPT_BYTES);
  assert.equal(t.calls.at(-1).data.code.length, 4); // without a drawing there is room for all of it
  assert.equal('leftOut' in t.calls.at(-1).data, false);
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
  assert.deepEqual(t.of('page').map(m => m.scene), ['p1', 'p2', 'p3', 'p4', 'p5']);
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

// ---- The drawing kit (media/story/kit.js) ----

const KIT_SRC = fs.readFileSync(path.join(__dirname, '../media/story/kit.js'), 'utf8');

// Runs the real kit.js inside an isolated vm context so its prototype freezes never touch the test runner.
async function runKit({ boot = {}, drawing = [], beforeRun = () => {} } = {}) {
  const posted = [], listeners = {}, policies = {}, defined = {};
  let winName = '', doc = null, ctx = null;

  class ClassList {
    constructor() { this.set = new Set(); }
    add(...c) { for (const x of c) this.set.add(x); }
    remove(...c) { for (const x of c) this.set.delete(x); }
    toggle(c, on) { const next = on === undefined ? !this.set.has(c) : !!on; if (next) this.set.add(c); else this.set.delete(c); return next; }
    contains(c) { return this.set.has(c); }
  }
  class TextNode {
    constructor(data) { this.nodeType = 3; this.data = String(data); }
    get textContent() { return this.data; }
  }
  class Element {
    constructor(tag) {
      this._tag = String(tag).toLowerCase();
      this.nodeType = 1;
      this.childNodes = [];
      this.attrs = {};
      this.dataset = {};
      this.style = {};
      this.classList = new ClassList();
      this.parentElement = null;
      this.isConnected = true;
      this.offsetWidth = 1280;
      this.offsetHeight = 24;
      this.clientWidth = 1280;
      this.clientHeight = 720;
      this.scrollWidth = 0;
      this.offsetTop = 0;
    }
    get localName() { return this._tag; }
    get tagName() { return this._tag.toUpperCase(); }
    get children() { return this.childNodes.filter(c => c.nodeType === 1); }
    get className() { return [...this.classList.set].join(' '); }
    set className(v) { this.classList = new ClassList(); for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c); }
    get textContent() { return this._text ?? this.childNodes.map(c => c.textContent).join(''); }
    set textContent(v) {
      if (this._tag === 'script' && policies.default) {
        const checked = policies.default.createScript(v);
        if (checked === null) throw new TypeError('Trusted Types refused script');
        v = checked;
      }
      this._text = String(v);
      this.childNodes = v ? [new TextNode(v)] : [];
    }
    get innerText() { return this.textContent; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    append(...nodes) {
      for (const n of nodes) {
        if (n == null) continue;
        const child = typeof n === 'string' || typeof n === 'number' ? new TextNode(n) : n;
        child.parentElement = this;
        this.childNodes.push(child);
        if (doc && ctx && this === doc.body && child._tag === 'script') {
          try { vm.runInContext(child.textContent, ctx); } catch (e) { emit('error', { message: e.message, lineno: 1 }); }
        }
      }
    }
    replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
    insertBefore(n, ref) {
      n.parentElement = this;
      const i = this.childNodes.indexOf(ref);
      if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n);
    }
    remove() {
      if (!this.parentElement) return;
      const i = this.parentElement.childNodes.indexOf(this);
      if (i >= 0) this.parentElement.childNodes.splice(i, 1);
      this.parentElement = null;
    }
    closest(sel) {
      const parts = sel.split(',').map(s => s.trim());
      for (let cur = this; cur; cur = cur.parentElement) {
        if (parts.some(p => (p.startsWith('.') ? cur.classList.contains(p.slice(1)) : p.includes(' ') ? false : cur._tag === p.toLowerCase()))) return cur;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const match = n => sel.split(',').map(s => s.trim()).some(s => {
        if (s === '*') return true;
        if (s === '[data-beat]') return n.dataset.beat !== undefined;
        if (s === '.look') return n.classList.contains('look');
        if (s.startsWith('.')) return n.classList.contains(s.slice(1));
        if (s.startsWith('#')) return n.id === s.slice(1);
        return n._tag === s.toLowerCase();
      });
      const walk = n => { for (const c of n.children) { if (match(c)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    checkVisibility() { return !this.closest('.off'); }
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: this.offsetWidth, bottom: this.offsetHeight, width: this.offsetWidth, height: this.offsetHeight }; }
    scrollTo() {}
    animate() {}
    addEventListener() {}
  }
  class HTMLElement extends Element {
    get nonce() { return this._nonce || ''; }
    set nonce(v) { this._nonce = String(v); }
  }
  class SVGElement extends Element { get nonce() { return ''; } set nonce(_) {} }
  class MathMLElement extends Element { get nonce() { return ''; } set nonce(_) {} }
  class SecurityPolicyViolationEvent { get originalPolicy() { return ''; } }
  class DOMImplementation { createDocument() {} }
  class CustomElementRegistry {
    define(name, Cls) { defined[name] = Cls; }
  }
  class Document {
    createElement(tag) { return new HTMLElement(tag); }
    createElementNS(ns, tag) { return new SVGElement(tag); }
  }

  const pageEl = new HTMLElement('div'); pageEl.id = 'page';
  const bootEl = new HTMLElement('script'); bootEl.id = 'boot'; bootEl.textContent = JSON.stringify({ beat: 0, beats: 2, code: {}, data: {}, reduced: true, ...boot });
  const drawEl = new HTMLElement('script'); drawEl.id = 'drawing'; drawEl.textContent = JSON.stringify(drawing);
  const bodyEl = new HTMLElement('body'); bodyEl.append(pageEl, bootEl, drawEl);
  const rootEl = new HTMLElement('html');
  const ids = { page: pageEl, boot: bootEl, drawing: drawEl };

  doc = Object.assign(new Document(), {
    documentElement: rootEl,
    body: bodyEl,
    currentScript: { nonce: 'TEST_NONCE' },
    fonts: [{ load: () => Promise.resolve() }],
    get scripts() { return bodyEl.children.filter(c => c._tag === 'script'); },
    getElementById: id => ids[id] || null,
    querySelectorAll: sel => pageEl.querySelectorAll(sel),
    querySelector: sel => pageEl.querySelector(sel),
    addEventListener() {},
    createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), getClientRects: () => [] }),
  });
  const emit = (type, ev) => { for (const fn of listeners[type] || []) fn(ev); };

  const roughCalls = [];
  const makeRoughNode = (kind, args) => {
    roughCalls.push({ kind, args });
    const g = new SVGElement('g');
    g.append(new SVGElement('path'));
    return g;
  };
  const ctxObj = {
    document: doc,
    parent: { postMessage: m => posted.push(m.story) },
    Element, HTMLElement, SVGElement, MathMLElement, Document, DOMImplementation, SecurityPolicyViolationEvent,
    customElements: new CustomElementRegistry(),
    CustomElementRegistry,
    trustedTypes: { createPolicy: (name, p) => (policies[name] = p) },
    matchMedia: () => ({ matches: true }),
    getComputedStyle: () => ({ fontSize: '22px' }),
    CSS: { supports: () => true },
    MutationObserver: class { observe() {} },
    Event: class { constructor(t) { this.type = t; } },
    DOMRect: class { constructor(x, y, w, h) { Object.assign(this, { x, y, width: w, height: h, left: x, top: y, right: x + w, bottom: y + h }); } },
    NodeFilter: { SHOW_TEXT: 4 },
    rough: {
      svg: () => ({
        line: (...a) => makeRoughNode('line', a),
        path: (...a) => makeRoughNode('path', a),
        curve: (...a) => makeRoughNode('curve', a),
        polygon: (...a) => makeRoughNode('polygon', a),
        rectangle: (...a) => makeRoughNode('rectangle', a),
        ellipse: (...a) => makeRoughNode('ellipse', a),
        circle: (...a) => makeRoughNode('circle', a),
        linearPath: (...a) => makeRoughNode('linearPath', a),
      }),
    },
    addEventListener: (t, fn) => (listeners[t] ||= []).push(fn),
    setTimeout, clearTimeout, console,
    __out: {},
  };
  ctxObj.window = ctxObj;
  Object.defineProperty(ctxObj, 'name', { get: () => winName, set: v => { winName = String(v); }, configurable: false, enumerable: true });

  ctx = vm.createContext(ctxObj);
  vm.runInContext('Object.defineProperty(globalThis, "top", { value: globalThis, configurable: false, enumerable: true });', ctx);
  beforeRun({ pageEl, doc, HTMLElement });
  vm.runInContext(KIT_SRC, ctx);
  await new Promise(r => setTimeout(r, 20));
  return { posted, pageEl, doc, defined, ctx, roughCalls, emit, getWinName: () => winName };
}

test('a day in the results is that day on the page, west of London too', async t => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  for (const tz of ['America/New_York', 'Asia/Kolkata']) {
    process.env.TZ = tz;
    const { ctx } = await runKit({ boot: { data: { d1: { name: 'r', kind: 'table', columns: ['day', 'v'], types: ['date', 'number'], rows: [['2024-03-10', 1], ['2024-03-10 09:30', 2], [null, 3]] } } } });
    const days = vm.runInContext("story.data('d1').points('day', 'v').map(([d]) => [d.getMonth() + 1, d.getDate(), d.getHours()].join())", ctx);
    assert.deepEqual([...days], ['3,10,0', '3,10,9'], tz);
  }
});

test('1.1: real-code wraps tinted tokens in a child element so flex li has no bare text nodes', async () => {
  const { defined, pageEl } = await runKit({
    boot: { code: { e1: { name: 'a.js', startLine: 10, text: '  if (ok) {\n    return 0;\n  }' } } },
  });
  const el = new defined['real-code']();
  el.setAttribute('ref', 'e1');
  pageEl.append(el);
  el.connectedCallback();
  const items = [...el.list.children];
  assert.equal(items.length, 3);
  assert.deepEqual(items.map(li => Number(li.dataset.n)), [10, 11, 12]);
  for (const li of items) {
    assert.equal(li.childNodes.some(n => n.nodeType === 3), false, `li ${li.dataset.n} must not have direct text node children`);
    assert.equal(li.children.length, 1);
  }
  assert.equal(items[0].textContent, 'if (ok) {');
  assert.equal(items[1].textContent, '  return 0;');
  assert.equal(items[2].textContent, '}');
});

test('1.2: page scripts run inside one function scope so browser globals stay safe and blocks share bindings', async () => {
  const ok = await runKit({
    drawing: [
      'const top = 10; var name = 42; function double(n) { return n * 2; } // trailing comment',
      '__out.res = [top, name, double(top)]; pen.text(50, 50, "hi"); // end comment',
    ],
  });
  assert.deepEqual(ok.posted.filter(m => m.type === 'broke'), []);
  assert.equal(ok.posted.some(m => m.type === 'up'), true);
  assert.deepEqual([...ok.ctx.__out.res], [10, 42, 20]);
  assert.equal(ok.getWinName(), '');

  // Empty script list still comes up cleanly when markup is drawn.
  const empty = await runKit({
    drawing: [],
    beforeRun: ({ pageEl, HTMLElement }) => { const p = new HTMLElement('p'); p.textContent = 'plain'; pageEl.append(p); },
  });
  assert.deepEqual(empty.posted.filter(m => m.type === 'broke'), []);
  assert.equal(empty.posted.some(m => m.type === 'up'), true);
});

test('1.3: pen.box/oval/diamond take options without text, pen.rect aliases box, and layers match', async () => {
  const { posted, pageEl, roughCalls } = await runKit({
    drawing: [
      'pen.rect(40, 30, 200, 100, { fill: "marker" });',
      'pen.oval(300, 200, 120, 80, { fill: "blue" });',
      'pen.diamond(500, 200, 120, 80, { color: "orange" });',
      'const L = pen.layer(); L.rect(10, 10, 80, 40, { fill: "green" }); L.oval(90, 90, 40, 40, { fill: "red" });',
    ],
  });
  assert.deepEqual(posted.filter(m => m.type === 'broke'), []);
  assert.equal(pageEl.textContent.includes('[object Object]'), false);
  const rects = roughCalls.filter(c => c.kind === 'rectangle');
  const ovals = roughCalls.filter(c => c.kind === 'ellipse');
  const polys = roughCalls.filter(c => c.kind === 'polygon');
  assert.equal(rects.length, 2);
  assert.equal(rects[0].args[4].fill, 'var(--marker)');
  assert.equal(rects[1].args[4].fill, 'var(--green)');
  assert.equal(ovals.length, 2);
  assert.equal(ovals[0].args[4].fill, 'var(--blue)');
  assert.equal(ovals[1].args[4].fill, 'var(--red)');
  assert.equal(polys.length, 1);
  assert.equal(polys[0].args[1].stroke, 'var(--orange)');
  assert.match(artist, /var\(--marker\)/);
  assert.match(artist, /own font/i);
});

test('1.4: failed pages carry the reason, redraw works and ignores double clicks, restore retries failed pages only, and mend retry keeps broken data', async () => {
  const t = teller();
  await t.begin({ pages: [page(1), page(2)] });
  t.story.show();
  // Fail p1 twice -> plain page with reason. Draw p2 cleanly.
  const [p1a, p2a] = t.pages();
  p2a.answer(ready('<p>good 2</p>'));
  p1a.answer({ status: 'error', message: 'HTTP 429: slow down' });
  await flush();
  const p1b = t.pages().at(-1);
  p1b.answer({ status: 'error', message: 'HTTP 429: still limited' });
  await flush();

  const p1Msg = t.of('page').find(m => m.scene === 'p1');
  const p2Msg = t.of('page').find(m => m.scene === 'p2');
  assert.equal(p1Msg.failed, 'HTTP 429: still limited');
  assert.equal(p2Msg.failed, undefined);

  // Saved snapshot: restore retries the failed page (including legacy 0.8.0 snapshot where state was 'ready' and html null) but not the good page.
  const snap = JSON.parse(JSON.stringify(t.story.snapshot()));
  snap.scenes[1].state = 'ready'; // simulate a story saved by 0.8.0
  assert.equal(snap.scenes[1].html, null);
  assert.equal(snap.scenes[2].html, '<p>good 2</p>');
  const reopened = teller();
  reopened.story.restore(snap);
  reopened.story.show();
  assert.deepEqual(reopened.pages().map(c => c.page), [1]); // only p1 is drawn again; p2 is already ready
  assert.deepEqual(reopened.of('page').map(m => m.scene), ['p2']);

  // Redraw clears failed/tries/mended, ignores a second click while drawing, and sends the new page without failed.
  const beforeCalls = t.pages().length;
  t.story.redraw('p1');
  t.story.redraw('p1'); // ignored while drawing
  assert.equal(t.pages().length, beforeCalls + 1);
  t.pages().at(-1).answer(ready('<p>drawn at last</p>'));
  await flush();
  const redrawn = t.of('page').at(-1);
  assert.equal(redrawn.scene, 'p1');
  assert.equal(redrawn.html, '<p>drawn at last</p>');
  assert.equal(redrawn.failed, undefined);

  // Retry of a failed mend (after restore clears tries) keeps the same broken data.
  const snapGood = JSON.parse(JSON.stringify(t.story.snapshot()));
  const forMend = teller();
  forMend.story.restore(snapGood);
  forMend.story.show();
  forMend.story.broke('p1', 'bad ref');
  assert.equal(forMend.pages().length, 1);
  assert.equal(forMend.pages()[0].data.broken.error, 'bad ref');
  forMend.pages()[0].answer(failed);
  await flush();
  assert.equal(forMend.pages().length, 2);
  assert.deepEqual(forMend.pages()[1].data.broken, forMend.pages()[0].data.broken);

  // Panel markup includes the quiet failure bar and Draw again button.
  const html = pageHtml({ nonce: 'N', source: 'https://x.test', asset: n => `https://x.test/${n}` });
  assert.match(html, /id="failed"/);
  assert.match(html, /id="redraw"[^>]*>Draw again</);
});

test('1.5: kit marks drawn after up, and late errors keep the working page if mend fails or errs again', async () => {
  // Kit reports drawn: false before up and drawn: true after up.
  const initErr = await runKit({ drawing: ['throw new Error("during boot");'] });
  const bootBroke = initErr.posted.find(m => m.type === 'broke');
  assert.equal(bootBroke.drawn, false);

  const lateErr = await runKit({ drawing: ['pen.text(60, 60, "working");'] });
  assert.equal(lateErr.posted.some(m => m.type === 'up'), true);
  lateErr.emit('error', { message: 'click boom', lineno: 9 });
  const afterBroke = lateErr.posted.find(m => m.type === 'broke');
  assert.equal(afterBroke.drawn, true);

  // Session: a drawn page asks once for a mend; if the mend fails, the working page stays.
  const t1 = teller();
  await t1.begin({ pages: [page(1)] });
  t1.story.show();
  await t1.drawAll();
  const pagesBefore = t1.of('page').length;
  t1.story.broke('p1', 'late click', true);
  assert.equal(t1.pages().length, 2);
  t1.pages().at(-1).answer(failed);
  await flush();
  assert.equal(t1.of('page').length, pagesBefore); // working page was not replaced by plainPage
  assert.equal(t1.story.snapshot().scenes[1].html, '<p>drawn 1</p>');

  // Session: if the mend succeeds and errs again, keep the page instead of falling back to plainPage.
  const t2 = teller();
  await t2.begin({ pages: [page(1)] });
  t2.story.show();
  await t2.drawAll();
  t2.story.broke('p1', 'late click', true);
  t2.pages().at(-1).answer(ready('<p>mended 1</p>'));
  await flush();
  const afterMend = t2.of('page').length;
  t2.story.broke('p1', 'late click again', true);
  await flush();
  assert.equal(t2.of('page').length, afterMend); // not replaced
  assert.equal(t2.story.snapshot().scenes[1].html, '<p>mended 1</p>');

  // Session: if the mended page never comes up, the notebook gets the page that worked again. It only holds the last one it was sent.
  const t4 = teller();
  await t4.begin({ pages: [page(1)] });
  t4.story.show();
  await t4.drawAll();
  t4.story.broke('p1', 'late click', true);
  t4.pages().at(-1).answer(ready('<p>bad mend</p>'));
  await flush();
  assert.equal(t4.of('page').at(-1).html, '<p>bad mend</p>');
  t4.story.broke('p1', 'boot crash', false);
  assert.deepEqual([t4.of('page').at(-1).html, t4.of('page').at(-1).failed], ['<p>drawn 1</p>', undefined]);
  assert.equal(t4.story.snapshot().scenes[1].html, '<p>drawn 1</p>');
  const sent = t4.of('page').length;
  t4.story.broke('p1', 'late click', true); // the old mistake again: nothing more to do
  assert.equal(t4.of('page').length, sent);

  // Session: if a page never came up (drawn: false), a second break still gives plainPage with a reason.
  const t3 = teller();
  await t3.begin({ pages: [page(1)] });
  t3.story.show();
  await t3.drawAll();
  t3.story.broke('p1', 'boot crash', false);
  t3.pages().at(-1).answer(ready('<p>bad mend</p>'));
  await flush();
  t3.story.broke('p1', 'still broken', false);
  await flush();
  assert.equal(t3.of('page').at(-1).failed, 'still broken');
  assert.doesNotMatch(t3.of('page').at(-1).html, /bad mend/);
});

test('1.7: session.draw skips its second try when every attempt is marked permanent, but retries transient failures', async () => {
  const perm = teller();
  await perm.begin({ pages: [page(1)] });
  perm.story.show();
  perm.pages()[0].answer({ status: 'error', message: 'out of room', attempts: [{ id: 'openai', error: 'out of room', permanent: true }] });
  await flush();
  assert.equal(perm.pages().length, 1);
  assert.equal(perm.of('page')[0].failed, 'out of room');

  // Mixed attempts (one permanent, one transient): still gets a second try.
  const mixed = teller();
  await mixed.begin({ pages: [page(1)] });
  mixed.story.show();
  mixed.pages()[0].answer({ status: 'error', message: 'failed', attempts: [{ id: 'openai', error: 'HTTP 400', permanent: true }, { id: 'claude', error: 'timed out' }] });
  await flush();
  assert.equal(mixed.pages().length, 2);
});

// ---- The notebook player (media/story/notebook.js) ----

const NOTEBOOK_SRC = fs.readFileSync(path.join(__dirname, '../media/story/notebook.js'), 'utf8');

function runNotebook({ playResult } = {}) {
  const els = {}, listeners = {}, audios = [], posts = [], timers = [];
  let nowMs = 0, nextTimer = 1;
  function makeNode(tag = 'div') {
    const n = {
      tagName: String(tag).toUpperCase(),
      hidden: false, disabled: false, style: {}, dataset: {}, children: [], attrs: {}, textContent: '', innerHTML: '', value: '',
      contentWindow: { postMessage() {} },
      classList: {
        set: new Set(),
        toggle(c, on) { const next = on === undefined ? !this.set.has(c) : !!on; if (next) this.set.add(c); else this.set.delete(c); return next; },
        add(...c) { for (const x of c) this.set.add(x); },
        remove(...c) { for (const x of c) this.set.delete(x); },
        contains(c) { return this.set.has(c); },
      },
      setAttribute(k, v) { n.attrs[k] = String(v); },
      getAttribute: k => n.attrs[k] ?? null,
      replaceChildren(...c) { n.children = c; },
      append(...c) { n.children.push(...c); },
      insertBefore(c) { n.children.push(c); },
      remove() {},
      focus() { n.onfocus?.(); },
      click() { n.onclick?.({ stopPropagation() {} }); },
      querySelector(s) { return (n.q ||= {})[s] ||= makeNode(); },
      querySelectorAll: () => [],
      addEventListener() {},
      insertAdjacentHTML() {},
      animate() {},
      setPointerCapture() {},
      get childElementCount() { return n.children.length; },
      get clientWidth() { return 800; },
      get offsetWidth() { return 800; },
      getBoundingClientRect: () => ({ width: 800, height: 732, left: 0, top: 0 }),
      getTotalLength: () => (n.attrs.d || '').length,
      getPointAtLength: l => ({ x: l, y: 0 }),
    };
    return n;
  }
  const $ = id => els[id] ||= makeNode();
  const fakeSetTimeout = (fn, ms) => {
    const t = { id: nextTimer++, fn, ms, cleared: false };
    timers.push(t);
    return t.id;
  };
  const fakeClearTimeout = id => {
    const t = timers.find(x => x.id === id);
    if (t) t.cleared = true;
  };
  class FakeAudio {
    constructor(u) {
      this.url = u; this.currentTime = 0; this.duration = NaN; this.playbackRate = 1; this.playing = false;
      audios.push(this);
    }
    play() {
      this.playing = true;
      return playResult ? playResult(this) : Promise.resolve();
    }
    pause() { this.playing = false; }
  }
  const top = {}; top.parent = top;
  const ctxObj = {
    document: {
      currentScript: { nonce: 'n' },
      getElementById: $,
      createElement: t => makeNode(t),
      createElementNS: (_, t) => makeNode(t),
      createTextNode: s => ({ textContent: s }),
      body: { matches: () => false },
      documentElement: makeNode('html'),
      addEventListener() {},
    },
    addEventListener: (t, f) => { listeners[t] = f; },
    parent: undefined,
    matchMedia: () => ({ matches: false }),
    acquireVsCodeApi: () => ({ postMessage: m => posts.push(JSON.parse(JSON.stringify(m))) }),
    requestAnimationFrame: () => {},
    ResizeObserver: class { observe() {} },
    MutationObserver: class { observe() {} },
    Audio: FakeAudio,
    Option: function () { return makeNode('option'); },
    Blob: class { constructor(a) { this.a = a; } },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    DOMParser: class { parseFromString() { return { head: makeNode('head'), body: makeNode('body'), querySelectorAll: () => [] }; } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    performance: { now: () => nowMs },
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    Uint8Array, Map, Set, Number, Math, String, Array, Object, JSON, Promise, Date, RegExp, Error,
  };
  ctxObj.window = ctxObj;
  const ctx = vm.createContext(ctxObj);
  vm.runInContext(NOTEBOOK_SRC, ctx);
  const host = m => listeners.message({ data: { host: m }, source: top });
  const fromFrame = (frame, m) => listeners.message({ data: { story: m }, source: frame.contentWindow });
  const loadStory = (scenes, opts = {}) => {
    host({ type: 'kit', js: '', css: '', rough: '', d3: '', fonts: '' });
    host({ type: 'story', story: { question: 'q', title: 't', ideas: [], scenes }, voice: { on: true, rate: 1, rates: [1, 2], label: 'x', ...opts.voice }, at: opts.at || { scene: 'cover', beat: 0 } });
    for (const sc of scenes) sc.beats.forEach((_, i) => host({ type: 'clip', key: `${sc.id}:${i}`, audio: new Uint8Array(4) }));
  };
  const mountReady = (sceneId, failed) => {
    host({ type: 'page', scene: sceneId, html: '<p>ok</p>', code: {}, data: {}, ...(failed ? { failed } : {}) });
    const frame = $('sheet').children.filter(c => c.tagName === 'IFRAME').at(-1);
    fromFrame(frame, { type: 'up', w: 1280, h: 720 });
    return frame;
  };
  return { $, audios, posts, timers, host, fromFrame, loadStory, mountReady, setNow: v => { nowMs = v; }, fireLastTimer: () => { const t = timers.filter(x => !x.cleared).at(-1); if (t) { t.cleared = true; t.fn(); } } };
}

test('1.10a & 1.10b & 1.10c: word click updates Play button and defers seek until loadedmetadata, setVoice drops paused track, timeline end click lands on last page', () => {
  const nb = runNotebook();
  nb.loadStory([
    { id: 'cover', title: 'Cover', beats: [{ say: 'open' }] },
    { id: 'p1', title: 'One', beats: [{ say: 'alpha beta gamma delta epsilon zeta' }, { say: 'two' }] },
  ]);
  nb.mountReady('p1');
  nb.$('start').onclick();

  // 1.10b: pause, turn voice off, then Play -> old clip must NOT play.
  nb.$('play').onclick();
  assert.equal(nb.audios.at(-1).playing, false);
  nb.$('voice').onclick();
  nb.$('play').onclick();
  assert.equal(nb.audios.at(-1).playing, false);
  nb.$('voice').onclick(); // voice back on

  // 1.10a: paused on p1:0 with unloaded metadata (duration NaN), click last word -> button says Pause, seek deferred until loadedmetadata.
  nb.host({ type: 'play', scene: 'p1', beat: 0 });
  nb.$('play').onclick(); // pause
  nb.host({ type: 'play', scene: 'p1', beat: 1 });
  nb.$('play').onclick(); // pause
  nb.$('prev').onclick(); // back to p1:0 while paused (track is null)
  assert.equal(nb.$('play').attrs['aria-label'], 'Play');
  const words = nb.$('caption').children.filter(c => c.onclick);
  words.at(-1).onclick();
  const clip = nb.audios.at(-1);
  assert.equal(clip.playing, true);
  assert.equal(nb.$('play').attrs['aria-label'], 'Pause');
  assert.equal(clip.currentTime, 0); // not sought using fake 1s duration
  clip.duration = 10;
  clip.onloadedmetadata?.();
  assert.ok(clip.currentTime > 8 && clip.currentTime < 10, `expected deferred seek near end of 10s clip, got ${clip.currentTime}`);

  // 1.10c: click past end of pencil line jumps to last page, not cover.
  nb.$('line').onclick({ clientX: 799 });
  const atLast = nb.posts.filter(p => p.type === 'at').at(-1);
  assert.deepEqual([atLast.scene, atLast.beat], ['p1', 1]);
});

test('1.10d & 1.10e & 1.10f: question focus cancels story.done timer, speed change keeps quietTrack position, pencil stays at beat end and story end', () => {
  const nb = runNotebook();
  nb.loadStory([
    { id: 'cover', title: 'Cover', beats: [{ say: 'open' }] },
    { id: 'p1', title: 'One', beats: [{ say: 'alpha beta gamma delta epsilon zeta', wait: 'Try it' }, { say: 'last beat' }] },
  ]);
  const f1 = nb.mountReady('p1');
  nb.$('start').onclick();

  // 1.10f: pencil stays at end of beat when cover beat ends (not jumped back to start).
  const svg = nb.$('line').querySelector('svg');
  const inkLen = () => Number(svg.querySelector('.inked').attrs['stroke-dasharray'].split(' ')[0]);
  const coverStart = inkLen();
  nb.audios.at(-1).duration = 5;
  nb.audios.at(-1).currentTime = 5;
  nb.audios.at(-1).onended();
  const coverEnd = inkLen();
  assert.ok(coverEnd > coverStart + 50, `expected pencil at beat end (${coverEnd} > ${coverStart})`);

  // 1.10d: after wait beat ends and story.done starts 1.5s timer, focusing question cancels it, and Play advances.
  nb.host({ type: 'play', scene: 'p1', beat: 0 });
  nb.audios.at(-1).onended(); // enters wait state, playing = false
  nb.fromFrame(f1, { type: 'done', text: 'Great!' });
  const doneTimer = nb.timers.filter(t => !t.cleared && t.ms === 1500).at(-1);
  assert.ok(doneTimer, 'expected 1500ms timer after story.done');
  nb.$('question').focus();
  assert.equal(doneTimer.cleared, true, 'focusing question box must cancel story.done timer');
  // Clicking Play still goes on to the next beat.
  nb.$('play').onclick();
  assert.deepEqual(nb.posts.filter(p => p.type === 'at').at(-1), { type: 'at', scene: 'p1', beat: 1 });

  // 1.10e: quietTrack speed change does not move position.
  nb.$('voice').onclick(); // voice off
  nb.setNow(0);
  nb.host({ type: 'play', scene: 'p1', beat: 0 });
  const textLen = 'alpha beta gamma delta epsilon zeta'.length;
  const fullSec = Math.max(1.6, textLen / 14.5);
  nb.setNow(1500);
  nb.$('rate').value = '2';
  nb.$('rate').onchange();
  const remTimer = nb.timers.filter(t => !t.cleared).at(-1);
  const expectedMs = (fullSec - 1.5) * 500;
  assert.ok(Math.abs(remTimer.ms - expectedMs) < 1, `expected remaining ~${expectedMs}ms, got ${remTimer.ms}ms`);

  // 1.10f: finishing the story moves pencil to the very end of the line.
  nb.host({ type: 'play', scene: 'p1', beat: 1 });
  nb.fireLastTimer(); // ends p1:1 quietTrack -> beatOver schedules 850ms timer
  const beforeEnd = inkLen();
  nb.fireLastTimer(); // calls step(1) -> onward() -> finish()
  const atFinish = inkLen();
  assert.ok(atFinish >= beforeEnd && atFinish > coverEnd + 100, `expected pencil at end of line, got ${atFinish}`);
});

test('1.10g & 1.10h & 1.4 notebook UI: unplayable clips fall back to quietTrack, page turn clears circled, failed bar and Draw again work', async () => {
  // 1.10g: play() rejection (non-NotAllowed/non-Abort) and onerror fall back to quietTrack.
  let mode = 'reject';
  const nb = runNotebook({
    playResult: () => (mode === 'reject' ? Promise.reject(Object.assign(new Error('decode'), { name: 'NotSupportedError' })) : Promise.resolve()),
  });
  nb.loadStory([
    { id: 'cover', title: 'Cover', beats: [{ say: 'open' }] },
    { id: 'p1', title: 'One', beats: [{ say: 'hello world here' }] },
    { id: 'p2', title: 'Two', beats: [{ say: 'second page' }] },
  ]);
  const f1 = nb.mountReady('p1', 'HTTP 400: bad model');
  nb.mountReady('p2');
  nb.$('start').onclick();
  await flush();
  // Rejection fell back to quietTrack (a timer of >= 1600ms was scheduled).
  assert.ok(nb.timers.some(t => !t.cleared && t.ms >= 1600), 'play() rejection should fall back to quietTrack');

  // onerror also falls back to quietTrack.
  mode = 'ok';
  nb.host({ type: 'play', scene: 'p1', beat: 0 });
  const beforeCount = nb.timers.length;
  nb.audios.at(-1).onerror?.();
  assert.ok(nb.timers.slice(beforeCount).some(t => !t.cleared && t.ms >= 1600), 'audio onerror should fall back to quietTrack');

  // NotAllowedError pauses without falling back to quietTrack; AbortError neither pauses nor falls back.
  const nbNotAllowed = runNotebook({ playResult: () => Promise.reject(Object.assign(new Error('blocked'), { name: 'NotAllowedError' })) });
  nbNotAllowed.loadStory([{ id: 'cover', title: 'Cover', beats: [{ say: 'open' }] }]);
  nbNotAllowed.$('start').onclick();
  await flush();
  assert.equal(nbNotAllowed.$('play').attrs['aria-label'], 'Play');
  assert.equal(nbNotAllowed.timers.some(t => !t.cleared && t.ms >= 1600), false);

  const nbAbort = runNotebook({ playResult: () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })) });
  nbAbort.loadStory([{ id: 'cover', title: 'Cover', beats: [{ say: 'open' }] }]);
  nbAbort.$('start').onclick();
  await flush();
  assert.equal(nbAbort.$('play').attrs['aria-label'], 'Pause');
  assert.equal(nbAbort.timers.some(t => !t.cleared && t.ms >= 1600), false);

  // 1.4 notebook UI: failed banner is shown on p1 only, and clicking Draw again posts redraw and shows wait.
  assert.equal(nb.$('failed').hidden, false);
  assert.equal(nb.$('failedText').textContent, 'This page could not be drawn. HTTP 400: bad model');
  assert.equal(nb.$('wait').hidden, true);

  // 1.10h: circling on p1 and then turning to p2 clears circled before asking.
  nb.$('pen').onclick();
  nb.fromFrame(f1, { type: 'text', text: 'line 42' });
  assert.equal(nb.$('circled').hidden, false);
  nb.host({ type: 'play', scene: 'p2', beat: 0 }); // turn page to p2
  assert.equal(nb.$('failed').hidden, true); // p2 did not fail
  assert.equal(nb.$('circled').hidden, true);
  nb.$('question').value = 'what is this?';
  nb.$('ask').onsubmit({ preventDefault() {} });
  const asked = nb.posts.filter(p => p.type === 'ask').at(-1);
  assert.equal(asked.scene, 'p2');
  assert.equal(asked.circled, null);

  // Go back to p1 and click Draw again -> posts redraw once, shows normal wait screen.
  nb.host({ type: 'play', scene: 'p1', beat: 0 });
  assert.equal(nb.$('failed').hidden, false);
  nb.$('redraw').onclick();
  nb.$('redraw').onclick(); // second click while drawing does nothing
  assert.deepEqual(nb.posts.filter(p => p.type === 'redraw'), [{ type: 'redraw', scene: 'p1' }]);
  assert.equal(nb.$('failed').hidden, true);
  assert.equal(nb.$('wait').hidden, false);
  assert.equal(nb.$('waitText').textContent, 'Drawing this page');
});

test('a question that got no answer says so until the next one, and is back in the box', () => {
  const nb = runNotebook(), submit = () => nb.$('ask').onsubmit({ preventDefault() {} });
  const reply = () => nb.$('reply').children.map(c => c.textContent).join(' ');
  nb.loadStory([{ id: 'cover', title: 'Cover', beats: [{ say: 'open' }] }, { id: 'p1', title: 'One', beats: [{ say: 'one' }, { say: 'two' }] }]);
  nb.mountReady('p1');
  nb.$('start').onclick();
  nb.$('question').value = 'why two?';
  submit();
  assert.match(reply(), /Drawing an answer/);
  nb.host({ type: 'noAside', text: 'model is down', question: 'why two?' });
  nb.$('play').onclick(); // reading on used to wipe it
  nb.$('next').onclick();
  nb.$('next').onclick();
  assert.match(reply(), /why two\?.*model is down/);
  assert.equal(nb.$('question').value, 'why two?');
  submit();
  assert.match(reply(), /Drawing an answer/);
  nb.host({ type: 'noAside', text: 'model is down', question: 'why two?' });
  nb.$('reply').children.at(-1).onclick(); // Close
  assert.equal(reply(), '');
});
