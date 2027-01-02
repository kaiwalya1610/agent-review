'use strict';
// Openverse: what is searched, picked, fetched and kept. The service is a fake fetch; nothing here goes out.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { createStock, register } = require('../src/story/openverse');

const DAY = 86400000;
const sha = text => crypto.createHash('sha1').update(text).digest('hex');

// A PNG header of the given size; tag tells pictures apart.
function png(w = 600, h = 600, tag = '') {
  const b = Buffer.alloc(40);
  b.write('89504e470d0a1a0a0000000d49484452', 'hex');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  b.write(tag, 24, 'latin1');
  return b;
}
const tagOf = b => b.toString('latin1', 24, 40).replace(/\0+$/, '');
const result = (id, over = {}) => ({ id, title: `Title ${id}`, foreign_landing_url: `https://example.org/${id}`, license: 'cc0', license_version: '1.0', category: null, unstable__sensitivity: [], ...over });

// routes: search, thumb(id, full), token, register. Each returns a body, a status number or throws.
function openverse(t, routes = {}) {
  const calls = [];
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'openverse-')), 'stock');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url), thumb = u.pathname.match(/^\/v1\/images\/([^/]+)\/thumb\/$/);
    const call = { url: u, ...options, kind: thumb ? (u.search ? 'full' : 'thumb') : u.pathname === '/v1/images/' ? 'search' : u.pathname.split('/').at(-2), id: thumb?.[1] };
    calls.push(call);
    options.signal.throwIfAborted();
    const route = { search: () => ({ results: [result('a'), result('b')] }), thumb: id => png(600, 600, id), full: id => png(1200, 600, `full ${id}`), ...routes }[call.kind];
    const body = await route(call.id, call);
    options.signal.throwIfAborted();
    if (typeof body === 'number') return new Response('no', { status: body });
    return new Response(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body), { status: call.kind === 'register' ? 201 : 200 });
  });
  const picks = [];
  const choose = async (pictures, want, signal) => { picks.push({ pictures, want, signal }); return { index: 0, shows: `a ${want.shows}` }; };
  const stock = createStock(dir, async () => routes.key ?? null);
  const none = new AbortController().signal;
  const find = (find = 'padlock', shows = 'one closed padlock', chooser = choose, signal = none) => stock.find({ find, shows }, chooser, signal);
  return {
    calls, picks, dir, stock, find, choose,
    kinds: () => calls.map(c => c.kind),
    clear: () => { calls.length = 0; picks.length = 0; },
    entry: (words = 'padlock') => JSON.parse(fs.readFileSync(path.join(dir, `${sha(words)}.json`), 'utf8')),
  };
}
const later = (t, ms) => { const now = Date.now(); t.mock.method(Date, 'now', () => now + ms); };

// ---- Search, pick, fetch ----

