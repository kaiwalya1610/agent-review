'use strict';
// Diagrams and objects in stories: what is asked for, what is painted and found, when, and what is kept.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { writer, artist, aside, illustrator, picturedAside, soundRules, SOUNDS, readScript, readFirstPage, readScriptOrRequest, SPLIT, readAside } = require('../src/story/prompts');
const { STYLES, readDiagram, readObjects, diagramPrompt, openRouterPicture } = require('../src/story/pictures');
const { createStory } = require('../src/story/session');
const { createShelf } = require('../src/story/saved');

const may = { most: 3, style: 'auto' };
const KEY = `sk-or-v1-${'a1'.repeat(32)}`;
const part = (name, label = name.toUpperCase(), look = `a ${name}`) => ({ name, label, look });
const PARTS = [part('gateway', 'API Gateway'), part('queue', 'Order Queue'), part('worker'), part('ledger')];
const diagram = (over = {}) => ({ name: 'checkout-map', style: 'isometric', why: 'the pen cannot', idea: 'Requests wait their turn.', look: 'A toll road seen from above.', parts: PARTS, ...over });
const lock = (over = {}) => ({ name: 'lock', find: 'padlock', shows: 'one closed padlock', ...over });
const page = (n, over = {}) => ({ title: `Page ${n}`, beats: [{ say: `p${n}` }], draw: `drawing ${n}`, uses: [], ...over });
const json = pages => JSON.stringify({ title: 'The till', opening: ['open'], pages });
const read = (pages, how = may) => readScript(json(pages), how).payload.pages;

// ---- Reading the request ----

test('a diagram is read, or refused, and its name is taken only when it is kept', () => {
  const taken = new Set();
  for (const bad of [null, diagram({ why: ' ' }), diagram({ name: '!!' }), diagram({ look: '' }), diagram({ parts: PARTS.slice(0, 3) }),
    diagram({ parts: [...PARTS.slice(0, 3), part('gateway'), { name: 'x', look: 'no label' }, { name: 'y', label: 'no look' }] })]) assert.equal(readDiagram(bad, may, taken), null);
  assert.equal(taken.size, 0);
  const got = readDiagram(diagram({ name: 'The Map!', parts: [{ ...PARTS[0], means: 'the rate limiter' }, ...PARTS.slice(1), part('queue', 'again')] }), may, taken);
  assert.deepEqual(got, { name: 'the-map', style: 'isometric', shape: 'wide', idea: 'Requests wait their turn.', look: 'A toll road seen from above.', parts: [{ name: 'gateway', label: 'API Gateway', look: 'a gateway', means: 'the rate limiter' }, ...PARTS.slice(1)] });
  assert.deepEqual([...taken], ['the-map']); // parts are named inside their diagram only
  assert.equal(readDiagram(diagram({ name: 'the map' }), may, taken), null);
  assert.equal(readDiagram(diagram({ parts: Array.from({ length: 15 }, (_, i) => part(`n${i}`)) }), may, new Set()).parts.length, 12);
  assert.equal(readDiagram(diagram({ shape: 'tall' }), { style: 'comic' }, new Set()).shape, 'tall');
  assert.equal(readDiagram(diagram(), { style: 'comic' }, new Set()).style, 'comic');
  assert.equal(readDiagram(diagram({ parts: [part('a', 'x'.repeat(60)), ...PARTS] }), may, new Set()).parts[0].label.length, 40);
});

test('objects are read up to three and the room left, with search words cut to three', () => {
  const taken = new Set(['lock']);
  const raw = [lock(), lock({ name: 'key', find: 'an old brass door key' }), lock({ name: 'key' }), lock({ name: 'a', find: '' }), lock({ name: 'b', shows: '' }), lock({ name: 'c' }), lock({ name: 'd' }), lock({ name: 'e' })];
  assert.deepEqual(readObjects(raw, taken, 6), [{ name: 'key', find: 'an old brass', shows: 'one closed padlock' }, { name: 'c', find: 'padlock', shows: 'one closed padlock' }, { name: 'd', find: 'padlock', shows: 'one closed padlock' }]);
  assert.equal(readObjects([lock({ name: 'f' }), lock({ name: 'g' })], taken, 1).length, 1);
  assert.deepEqual(readObjects('padlock', taken, 6), []);
});

