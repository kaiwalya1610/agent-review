'use strict';
// Pictures from an image model: what is asked for, what is sent, when it is painted and what is kept.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { writer, artist, aside, illustrator, picturedAside, readScript, readFirstPage, readScriptOrRequest, SPLIT, readAside } = require('../src/story/prompts');
const { STYLES, readArt, picturePrompt, openRouterPicture } = require('../src/story/pictures');
const { createStory } = require('../src/story/session');
const { createShelf } = require('../src/story/saved');

const may = { most: 3, style: 'auto', transparency: 'auto' };
const part = (name, look = `a ${name}`) => ({ name, look });
const picture = (over = {}) => ({ kind: 'sheet', style: 'isometric', why: 'the pen cannot', parts: [part('gateway'), part('queue')], ...over });
const page = (n, over = {}) => ({ title: `Page ${n}`, beats: [{ say: `p${n}` }], draw: `drawing ${n}`, uses: [], ...over });
const json = pages => JSON.stringify({ title: 'The till', opening: ['open'], pages });

// ---- Reading the request ----

test('a request is read, or refused, and names are unique in the story', () => {
  const taken = new Set();
  assert.equal(readArt(picture({ why: ' ' }), may, taken), null);
  assert.equal(readArt(picture({ kind: 'photo' }), may, taken), null);
  assert.equal(taken.size, 0);
  assert.deepEqual(readArt(picture({ parts: [part('The Gate Way!'), part('queue')] }), may, taken).parts.map(p => p.name), ['the-gate-way', 'queue']);
  const one = readArt(picture({ parts: [part('queue'), part('till')] }), may, taken);
  assert.deepEqual([one.kind, one.parts.map(p => p.name)], ['cutout', ['till']]); // the duplicate is dropped
  assert.equal(readArt(picture(), { ...may, transparency: 'opaque' }, new Set()).seeThrough, false);
  assert.equal(readArt(picture(), { ...may, style: 'comic' }, new Set()).style, 'comic');
});

test('a diagram is left to the pen: an image model paints a decision tree with leaves on it', () => {
  // As a writer once asked for it. It came back as three saplings in a crate.
  const asked = [part('shopper', 'a hand holding a simple smartphone'), part('trees', 'three neat little branching decision trees arranged inside a small wooden sorting crate, ink and light wash')];
  assert.deepEqual(readArt(picture({ parts: asked }), may, new Set()).parts.map(p => p.name), ['shopper']);
  for (const look of ['a random forest', 'a small flow chart on a card', 'a neural network', 'a bar chart', 'a flowchart']) assert.equal(readArt(picture({ parts: [part('x', look)] }), may, new Set()), null, look);
  for (const look of ['an oak tree beside a gate', 'a wooden marble run whose gates send each marble left or right']) assert.ok(readArt(picture({ parts: [part('x', look)] }), may, new Set()), look);
});

test('the painter is told what the picture is for: the story, the page, the idea and what each object stands for', async () => {
  const raw = picture({ idea: 'A request waits its turn.', parts: [{ ...part('gateway', 'a stone gate'), means: 'the API gateway' }, part('queue', 'three carts')] });
  const art = readArt(raw, may, new Set());
  assert.deepEqual([art.idea, art.parts], ['A request waits its turn.', [{ name: 'gateway', look: 'a stone gate', means: 'the API gateway' }, part('queue', 'three carts')]]);
  const told = picturePrompt({ ...art, about: { story: 'The till', page: 'Who goes first?', said: 'Watch the gate.', look: 'Blue is waiting.' } }, false);
  const order = ['The till', 'Who goes first?', 'Watch the gate.', 'A request waits its turn.', 'Blue is waiting.', 'a stone gate', 'stands for the API gateway'].map(x => told.indexOf(x));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `${order}`);
  assert.doesNotMatch(picturePrompt(art, false), /undefined|The till/); // a picture asked for without them

  const t = teller();
  await t.begin([page(1, { picture: raw })]);
  assert.deepEqual(t.paints[0].art.about, { story: 'The till', page: 'Page 1', said: 'p1', look: '' });
  assert.equal('about' in t.story.snapshot().scenes[1].art, false);
});

test('a sheet is described without words that make a model draw panels', () => {
  const told = picturePrompt(readArt(picture({ parts: [part('a'), part('b'), part('c')] }), may, new Set()), false);
  assert.doesNotMatch(told, /\b(grid|cells?|columns?|rows?)\b/i);
  assert.match(told, /- top left: a a\n- top right: a b\n- bottom left: a c\n- bottom right: nothing/);
});