test('one search for public-domain pictures: illustrations first, sensitive ones dropped, six looked at', async t => {
  const results = [result('p1'), result('i1', { category: 'illustration' }), result('bad', { unstable__sensitivity: ['sensitive_text'] }), result('p2', { category: 'photograph' }),
    result('i2', { category: 'illustration' }), result('p3'), result('p4'), result('p5')];
  const o = openverse(t, { search: () => ({ results }) }), signal = new AbortController().signal;
  const picture = await o.find('  Pad   Lock ', 'One closed padlock', o.choose, signal);

  const search = o.calls[0].url;
  assert.equal(search.origin + search.pathname, 'https://api.openverse.org/v1/images/');
  assert.deepEqual(Object.fromEntries(search.searchParams), { q: 'pad lock', license: 'cc0,pdm', page_size: '20' });
  assert.deepEqual(o.picks[0].pictures.map(tagOf), ['i1', 'i2', 'p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(o.picks[0].want, { find: '  Pad   Lock ', shows: 'One closed padlock' });
  assert.equal(o.picks[0].signal, signal);
  assert.equal(tagOf(picture), 'full i1');
  assert.equal(o.calls.at(-1).url.href, 'https://api.openverse.org/v1/images/i1/thumb/?full_size=true&compressed=false');
  assert.equal(picture.shape, 'wide');
  assert.equal(picture.shows, 'a One closed padlock');
  assert.deepEqual(picture.source, { title: 'Title i1', url: 'https://example.org/i1', licence: 'CC0 1.0' });
});

test('only api.openverse.org is contacted, no redirect is followed, and an id cannot leave its place in the address', async t => {
  const o = openverse(t, { search: () => ({ results: [result('../../x')] }) });
  await o.find();
  assert.ok(o.calls.every(c => c.url.host === 'api.openverse.org' && c.url.protocol === 'https:' && c.redirect === 'error'));
  assert.equal(o.calls[1].url.pathname, '/v1/images/..%2F..%2Fx/thumb/');
});

test('the shape is read from the header of a PNG, JPEG or WebP', async t => {
  const jpeg = (w, h) => {
    const exif = Buffer.from('ffe1000dffc00011080001000100ff', 'hex'); // a thumbnail's frame header inside EXIF must not count
    const frame = Buffer.from('ffc2001108000000000301220002110103110100', 'hex');
    frame.writeUInt16BE(h, 5);
    frame.writeUInt16BE(w, 7);
    return Buffer.concat([Buffer.from('ffd8', 'hex'), exif, frame, Buffer.alloc(16)]);
  };
  const webp = (chunk, fill) => {
    const b = Buffer.alloc(40);
    b.write('RIFF', 0);
    b.write('WEBP', 8);
    b.write(chunk, 12);
    fill(b);
    return b;
  };
  const cases = [
    [png(126, 100), 'wide'], [png(125, 100), 'square'], [png(80, 100), 'square'], [png(79, 100), 'tall'],
    [jpeg(900, 300), 'wide'], [jpeg(300, 900), 'tall'],
    [webp('VP8 ', b => { b.writeUInt16LE(900, 26); b.writeUInt16LE(300, 28); }), 'wide'],
    [webp('VP8L', b => b.writeUInt32LE((299 | 899 << 14) >>> 0, 21)), 'tall'],
    [webp('VP8X', b => { b.writeUIntLE(899, 24, 3); b.writeUIntLE(299, 27, 3); }), 'wide'],
    [png().subarray(0, 10), 'square'], [Buffer.from('ffd8ffe0', 'hex'), 'square'],
  ];
  let bytes;
  const o = openverse(t, { full: () => bytes });
  for (const [i, [picture, shape]] of cases.entries()) {
    bytes = picture;
    assert.equal((await o.find(`case ${i}`)).shape, shape, `case ${i}`);
  }
});

test('a thumbnail that cannot be loaded or is no picture is skipped, and the choice counts the ones that were shown', async t => {
  const results = ['gone', 'svg', 'huge', 'b', 'c'].map(id => result(id));
  const bad = { gone: 404, svg: '<svg/>', huge: Buffer.concat([png(), Buffer.alloc(20_000_000)]) };
  const o = openverse(t, { search: () => ({ results }), thumb: id => bad[id] ?? png(600, 600, id) });
  const picture = await o.find('padlock', 'x', async pictures => { assert.deepEqual(pictures.map(tagOf), ['b', 'c']); return { index: 1, shows: 'c' }; });
  assert.equal(tagOf(picture), 'full c');
  assert.equal(picture.source.title, 'Title c');
});

test('when no thumbnail loads it throws, says it is the limit when it is, and keeps no choice', async t => {
  let status = 500;
  const o = openverse(t, { thumb: () => status });
  await assert.rejects(o.find(), { message: 'Openverse: HTTP 500', limit: false });
  status = 429;
  await assert.rejects(o.find(), { message: 'Openverse: HTTP 429', limit: true });
  assert.equal(o.picks.length, 0);
  assert.deepEqual(o.entry().picks, {});
});

test('the thumbnail stands in when the full size cannot be had', async t => {
  let full;
  const o = openverse(t, { full: () => { if (full instanceof Error) throw full; return full; } });
  for (const [i, bad] of [500, '<svg/>', new TypeError('fetch failed')].entries()) {
    full = bad;
    const picture = await o.find(`lock ${i}`);
    assert.deepEqual([tagOf(picture), picture.shape], ['a', 'square']);
  }
});

// ---- Saved copies ----

test('the same words and the same thing cost nothing the second time', async t => {
  const o = openverse(t);
  const first = await o.find('Pad Lock', 'One  Closed padlock');
  o.clear();
  const again = await o.find('pad   lock', 'one closed padlock');
  assert.deepEqual([o.calls.length, o.picks.length], [0, 0]);
  assert.ok(again.equals(first));
  assert.deepEqual([again.shape, again.shows, again.source], [first.shape, first.shows, first.source]);
});

test('the same words for another thing pick again from the same candidates, without a search', async t => {
  const o = openverse(t);
  await o.find();
  o.clear();
  await o.find('padlock', 'a broken padlock', async () => ({ index: 1, shows: 'broken' }));
  assert.deepEqual(o.kinds(), ['thumb', 'thumb', 'full']);
  o.clear();
  assert.equal((await o.find()).shows, 'a one closed padlock');
  assert.equal((await o.find('padlock', 'a broken padlock')).shows, 'broken');
  assert.equal(o.calls.length, 0);
});

test('"nothing fits" is kept for 30 days, then searched afresh', async t => {
  const o = openverse(t), nothing = async () => null;
  assert.equal(await o.find('padlock', 'x', nothing), null);
  o.clear();
  later(t, 29 * DAY);
  assert.equal(await o.find('padlock', 'x'), null);
  assert.deepEqual([o.calls.length, o.picks.length], [0, 0]);
  later(t, 2 * DAY);
  assert.ok(await o.find('padlock', 'x'));
  assert.deepEqual(o.kinds(), ['search', 'thumb', 'thumb', 'full']);
});

test('a picture that was found is kept whatever its age, also when the candidates are searched again', async t => {
  const o = openverse(t);
  await o.find();
  later(t, 400 * DAY);
  o.clear();
  assert.ok(await o.find());
  assert.equal(o.calls.length, 0);
  await o.find('padlock', 'another');
  assert.deepEqual(o.kinds(), ['search', 'thumb', 'thumb', 'full']);
  o.clear();
  assert.ok(await o.find());
  assert.equal(o.calls.length, 0);
});

test('no results is kept as it is: nothing to pick from, no second search', async t => {
  const o = openverse(t, { search: () => ({ results: [] }) });
  assert.equal(await o.find(), null);
  assert.equal(await o.find(), null);
  assert.deepEqual([o.kinds(), o.picks.length], [['search'], 0]);
});

test('an error or a limit is never kept, and every message says it came from Openverse', async t => {
  const answers = [429, new TypeError('fetch failed'), '<html>', { results: [result('a')] }];
  const o = openverse(t, { search: () => { const next = answers.shift(); if (next instanceof Error) throw next; return next; } });
  await assert.rejects(o.find(), { message: 'Openverse: HTTP 429', limit: true });
  await assert.rejects(o.find(), { message: 'Openverse: fetch failed', limit: false });
  await assert.rejects(o.find(), { message: /^Openverse: /, limit: false });
  assert.ok(await o.find());
});

test('when choosing fails the error comes through, no choice is kept and the search is not paid again', async t => {
  const o = openverse(t), broke = new Error('OpenRouter: HTTP 500');
  await assert.rejects(o.find('padlock', 'x', async () => { throw broke; }), e => e === broke);
  assert.deepEqual(o.entry().picks, {});
  o.clear();
  assert.ok(await o.find('padlock', 'x'));
  assert.deepEqual(o.kinds(), ['thumb', 'thumb', 'full']);
});

test('an entry or a picture file that cannot be read is fetched again', async t => {
  const o = openverse(t);
  await o.find();
  fs.rmSync(path.join(o.dir, `${sha('padlock')}-${sha('one closed padlock')}.picture`));
  o.clear();
  assert.ok(await o.find());
  assert.deepEqual(o.kinds(), ['thumb', 'thumb', 'full']);
  fs.writeFileSync(path.join(o.dir, `${sha('padlock')}.json`), '{"made":');
  o.clear();
  assert.ok(await o.find());
  assert.deepEqual(o.kinds(), ['search', 'thumb', 'thumb', 'full']);
});

test('a picture is still given when it cannot be saved', async t => {
  const o = openverse(t);
  fs.writeFileSync(o.dir, 'a file where the folder should be');
  assert.ok(await o.find());
});

test('files are named by hashes, readable only by their owner, with nothing half written left', async t => {
  const o = openverse(t);
  await o.find();
  const names = fs.readdirSync(o.dir).sort();
  assert.deepEqual(names, [`${sha('padlock')}-${sha('one closed padlock')}.picture`, `${sha('padlock')}.json`].sort());
  if (process.platform !== 'win32') for (const name of names) assert.equal(fs.statSync(path.join(o.dir, name)).mode & 0o777, 0o600);
});

test('lookups at the same time share one search and keep both choices', async t => {
  const o = openverse(t);
  const other = createStock(o.dir, async () => null);
  await Promise.all([o.find('padlock', 'closed'), o.find('padlock', 'open')]);
  assert.equal(o.kinds().filter(k => k === 'search').length, 1);
  assert.equal(Object.keys(o.entry().picks).length, 2);
  // A second window on the same folder can lose a choice, never spoil the entry.
  await Promise.all([o.find('padlock', 'red'), other.find({ find: 'padlock', shows: 'blue' }, o.choose, new AbortController().signal)]);
  assert.ok(o.entry().candidates.length);
  assert.ok(fs.readdirSync(o.dir).every(name => !name.endsWith('.new')));
});

test('a failed lookup does not block the next one', async t => {
  const o = openverse(t);
  const [first, second] = await Promise.allSettled([o.find('padlock', 'x', async () => { throw new Error('no'); }), o.find('padlock', 'y')]);
  assert.deepEqual([first.status, second.status], ['rejected', 'fulfilled']);
});

test('above 300 entries the oldest goes, with its pictures', async t => {
  const o = openverse(t);
  fs.mkdirSync(o.dir, { recursive: true });
  for (let i = 0; i < 300; i++) {
    const file = path.join(o.dir, `${sha(`old ${i}`)}.json`);
    fs.writeFileSync(file, '{}');
    fs.utimesSync(file, 1000 + i, 1000 + i);
  }
  const picture = i => path.join(o.dir, `${sha(`old ${i}`)}-${sha('x')}.picture`);
  fs.writeFileSync(picture(0), 'x');
  fs.writeFileSync(picture(1), 'x');
  await o.find();
  const names = fs.readdirSync(o.dir);
  assert.equal(names.filter(n => n.endsWith('.json')).length, 300);
  assert.equal(fs.existsSync(path.join(o.dir, `${sha('old 0')}.json`)), false);
  assert.deepEqual([fs.existsSync(picture(0)), fs.existsSync(picture(1))], [false, true]);
  assert.ok(o.entry());
});

// ---- Stopping and time ----

test('a stop is a stop: not a skipped thumbnail, not a fallback, and nothing is kept', async t => {
  for (const at of ['search', 'thumb', 'full']) {
    const stop = new AbortController();
    const o = openverse(t, { [at]: () => { stop.abort(); return at === 'search' ? { results: [result('a')] } : png(); } });
    await assert.rejects(o.find('padlock', 'x', o.choose, stop.signal), { name: 'AbortError' }, at);
    assert.equal(o.picks.length, at === 'full' ? 1 : 0, at);
    if (at !== 'search') assert.deepEqual(o.entry().picks, {}, at);
    t.mock.restoreAll();
  }
});

test('every request has a time limit: 15 seconds, 30 for the full size', async t => {
  const limits = new Map(), real = AbortSignal.timeout;
  const o = openverse(t, { token: () => ({ access_token: 'T', expires_in: 3600 }), key: { id: 'i', secret: 's' } });
  t.mock.method(AbortSignal, 'timeout', ms => { limits.set(o.calls.length, ms); return real.call(AbortSignal, ms); });
  await o.find();
  assert.deepEqual(o.kinds(), ['token', 'search', 'thumb', 'thumb', 'full']);
  assert.deepEqual([...limits.values()], [15000, 15000, 15000, 15000, 30000]);
});

// ---- Key ----

const key = { id: 'my-id', secret: 'my-secret' };
const auth = c => c.headers?.authorization;

test('with a key one token is fetched, form encoded, and used until shortly before it expires', async t => {
  let n = 0;
  const o = openverse(t, { key, token: () => ({ access_token: `T${++n}`, expires_in: 3600 }) });
  await o.find();
  const [asked, ...rest] = o.calls;
  assert.deepEqual([asked.method, asked.url.href], ['POST', 'https://api.openverse.org/v1/auth_tokens/token/']);
  assert.ok(asked.body instanceof URLSearchParams);
  assert.deepEqual(Object.fromEntries(asked.body), { client_id: 'my-id', client_secret: 'my-secret', grant_type: 'client_credentials' });
  assert.ok(rest.every(c => auth(c) === 'Bearer T1'));
  later(t, 3500 * 1000);
  o.clear();
  await o.find('key');
  assert.equal(o.kinds().includes('token'), false);
  later(t, 60 * 1000);
  o.clear();
  await o.find('bell');
  assert.deepEqual(o.kinds().filter(k => k === 'token'), ['token']);
  assert.equal(auth(o.calls.at(-1)), 'Bearer T2');
});

test('a new key gets a new token', async t => {
  const routes = { key, token: (_, c) => ({ access_token: c.body.get('client_id'), expires_in: 3600 }) };
  const o = openverse(t, routes);
  await o.find();
  routes.key = { id: 'other', secret: 's' };
  await o.find('bell');
  assert.equal(auth(o.calls.at(-1)), 'Bearer other');
});

test('without a key, or when a token cannot be had, the search goes on without one', async t => {
  const plain = openverse(t);
  await plain.find();
  assert.ok(plain.calls.every(c => c.kind !== 'token' && !auth(c)));
  t.mock.restoreAll();

  const refused = openverse(t, { key, token: () => 500 });
  assert.ok(await refused.find());
  assert.ok(refused.calls.filter(c => c.kind !== 'token').every(c => !auth(c)));
  t.mock.restoreAll();

  const o = openverse(t);
  const stock = createStock(o.dir, async () => { throw new Error('secret store locked'); });
  assert.ok(await stock.find({ find: 'padlock', shows: 'x' }, o.choose, new AbortController().signal));
});

test('a token that is turned down is dropped and the request is made without it', async t => {
  const o = openverse(t, { key, token: () => ({ access_token: 'stale', expires_in: 3600 }), search: (_, c) => (auth(c) ? 401 : { results: [result('a')] }) });
  assert.ok(await o.find());
  assert.deepEqual(o.calls.slice(0, 3).map(c => [c.kind, auth(c)]), [['token', undefined], ['search', 'Bearer stale'], ['search', undefined]]);
});

test('registering sends a random app name, a general description and the email, and nothing else', async t => {
  const o = openverse(t, { register: () => ({ name: 'n', client_id: 'cid', client_secret: 'cs' }) });
  assert.deepEqual(await register('me@example.org'), { id: 'cid', secret: 'cs' });
  await register('me@example.org');
  const [one, two] = o.calls.map(c => JSON.parse(c.body));
  assert.equal(o.calls[0].url.href, 'https://api.openverse.org/v1/auth_tokens/register/');
  assert.deepEqual([o.calls[0].method, o.calls[0].headers], ['POST', { 'content-type': 'application/json' }]);
  assert.deepEqual(Object.keys(one), ['name', 'description', 'email']);
  assert.match(one.name, /^Vetted [0-9a-f]{8}$/);
  assert.notEqual(one.name, two.name);
  assert.deepEqual([one.description, one.email], ['Finds public-domain pictures to illustrate explanations.', 'me@example.org']);
});

test('a registration that is refused says so', async t => {
  openverse(t, { register: () => 429 });
  await assert.rejects(register('me@example.org'), { message: 'Openverse: HTTP 429', limit: true });
});

test('"nothing fits" among the thumbnails that did load is kept, so a broken one is not paid for again', async t => {
  const o = openverse(t, { thumb: id => (id === 'a' ? 404 : png()) }), nothing = async () => null;
  assert.equal(await o.find('padlock', 'x', nothing), null);
  o.clear();
  assert.equal(await o.find('padlock', 'x'), null);
  assert.deepEqual([o.calls.length, o.picks.length], [0, 0]);
});

test('"nothing fits" is not kept when some could not be seen for now: a limit, a server error or no connection', async t => {
  for (const fail of [() => 429, () => 503, () => { throw new Error('offline'); }]) {
    let down = true;
    const o = openverse(t, { thumb: id => (down && id === 'b' ? fail() : png(600, 600, id)) });
    assert.equal(await o.find('padlock', 'x', async () => null), null);
    down = false; o.clear();
    assert.equal((await o.find('padlock', 'x')).shows, 'a x');
    assert.deepEqual([o.picks.length, o.kinds().includes('search')], [1, false]);
    t.mock.restoreAll();
  }
});

test('when nothing more may be sent a saved picture is still given, and anything new sends nothing', async t => {
  const o = openverse(t), no = new Error('not now'), never = async () => { throw no; }, signal = new AbortController().signal;
  await o.find(); o.clear();
  assert.ok(await o.stock.find({ find: 'padlock', shows: 'one closed padlock' }, o.choose, signal, never));
  for (const want of [{ find: 'padlock', shows: 'an open one' }, { find: 'mailbox', shows: 'a mailbox' }]) await assert.rejects(o.stock.find(want, o.choose, signal, never), no);
  assert.deepEqual(o.calls, []);
});

test('a licence without a version is named without one', async t => {
  const o = openverse(t, { search: () => ({ results: [result('a', { license: 'pdm', license_version: null })] }) });
  assert.equal((await o.find()).source.licence, 'PDM');
});