test('secrets in labels, search words and briefs are removed before anything is cut short', () => {
  const art = readDiagram(diagram({ idea: 'It uses api_key=abc123def456ghi.', look: `${'x'.repeat(1180)} ${KEY}`, parts: [part('a', `key ${KEY}`), ...PARTS] }), may, new Set());
  const [found] = readObjects([lock({ find: `password=hunter2hunter2. padlock`, shows: `the ${KEY}` })], new Set(), 3);
  assert.doesNotMatch(JSON.stringify([art, found]), /sk-or|abc123|hunter2/);
  assert.match(art.parts[0].label, /^key \[REDACTED/);
  assert.match(found.find, /^password=\[REDACTED\]\. padlock$/);
  assert.match(diagramPrompt(art), /api_key=\[REDACTED\]\./);
  // Names go to the model that locates, to the artist and into file names.
  const named = readDiagram(diagram({ name: 'api_key=abc123def456ghi', parts: [part(KEY), ...PARTS] }), may, new Set());
  const [object] = readObjects([lock({ name: KEY })], new Set(), 3);
  assert.doesNotMatch(JSON.stringify([named.name, named.parts.map(p => p.name), object.name]), /abc123|a1a1a1/);
});

test('diagrams and objects are read only when switched on, in page order, up to the caps', () => {
  const named = (n, count = 3) => Array.from({ length: count }, (_, i) => lock({ name: `o${n}-${i}` }));
  const pages = [page(1, { beats: [], diagram: diagram(), objects: named(1) }), page(2, { diagram: diagram(), objects: named(2) }), page(3), page(4, { diagram: diagram({ name: 'two' }), objects: named(4, 2) }), page(5, { diagram: diagram({ name: 'three' }), objects: named(5) })];
  const got = read(pages, { most: 2, style: 'auto' });
  assert.deepEqual(got.map(p => p.art?.diagram?.name), ['checkout-map', undefined, 'two', undefined]);
  assert.deepEqual(got.map(p => p.art?.objects?.length), [3, undefined, 2, 1]); // six in a story
  assert.equal('art' in got[1], false);
  assert.deepEqual(Object.keys(got[3].art), ['objects']);
  assert.ok(readScript(json(pages)).payload.pages.every(p => !('art' in p)));
  assert.ok(readScriptOrRequest(json(pages), may).payload.pages[0].art);
  assert.ok(readFirstPage(json([page(1, { diagram: diagram() })]), may).pages[0].art.diagram);
  assert.equal('art' in read([page(1, { picture: { kind: 'sheet', why: 'old', parts: [{ name: 'a', look: 'a' }] } })])[0], false);
});

test('a beat keeps a sound from the list, and the writer is always told about them', () => {
  assert.deepEqual(SOUNDS, ['page-turn', 'click', 'stamp', 'error', 'bell', 'pop', 'whoosh', 'typing', 'drawer', 'lock', 'unlock', 'drop', 'success', 'tick', 'paper']);
  const [p] = read([page(1, { beats: [{ say: 'a', sound: 'stamp' }, { say: 'b', sound: 'explosion' }, { say: 'c', wait: 'try', sound: 'bell' }] })]);
  assert.deepEqual(p.beats, [{ say: 'a', sound: 'stamp' }, { say: 'b' }, { say: 'c', wait: 'try', sound: 'bell' }]);
  for (const prompt of [writer(false), writer(true), writer(false, may)]) {
    assert.ok(prompt.includes(soundRules));
    for (const name of SOUNDS) assert.ok(soundRules.includes(name), name);
  }
  assert.ok(soundRules.length < 700);
});

test('the writer is told about diagrams and objects only when there can be some', () => {
  for (const again of [true, false]) {
    assert.equal(writer(again, null), writer(again));
    assert.doesNotMatch(writer(again), /"diagram":|"objects":|image model/);
  }
  const on = writer(false, may);
  assert.match(on, /\nPictures\nAn image model can paint up to 3 diagrams /);
  assert.match(on, /"uses":\["e1","d1"\],"diagram":\{\.\.\.\},"objects":\[\.\.\.\]\}\],"ideas"/);
  assert.doesNotMatch(on, /"picture"|"sheet"|"cutout"/);
  for (const [id, s] of Object.entries(STYLES)) assert.ok(on.includes(`${id} (${s.hint})`));
  const forced = writer(false, { most: 1, style: 'comic' });
  assert.match(forced, /up to 1 diagram for/);
  assert.doesNotMatch(forced, /"style" is one of/);
  // The example it is given is one that would be kept.
  const example = JSON.parse(`{${/^To ask[^{\n]*("diagram":\{.*\})$/m.exec(on)[1]}}`).diagram;
  assert.ok(readDiagram(example, may, new Set()).parts.length >= 4);
  assert.ok(illustrator.startsWith(`${artist}\n\nPainted pictures\n`));
  assert.ok(picturedAside.startsWith(`${aside}\n\nPainted pictures\n`));
  for (const told of [/pen\.image\(/, /\.part\("/, /"circle"/, /"spotlight"/, /never label/i]) assert.match(illustrator, told);
});

// ---- Painting ----

test('the painter is told what the diagram is for, and to write exactly its labels', () => {
  const art = readDiagram(diagram({ parts: [{ ...PARTS[0], means: 'the rate limiter' }, ...PARTS.slice(1)] }), may, new Set());
  const told = diagramPrompt({ ...art, about: { story: 'The till', page: 'Who goes first?', said: 'Watch the gate.', look: 'Blue is waiting.' } });
  const order = ['The till', 'Who goes first?', 'Watch the gate.', 'Requests wait their turn.', 'Blue is waiting.', 'A toll road seen from above.', 'a gateway', 'stands for the rate limiter', 'Order Queue', STYLES.isometric.prompt].map(x => told.indexOf(x));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `${order}`);
  for (const p of PARTS) assert.ok(told.includes(`"${p.label}"`));
  assert.match(told, /spelled exactly/);
  assert.doesNotMatch(told, /No words|transparent|magenta|handwrit/i);
  assert.doesNotMatch(diagramPrompt(art), /undefined|The till/); // a diagram asked for without them
  assert.match(told, /plain, even off-white paper to all four edges, with no page, binding, frame or desk/);
  for (const style of Object.keys(STYLES)) assert.doesNotMatch(diagramPrompt({ ...art, style }), /notebook/i, style); // it was painted into the picture
});

test('the request has only what the model takes, no secrets, and errors say whether to try again', async t => {
  const real = global.fetch, sent = [];
  t.after(() => { global.fetch = real; });
  const png = Buffer.from('89504e470d0a', 'hex');
  let reply = () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }], usage: { cost: .07 } }));
  global.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return reply(); };
  const art = { ...readDiagram(diagram(), may, new Set()), look: `a till with ${KEY} on it` };
  const models = [{ id: 'can', ratios: ['16:9', '1:1'], sizes: ['1K', '2K'] }, { id: 'cannot', ratios: ['4:3'], sizes: ['1K'] }];
  const send = (model, shape = art.shape) => openRouterPicture({ ...art, shape }, { apiKey: 'k', model, models }, new AbortController().signal);

  const got = await send('can');
  assert.deepEqual([got.equals(png), got.cost], [true, .07]);
  await send('cannot');
  await send('unlisted', 'tall');
  assert.deepEqual(sent.map(({ model, prompt, ...rest }) => rest), [{ aspect_ratio: '16:9', resolution: '2K' }, { aspect_ratio: '4:3' }, { aspect_ratio: '3:4' }]);
  assert.ok(sent.every(b => !b.prompt.includes(KEY) && b.prompt.includes('[REDACTED_KEY]')));
  reply = () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }], usage: { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: .14 } } }));
  assert.equal((await send('can')).cost, .14);

  reply = () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('sorry').toString('base64') }] }));
  await assert.rejects(send('can'), /no picture/);
  for (const [status, metadata, final] of [[402, undefined, true], [500, undefined, false], [402, { limit_source: 'openrouter_in_flight_budget' }, false]]) {
    reply = () => new Response(JSON.stringify({ error: { message: 'no', metadata } }), { status });
    await assert.rejects(send('can'), e => e.final === final);
  }
});