test('pictures are read only when switched on, in page order, up to the cap', () => {
  const pages = [page(1, { beats: [], picture: picture({ parts: [part('till')] }) }), page(2, { picture: picture({ parts: [part('till')] }) }), page(3), page(4, { picture: picture() }), page(5, { picture: picture({ parts: [part('late')] }) })];
  const read = readScript(json(pages), { ...may, most: 2 }).payload.pages;
  assert.deepEqual(read.map(p => p.art?.parts.map(x => x.name)), [['till'], undefined, ['gateway', 'queue'], undefined]);
  assert.equal('art' in read[1], false);
  assert.ok(readScript(json(pages)).payload.pages.every(p => !('art' in p)));
  assert.ok(readScriptOrRequest(json(pages), may).payload.pages[0].art);
  assert.ok(readFirstPage(json([page(1, { picture: picture() })]), may).pages[0].art);
});

test('the writer is told about pictures only when there can be some', () => {
  for (const again of [true, false]) {
    assert.equal(writer(again, null), writer(again));
    assert.doesNotMatch(writer(again), /picture":|image model/);
  }
  const on = writer(false, may);
  assert.match(on, /\nPictures\nAn image model can paint up to 3 pictures /);
  assert.match(on, /"uses":\["e1","d1"\],"picture":\{\.\.\.\}\}\],"ideas"/);
  assert.match(on, /"picture" is optional and rare\./);
  for (const [id, s] of Object.entries(STYLES)) assert.ok(on.includes(`${id} (${s.hint})`));
  const forced = writer(false, { ...may, most: 1, style: 'comic' });
  assert.match(forced, /up to 1 picture for/);
  assert.doesNotMatch(forced, /"style" is one of/);
  assert.ok(illustrator.startsWith(`${artist}\n\nPainted pictures\n`));
  assert.ok(picturedAside.startsWith(`${aside}\n\nPainted pictures\n`));
});

// ---- Painting ----

test('only a model that can leave the background out hears the word transparent', () => {
  const art = readArt(picture(), may, new Set());
  assert.doesNotMatch(picturePrompt(art, false), /transparent/i);
  assert.match(picturePrompt(art, true), /transparent/);
});

test('the request has only what the model takes, no secrets, and errors say whether to try again', async t => {
  const real = global.fetch, sent = [];
  t.after(() => { global.fetch = real; });
  const png = Buffer.from('89504e470d0a', 'hex');
  let reply = () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
  global.fetch = async (url, o) => { sent.push(JSON.parse(o.body)); return reply(); };
  const key = `sk-or-v1-${'a1'.repeat(32)}`, art = readArt(picture({ parts: [part('till', `a till with ${key} on it`)] }), may, new Set());
  const models = [{ id: 'can', seeThrough: true, ratios: ['1:1'], formats: ['png'], sizes: ['1K', '2K', '4K'] }, { id: 'cannot', seeThrough: false, ratios: ['4:3'], formats: [], sizes: ['1K'] }];
  const send = (model, transparency = 'auto') => openRouterPicture(art, { apiKey: 'k', model, models, transparency }, new AbortController().signal);

  assert.deepEqual(await send('can'), png);
  await send('cannot');
  await send('unlisted');
  await send('can', 'cutout');
  assert.deepEqual(sent.map(({ model, prompt, ...rest }) => rest), [
    { aspect_ratio: '1:1', resolution: '2K', background: 'transparent', output_format: 'png' }, { aspect_ratio: '4:3' }, { aspect_ratio: '1:1' }, { aspect_ratio: '1:1', resolution: '2K' }]);
  assert.ok(sent.every(b => !b.prompt.includes(key) && b.prompt.includes('[REDACTED_KEY]')));
  const look = v => readArt(picture({ parts: [part('note', v)] }), may, new Set());
  await openRouterPicture(look('a note saying api_key=abc123def456ghi.'), { apiKey: 'k', model: 'can', models }, new AbortController().signal);
  assert.match(sent.at(-1).prompt, /api_key=\[REDACTED\]\./);
  assert.doesNotMatch(look(`${'x'.repeat(385)} ${key}`).parts[0].look, /sk-or/); // cut short after, not before

  reply = () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('sorry').toString('base64') }] }));
  await assert.rejects(send('can'), /no picture/);
  for (const [status, metadata, final] of [[402, undefined, true], [500, undefined, false], [402, { limit_source: 'openrouter_in_flight_budget' }, false]]) {
    reply = () => new Response(JSON.stringify({ error: { message: 'no', metadata } }), { status });
    await assert.rejects(send('can'), e => e.final === final);
  }
});