// ---- Telling ----

const flush = async () => { for (let i = 0; i < 9; i++) await new Promise(setImmediate); };
const ready = payload => ({ status: 'ready', payload });
const PNG = Buffer.from('painted bytes'), PAD = Buffer.from('padlock bytes');
const BOXES = { gateway: [.1, .2, .3, .4], queue: [.5, .5, .1, .1], nobody: [0, 0, 1, 1] };
// Every AI call, diagram and object waits until the test answers it.
function teller() {
  const calls = [], paints = [], stocks = [], sent = [], logs = [];
  const waits = (list, asked, made) => new Promise((resolve, reject) => list.push({ asked, ok: over => resolve(Object.assign(Buffer.from(made), over)), none: () => resolve(null), fail: () => reject(new Error('no luck')) }));
  const story = createStory({
    question: 'why?', log: m => logs.push(m), send: m => sent.push(m),
    ask: req => new Promise(resolve => calls.push({ ...req, answer: resolve })),
    paint: art => waits(paints, art, PNG),
    stock: object => waits(stocks, object, PAD),
  });
  const pages = () => calls.filter(c => c.instructions === artist || c.instructions === illustrator);
  const of = n => pages().filter(c => c.data.page === n);
  const pageMessages = () => sent.filter(m => m.type === 'page');
  const answer = async (c, html = '<p>drawn</p>') => { c.answer(ready(html)); await flush(); };
  // Turning the voice off is what starts the drawing before the story is shown.
  const begin = async (pages, how = may) => {
    await story.begin({ write: async () => ready(readScript(json(pages), how).payload), material: () => ({ evidence: [], results: null }), pictures: how });
    story.setVoice({ on: false });
    await flush();
  };
  return { story, calls, paints, stocks, sent, logs, pages, of, pageMessages, answer, begin };
}
const padlock = { shape: 'square', shows: 'a brass padlock, closed', source: { title: 'Lock', url: 'https://x', licence: 'cc0' } };
const offeredMap = { name: 'checkout-map', kind: 'diagram', shape: 'wide', shows: 'Requests wait their turn.', parts: [{ name: 'gateway', label: 'API Gateway' }, { name: 'queue', label: 'Order Queue' }] };
const offeredLock = { name: 'lock', kind: 'object', shape: 'square', shows: 'a brass padlock, closed' };