// ---- Telling ----

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
const ready = payload => ({ status: 'ready', payload });
const PNG = Buffer.from('painted bytes');
// Every AI call and every picture waits until the test answers it.
function teller() {
  const calls = [], paints = [], sent = [], logs = [];
  const story = createStory({
    question: 'why?', log: m => logs.push(m), send: m => sent.push(m),
    ask: req => new Promise(resolve => calls.push({ ...req, answer: resolve })),
    paint: art => new Promise((resolve, reject) => paints.push({ art, ok: () => resolve(PNG), fail: () => reject(new Error('no paint')) })),
  });
  const pages = () => calls.filter(c => c.instructions === artist || c.instructions === illustrator);
  const pageMessages = () => sent.filter(m => m.type === 'page');
  const answer = async (c, html = '<p>drawn</p>') => { c.answer(ready(html)); await flush(); };
  // Turning the voice off is what starts the drawing before the story is shown.
  const begin = async pages => {
    await story.begin({ write: async () => ready(readScript(json(pages), may).payload), material: () => ({ evidence: [], results: null }), pictures: may });
    story.setVoice({ on: false });
  };
  return { story, calls, paints, sent, logs, pages, pageMessages, answer, begin };
}
const offered = [{ name: 'gateway', shows: 'a gateway', kind: 'sheet', shape: 'square' }, { name: 'queue', shows: 'a queue', kind: 'sheet', shape: 'square' }];

test('a picture is painted before its page is drawn, offered to later pages and answers, and sent where it is named', async () => {
  const t = teller();
  await t.begin([page(1, { picture: picture({ shape: 'wide' }) }), page(2)]);
  assert.deepEqual([t.paints.length, t.calls.length], [1, 1]); // page 2 has no picture and does not wait
  assert.equal(t.calls[0].instructions, artist);
  t.paints[0].ok();
  await flush();
  const first = t.pages()[1];
  assert.equal(first.instructions, illustrator);
  assert.deepEqual(first.data.pictures, offered);
  assert.doesNotMatch(JSON.stringify(first.data.script), /"art"|bytes/);
  t.story.show();
  await t.answer(first, '<script>pen.image("queue", 1, 2, 3, 4)</script>');
  await t.answer(t.pages()[0], '<p>the queue, unquoted</p>');
  const [with1, without] = t.pageMessages();
  assert.deepEqual(with1.pictures, [{ id: 'p1', kind: 'sheet', seeThrough: true, cols: 2, rows: 1, names: ['gateway', 'queue'], bytes: new Uint8Array(PNG) }]);
  assert.equal('pictures' in without, false);

  t.story.ask({ question: 'and?', scene: 'p2', beat: 0 });
  const asked = t.calls.at(-1);
  assert.equal(asked.instructions, picturedAside);
  assert.deepEqual(asked.data.pictures, offered);
  asked.answer(ready(readAside(`{"title":"a","beats":[{"say":"b"}]}\n${SPLIT}\n<p>'gateway'</p>`).payload));
  await flush();
  assert.equal(t.pageMessages().at(-1).pictures[0].id, 'p1');

  // A mend and a redraw use the picture they have.
  t.story.broke('p1', 'boom');
  assert.equal(t.pages().at(-1).instructions, illustrator);
  await t.answer(t.pages().at(-1));
  t.story.redraw('p1');
  assert.equal(t.paints.length, 1);
  assert.deepEqual(t.pages().at(-1).data.pictures, offered);
});

test('a later page is offered an earlier picture, its own first', async () => {
  const t = teller();
  await t.begin([page(1, { picture: picture() }), page(2, { picture: picture({ kind: 'scene', parts: [part('yard')] }) }), page(3), page(4), page(5), page(6)]);
  assert.equal(t.paints.length, 1); // one at a time
  t.paints[0].ok();
  await flush();
  t.paints[1].ok();
  await flush();
  const of = n => t.pages().find(c => c.data.page === n).data.pictures;
  assert.deepEqual(of(2), [{ name: 'yard', shows: 'a yard', kind: 'scene', shape: 'wide' }, ...offered]);
  t.story.at('p1', 0);
  assert.equal(of(6).length, 3);
});

test('a page whose brief names a piece of another page waits for that picture, which is painted once', async () => {
  const t = teller();
  await t.begin([page(1, { picture: picture() }), page(2, { draw: 'the Queue again, now full' }), page(3)]);
  const drawn = () => t.pages().map(c => c.data.page);
  assert.deepEqual([t.paints.length, drawn()], [1, [3]]);
  t.paints[0].ok();
  await flush();
  assert.deepEqual([t.paints.length, drawn().sort()], [1, [1, 2, 3]]);
  assert.deepEqual(t.pages().find(c => c.data.page === 2).data.pictures, offered);
});