test('assets are made before their page is drawn, offered to later pages and answers, and sent where they are named', async () => {
  const t = teller();
  await t.begin([page(1, { diagram: diagram(), objects: [lock()] }), page(2)]);
  assert.deepEqual([t.paints.length, t.stocks.length, t.pages().length], [1, 1, 1]); // page 2 asks for nothing and does not wait
  assert.equal(t.pages()[0].instructions, artist);
  assert.deepEqual(t.paints[0].asked.about, { story: 'The till', page: 'Page 1', said: 'p1', look: '' });
  assert.deepEqual(t.stocks[0].asked, lock());
  t.paints[0].ok({ boxes: BOXES });
  await flush();
  assert.equal(t.of(1).length, 0); // still waiting for the padlock
  t.stocks[0].ok(padlock);
  await flush();
  const first = t.of(1)[0];
  assert.equal(first.instructions, illustrator);
  assert.deepEqual(first.data.pictures, [offeredMap, offeredLock]);
  assert.doesNotMatch(JSON.stringify(first.data.script), /"art"|"assets"|bytes/);
  t.story.show();
  await t.answer(first, '<script>pen.image("checkout-map", 1, 2, 3, 4); pen.image(\'lock\', 1, 2, 3, 4)</script>');
  await t.answer(t.of(2)[0], '<p>the lock, unquoted</p>');
  const [without, with1] = [t.pageMessages().find(m => m.scene === 'p2'), t.pageMessages().find(m => m.scene === 'p1')];
  assert.deepEqual(with1.pictures, [
    { id: 'p1-checkout-map', kind: 'diagram', seeThrough: false, cols: 1, rows: 1, names: ['checkout-map'], boxes: { gateway: { label: 'API Gateway', box: BOXES.gateway }, queue: { label: 'Order Queue', box: BOXES.queue } }, bytes: new Uint8Array(PNG) },
    { id: 'p1-lock', kind: 'object', seeThrough: true, cols: 1, rows: 1, names: ['lock'], bytes: new Uint8Array(PAD) },
  ]);
  assert.equal('pictures' in without, false);

  t.story.ask({ question: 'and?', scene: 'p2', beat: 0 });
  const asked = t.calls.at(-1);
  assert.equal(asked.instructions, picturedAside);
  assert.deepEqual(asked.data.pictures, [offeredMap, offeredLock]);
  asked.answer(ready(readAside(`{"title":"a","beats":[{"say":"b"}]}\n${SPLIT}\n<p>'lock'</p>`).payload));
  await flush();
  assert.deepEqual(t.pageMessages().at(-1).pictures.map(p => p.id), ['p1-lock']);

  // A mend and a redraw use what they have.
  t.story.broke('p1', 'boom');
  await t.answer(t.of(1).at(-1));
  t.story.redraw('p1');
  await flush();
  assert.deepEqual([t.paints.length, t.stocks.length], [1, 1]);
  assert.deepEqual(t.of(1).at(-1).data.pictures, [offeredMap, offeredLock]);
});

test('a diagram whose parts were not located is offered with none, and shows its look when it has no idea', async () => {
  const t = teller();
  await t.begin([page(1, { diagram: diagram({ idea: '' }) })]);
  t.paints[0].ok();
  await flush();
  assert.deepEqual(t.of(1)[0].data.pictures, [{ ...offeredMap, shows: 'A toll road seen from above.', parts: [] }]);
});

test('a slow diagram does not delay an object of the same story', async () => {
  const t = teller();
  await t.begin([page(1, { diagram: diagram() }), page(2, { objects: [lock()] }), page(3, { diagram: diagram({ name: 'second' }), objects: [lock({ name: 'key' })] })]);
  assert.deepEqual([t.paints.length, t.stocks.length], [1, 1]); // one at a time in each queue
  t.stocks[0].ok(padlock);
  await flush();
  assert.equal(t.of(2)[0].instructions, illustrator);
  assert.deepEqual(t.of(2)[0].data.pictures, [offeredLock]);
  assert.deepEqual([t.paints.length, t.stocks.length, t.of(1).length], [1, 2, 0]);
});

test('a page whose brief names an asset of an earlier page waits for it, and it is made once', async () => {
  const t = teller();
  await t.begin([page(1, { objects: [lock()] }), page(2, { draw: 'the Lock again, now open' }), page(3)]);
  assert.deepEqual([t.stocks.length, t.pages().map(c => c.data.page)], [1, [3]]);
  t.stocks[0].ok(padlock);
  await flush();
  assert.deepEqual([t.stocks.length, t.pages().map(c => c.data.page).sort()], [1, [1, 2, 3]]);
  assert.deepEqual(t.of(2)[0].data.pictures, [offeredLock]);
});