test('a picture painted for a page that was dropped counts towards the most a story may have', async () => {
  const t = teller(), one = { ...may, most: 1 }, script = look => json([page(1, { picture: picture({ parts: [part('gateway', look)] }) }), page(2)]);
  let hear, finish;
  const begun = t.story.begin({ write: (s, onText) => { hear = onText; return new Promise(r => { finish = r; }); }, material: () => ({ evidence: [], results: null }), pictures: one });
  hear(script('a gateway'));
  await flush();
  finish(ready(readScript(script('another gateway'), one).payload));
  await begun;
  t.story.show();
  t.paints[0].ok();
  await flush();
  assert.equal(t.paints.length, 1);
  assert.equal(t.pages().find(c => c.data.page === 1).instructions, artist);
});

test('a picture that fails gives the call of a story without pictures', async () => {
  const t = teller();
  await t.begin([page(1, { picture: picture() })]);
  t.paints[0].fail();
  await flush();
  assert.equal(t.calls[0].instructions, artist);
  assert.deepEqual(Object.keys(t.calls[0].data), ['script', 'page', 'code']);
  assert.match(t.logs[0], /no paint/);
  t.story.show();
  await t.answer(t.calls[0], '<p>"gateway"</p>');
  assert.equal('pictures' in t.pageMessages()[0], false);
});

test('a story ended while painting asks and sends nothing', async () => {
  for (const how of ['ok', 'fail']) {
    const t = teller();
    await t.begin([page(1, { picture: picture() })]);
    t.story.show();
    t.story.end();
    t.paints[0][how]();
    await flush();
    assert.deepEqual([t.calls.length, t.pageMessages().length, t.logs.length], [0, 0, 0]);
  }
});

test('the early first page paints once, and again only when the final script asks for something else', async () => {
  for (const [look, paints] of [['a gateway', 1], ['another gateway', 2]]) {
    const t = teller(), first = over => json([page(1, { picture: picture({ parts: [part('gateway', over)] }) }), page(2)]);
    let hear, finish;
    const begun = t.story.begin({ write: (s, onText) => { hear = onText; return new Promise(r => { finish = r; }); }, material: () => ({ evidence: [], results: null }), pictures: may });
    hear(first('a gateway'));
    finish(ready(readScript(first(look), may).payload));
    await begun;
    t.story.show();
    for (let i = 0; i < paints; i++) { t.paints[i].ok(); await flush(); }
    assert.equal(t.paints.length, paints);
    assert.equal(t.pages().filter(c => c.data.page === 1).length, 1); // the dropped page is never drawn
  }
});

// ---- Keeping ----

test('a snapshot has no bytes, and a restored story has them back or draws the page again', async () => {
  const t = teller();
  await t.begin([page(1, { picture: picture() }), page(2)]);
  t.paints[0].ok();
  await flush();
  t.story.show();
  for (const c of t.pages()) await t.answer(c, '<p>"gateway"</p>');
  const text = JSON.stringify(t.story.snapshot()), saved = JSON.parse(text);
  assert.doesNotMatch(text, /"picture"|"Buffer"/);
  assert.equal(saved.scenes[1].painted, true);
  assert.ok(saved.scenes[1].art);
  assert.deepEqual(t.story.painted(), { p1: PNG });

  const again = teller();
  again.story.restore(JSON.parse(text), { p1: PNG });
  again.story.show();
  assert.deepEqual([again.calls.length, again.paints.length], [0, 0]);
  assert.equal(again.pageMessages()[0].pictures[0].id, 'p1');
  assert.deepEqual(again.story.painted(), { p1: PNG });

  const lost = teller();
  lost.story.restore(JSON.parse(text));
  assert.equal(lost.story.snapshot().scenes[1].painted, undefined);
  lost.story.show();
  await flush();
  assert.equal(lost.paints.length, 1);
  assert.deepEqual(lost.pageMessages(), []); // page 2 used it too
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

test('the shelf keeps each picture once and reads back those the story has', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-pictures-')), shelf = createShelf(dir), id = '00000000-0000-4000-8000-000000000001';
  const story = { scenes: [{ id: 'cover' }, { id: 'p1', painted: true }, { id: 'p2', painted: true }, { id: 'p3' }] };
  await shelf.save(id, { made: 1 }, story, { p1: PNG, '../out': PNG });
  await shelf.save(id, { made: 1 }, story, { p1: Buffer.from('other') });
  assert.deepEqual(fs.readdirSync(path.join(dir, id)).sort(), ['about.json', 'p1.picture', 'story.json']);
  assert.equal(fs.existsSync(path.join(dir, 'out.picture')), false);
  assert.equal(fs.statSync(path.join(dir, id, 'p1.picture')).mode & 0o777, 0o600);
  assert.deepEqual((await shelf.load(id)).painted, { p1: PNG });
  fs.rmSync(dir, { recursive: true, force: true });
});