test('an asset that could not be made leaves the page to the pen, and is tried again when needed', async () => {
  for (const how of ['fail', 'none']) {
    const t = teller();
    await t.begin([page(1, { diagram: diagram(), objects: [lock()] })], { most: 1, style: 'auto' });
    t.paints[0][how]();
    t.stocks[0][how]();
    await flush();
    const first = t.of(1)[0];
    assert.equal(first.instructions, artist);
    assert.deepEqual(Object.keys(first.data), ['script', 'page', 'code']);
    assert.equal(t.logs.length, how === 'fail' ? 2 : 0);
    await t.answer(first, '<p>"lock"</p>');
    t.story.redraw('p1');
    await flush();
    assert.deepEqual([t.paints.length, t.stocks.length], [2, 2]); // a failure took no diagram from the story's one
  }
});

test('a story ended while assets are made asks and sends nothing', async () => {
  for (const how of ['ok', 'fail']) {
    const t = teller();
    await t.begin([page(1, { diagram: diagram(), objects: [lock()] })]);
    t.story.show();
    t.story.end();
    t.paints[0][how]();
    t.stocks[0][how]();
    await flush();
    assert.deepEqual([t.calls.length, t.pageMessages().length, t.logs.length], [0, 0, 0]);
  }
});

// The early script is heard, its assets are made, and only then does the final one arrive.
async function earlyThenFinal(early, final, how = may) {
  const t = teller();
  let hear, finish;
  const begun = t.story.begin({ write: (s, onText) => { hear = onText; return new Promise(r => { finish = r; }); }, material: () => ({ evidence: [], results: null }), pictures: how });
  hear(json(early));
  await flush();
  t.paints[0]?.ok({ boxes: BOXES });
  t.stocks[0]?.ok(padlock);
  await flush();
  finish(ready(readScript(json(final), how).payload));
  await begun;
  t.story.show();
  await flush();
  return t;
}

test('page 1 is kept with a diagram, an object and a sound in it, and nothing is paid for twice', async () => {
  const pages = [page(1, { beats: [{ say: 'one', sound: 'stamp' }, { say: 'two', wait: 'try', sound: 'bell' }], diagram: diagram(), objects: [lock()] }), page(2)];
  const t = await earlyThenFinal(pages, pages);
  assert.deepEqual([t.paints.length, t.stocks.length, t.of(1).length], [1, 1, 1]);
  assert.deepEqual(t.story.snapshot().scenes[1].beats.map(b => b.sound), ['stamp', 'bell']);
  assert.deepEqual(t.of(1)[0].data.script.pages[0].beats.map(b => b.sound), ['stamp', 'bell']);
  assert.deepEqual(t.sent.find(m => m.type === 'story').story.scenes[1].beats.map(b => b.sound), ['stamp', 'bell']);
});

test('a dropped first page keeps its assets to itself, and its diagram counts towards the most', async () => {
  const first = objects => [page(1, { diagram: diagram(), objects }), page(2)];
  const t = await earlyThenFinal(first([lock()]), first([lock({ find: 'open padlock' })]), { most: 1, style: 'auto' });
  assert.deepEqual([t.paints.length, t.stocks.length], [1, 2]);
  assert.equal(t.stocks[1].asked.find, 'open padlock');
  assert.deepEqual(t.story.painted(), {});
  t.stocks[1].ok(padlock);
  await flush();
  assert.deepEqual(t.of(1).at(-1).data.pictures, [offeredLock]);
});

// ---- Keeping ----

const told = async () => {
  const t = teller();
  await t.begin([page(1, { diagram: diagram(), objects: [lock()] }), page(2), page(3)]);
  t.paints[0].ok({ boxes: BOXES });
  t.stocks[0].ok(padlock);
  await flush();
  t.story.show();
  await t.answer(t.of(1)[0], '<p>"checkout-map" "lock"</p>');
  await t.answer(t.of(2)[0], '<p>"lock"</p>');
  await t.answer(t.of(3)[0], '<p>"checkout-map"</p>');
  return t;
};

test('a snapshot has no bytes, and a restored story has them back', async () => {
  const t = await told(), text = JSON.stringify(t.story.snapshot()), saved = JSON.parse(text);
  assert.doesNotMatch(text, /"Buffer"|"held"|"about"/);
  assert.deepEqual(saved.scenes[1].art, { diagram: readDiagram(diagram(), may, new Set()), objects: [lock()] });
  assert.deepEqual(saved.scenes[1].assets, {
    'checkout-map': { kind: 'diagram', shape: 'wide', shows: 'Requests wait their turn.', boxes: BOXES },
    lock: { kind: 'object', shape: 'square', shows: padlock.shows, source: padlock.source },
  });
  const files = { 'p1-checkout-map': PNG, 'p1-lock': PAD };
  assert.deepEqual(Object.fromEntries(Object.entries(t.story.painted()).map(([name, b]) => [name, Buffer.from(b)])), files); // the bytes alone

  const again = teller();
  again.story.restore(saved, files);
  again.story.show();
  await flush();
  assert.deepEqual([again.calls.length, again.paints.length, again.stocks.length], [0, 0, 0]);
  assert.deepEqual(again.pageMessages(), t.pageMessages());
  assert.deepEqual(again.story.painted(), files);
});

test('a lost file redraws the pages that used it, and only that asset is made again', async () => {
  const t = await told(), text = JSON.stringify(t.story.snapshot());
  const lost = teller();
  lost.story.restore(JSON.parse(text), { 'p1-checkout-map': PNG });
  assert.deepEqual(lost.story.snapshot().scenes.map(s => !!s.html), [false, false, false, true]);
  assert.deepEqual(Object.keys(lost.story.snapshot().scenes[1].assets), ['checkout-map']);
  lost.story.show();
  await flush();
  assert.deepEqual([lost.paints.length, lost.stocks.length], [0, 1]);
  assert.deepEqual(lost.pageMessages().map(m => m.scene), ['p3']);
});

test('the saved script has no voice clips in it', async () => {
  const t = teller();
  await t.begin([page(1)]);
  t.story.setVoice({ on: true }, { clip: async () => Buffer.from('spoken bytes'), dispose() {} });
  t.story.show();
  await flush();
  assert.ok(t.sent.some(m => m.type === 'clip' && m.audio));
  assert.doesNotMatch(JSON.stringify(t.story.snapshot()), /"clip"|"Buffer"/);
});

// ---- A story saved by 0.10.0 (recorded from that version) ----

const part10 = (name, means) => ({ name, look: `a ${name}`, ...(means ? { means } : {}) });
const art10 = (kind, parts) => ({ kind, style: 'isometric', shape: kind === 'scene' ? 'wide' : 'square', seeThrough: kind !== 'scene', parts });
const page10 = (n, over) => ({ id: `p${n}`, title: `Page ${n}`, beats: [{ say: `p${n}` }], draw: `drawing ${n}`, uses: [], ...over });
const ARTS = [art10('sheet', [part10('gateway', 'the API'), part10('queue')]), art10('scene', [part10('yard')]), null, art10('cutout', [part10('crate')])];
const SAVED_10 = JSON.stringify({
  script: { title: 'The till', look: '', opening: ['open'], pages: ARTS.map((art, i) => page10(i + 1, art ? { art } : {})), ideas: [] },
  evidence: [], results: null, pins: [], at: { scene: 'cover', beat: 0 },
  scenes: [
    { id: 'cover', title: 'The till', state: 'ready', beats: [{ say: 'open' }] },
    page10(1, { art: ARTS[0], state: 'ready', html: '<p>"gateway"</p>', painted: true }),
    page10(2, { art: ARTS[1], state: 'ready', html: "<p>'yard'</p>", painted: true }),
    page10(3, { state: 'ready', html: '<p>`queue`</p>' }),
    page10(4, { art: ARTS[3] }), // asked for, never painted
  ],
});
const FILES_10 = { p1: Buffer.from('gateway'), p2: Buffer.from('yard') };
const SHEET_10 = { id: 'p1', kind: 'sheet', seeThrough: true, cols: 2, rows: 1, names: ['gateway', 'queue'], bytes: new Uint8Array(FILES_10.p1) };
const SCENE_10 = { id: 'p2', kind: 'scene', seeThrough: false, cols: 1, rows: 1, names: ['yard'], bytes: new Uint8Array(FILES_10.p2) };
const message10 = (scene, html, picture) => ({ type: 'page', scene, html, code: {}, data: {}, pictures: [picture] });

test('a story saved by 0.10.0 opens as it did, and its pictures are offered and never painted again', async () => {
  const t = teller();
  t.story.restore(JSON.parse(SAVED_10), FILES_10);
  t.story.show();
  await flush();
  assert.deepEqual(t.pageMessages(), [message10('p1', '<p>"gateway"</p>', SHEET_10), message10('p2', "<p>'yard'</p>", SCENE_10), message10('p3', '<p>`queue`</p>', SHEET_10)]);
  const offered = [{ name: 'gateway', shows: 'a gateway', kind: 'sheet', shape: 'square' }, { name: 'queue', shows: 'a queue', kind: 'sheet', shape: 'square' }, { name: 'yard', shows: 'a yard', kind: 'scene', shape: 'wide' }];
  const [fourth] = t.of(4); // drawn by pen, with the earlier pictures to hand
  assert.deepEqual(fourth.data.pictures, offered);
  t.story.ask({ question: 'and?', scene: 'p2', beat: 0 });
  assert.equal(t.calls.at(-1).instructions, picturedAside);
  assert.deepEqual(t.calls.at(-1).data.pictures, [offered[2], offered[0], offered[1]]);
  assert.deepEqual([t.paints.length, t.stocks.length], [0, 0]);
  assert.deepEqual(t.story.painted(), FILES_10);
  assert.equal(t.story.snapshot().scenes[1].painted, true);
});

test('a lost picture of a 0.10.0 story leaves its pages to the pen', async () => {
  const t = teller();
  t.story.restore(JSON.parse(SAVED_10), { p2: FILES_10.p2 });
  t.story.show();
  await flush();
  assert.deepEqual(t.pageMessages().map(m => m.scene), ['p2']);
  assert.deepEqual([t.of(1)[0].instructions, t.paints.length, t.stocks.length], [illustrator, 0, 0]);
  assert.deepEqual(t.of(1)[0].data.pictures.map(p => p.name), ['yard']);
  assert.equal(t.story.snapshot().scenes[1].painted, undefined);
});

test('the shelf keeps each file once, reads back those the story has, and takes no path from a name', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-pictures-')), shelf = createShelf(dir), id = '00000000-0000-4000-8000-000000000001';
  fs.writeFileSync(path.join(dir, 'secret.picture'), 'not yours');
  const story = { scenes: [{ id: 'cover' }, { id: 'p1', painted: true }, { id: 'p2', assets: { lock: {}, 'checkout-map': {}, '../../secret': {}, gone: {} } }, { id: 'p3' }, { id: '../x', painted: true }] };
  await shelf.save(id, { made: 1 }, story, { p1: PNG, 'p2-lock': PAD, 'p2-checkout-map': PNG, '../out': PNG, 'p2-../../out': PNG, 'p2-A': PNG, [`p2-${'a'.repeat(32)}`]: PNG });
  await shelf.save(id, { made: 1 }, story, { p1: Buffer.from('other') });
  assert.deepEqual(fs.readdirSync(path.join(dir, id)).sort(), ['about.json', 'p1.picture', 'p2-checkout-map.picture', 'p2-lock.picture', 'story.json']);
  assert.deepEqual(fs.readdirSync(dir).sort(), [id, 'secret.picture']);
  assert.equal(fs.statSync(path.join(dir, id, 'p2-lock.picture')).mode & 0o777, 0o600);
  assert.deepEqual((await shelf.load(id)).painted, { p1: PNG, 'p2-lock': PAD, 'p2-checkout-map': PNG });
  fs.rmSync(dir, { recursive: true, force: true });
});
