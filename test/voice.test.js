'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const voice = require('../src/walkthrough/voice');

test('stripMarkdown leaves only the words to read', () => {
  assert.equal(voice.stripMarkdown('## Title\n\n**Bold** and `code` and [a link](http://x)\n- item\n```js\nx()\n```\n> quote'),
    'Title Bold and code and a link item quote');
  assert.equal(voice.stripMarkdown(undefined), '');
  assert.equal(voice.stripMarkdown('**Use `a*b`** then `c*d`. *Calls* `f(*args, **kwargs)`, so 2 * 3 * 4.'),
    'Use a*b then c*d. Calls f(*args, **kwargs), so 2 * 3 * 4.');
});

test('run resolves true only for a program that ran to the end', async () => {
  assert.equal(await voice.run(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], { input: '-v $(rm -rf /) "x"' }), true);
  assert.equal(await voice.run(process.execPath, ['-e', 'process.exit(3)']), false);
  assert.equal(await voice.run('vetted-no-such-speech-program', []), false);
  const playing = voice.run(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  await new Promise(r => setTimeout(r, 100));
  voice.stop();
  assert.equal(await playing, false, 'a stopped clip does not count as heard');
});

test('a missing speech program says so and does not count as heard', async t => {
  const errors = [], PATH = process.env.PATH;
  t.after(() => { process.env.PATH = PATH; });
  process.env.PATH = '/vetted-nowhere';
  assert.equal(await voice.speak('Hello.', { onError: e => errors.push(e) }), false);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /agentReview\.voice\.localVoice/);
});

test('empty text is not spoken', async () => {
  assert.equal(await voice.speak('```\nonly code\n```'), false);
});

test('OpenRouter gets redacted text, and a stop while it synthesizes keeps the audio from playing', async t => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  const clip = t.mock.method(require('fs'), 'mkdtempSync');
  let sent, respond;
  global.fetch = async (url, init) => {
    sent = { url, init };
    return { ok: true, arrayBuffer: () => new Promise(res => { respond = res; }) };
  };
  const errors = [];
  const speaking = voice.speak('The key`sk-abcdefghijklmnopqrstu` and id**AKIAABCDEFGHIJKLMNOP** and password = `hunter2hunter2`.', { engine: 'openrouter', apiKey: 'K', model: 'm', voice: 'v', onError: e => errors.push(e) });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(sent.url, 'https://openrouter.ai/api/v1/audio/speech');
  assert.equal(sent.init.headers.authorization, 'Bearer K');
  const body = JSON.parse(sent.init.body);
  assert.deepEqual([body.model, body.voice, body.response_format], ['m', 'v', 'pcm']);
  assert.doesNotMatch(body.input, /sk-abcdefghijklmnopqrstu|AKIAABCDEFGHIJKLMNOP|hunter2/);
  voice.stop();
  assert.equal(sent.init.signal.aborted, true);
  respond(new ArrayBuffer(8));
  assert.equal(await speaking, false);
  assert.equal(clip.mock.callCount(), 0, 'no clip is written or played');
  assert.deepEqual(errors, []);
});

test('an aborted request is not reported as an error', async t => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  global.fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const errors = [];
  const speaking = voice.speak('Hello there.', { engine: 'openrouter', apiKey: 'K', onError: e => errors.push(e) });
  await new Promise(r => setTimeout(r, 10));
  voice.stop();
  assert.equal(await speaking, false);
  assert.deepEqual(errors, []);
});

test('a prepared clip is asked for once, survives a cut, and is dropped by a stop', async t => {
  const real = global.fetch, PATH = process.env.PATH;
  t.after(() => { global.fetch = real; process.env.PATH = PATH; voice.stop(); });
  process.env.PATH = '/vetted-nowhere'; // nothing is really played
  const sent = [];
  global.fetch = async (url, init) => { sent.push([JSON.parse(init.body).input, init.signal]); return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; };
  const opts = { engine: 'openrouter', apiKey: 'K', model: 'm', voice: 'v' };
  voice.prepare(['Two.', 'Three.'], opts);
  voice.cut();
  await voice.speak('Two.', opts);
  assert.deepEqual(sent.map(s => s[0]), ['Two.', 'Three.']);
  voice.stop();
  assert.ok(sent.every(s => s[1].aborted));
  voice.prepare(['Two.'], opts);
  assert.equal(sent.length, 3);
  voice.prepare(['Local needs none.'], { engine: 'local' });
  voice.prepare(['No key.'], { engine: 'openrouter' });
  assert.equal(sent.length, 3);
});

test('a clip that could not be made is tried again', async t => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; voice.stop(); });
  let tries = 0;
  global.fetch = async () => { tries++; throw new Error('offline'); };
  const opts = { engine: 'openrouter', apiKey: 'K', model: 'm', voice: 'v' };
  voice.prepare(['Later.'], opts);
  await new Promise(r => setTimeout(r, 10));
  voice.prepare(['Later.'], opts);
  assert.equal(tries, 2);
});

test('a voice keeps one name however macOS lists it, unless languages share that name', () => {
  const names = out => voice.parseVoices(out).map(v => v.name);
  const rest = 'Eddy (English (US)) en_US    # Hello!\nEddy (German (Germany)) de_DE    # Hallo!\nAva (Premium)       en_US    # Hello!\nBad News            en_US    # Hello!\n';
  const same = ['Samantha', 'Eddy (English (US))', 'Eddy (German (Germany))', 'Ava (Premium)', 'Bad News'];
  assert.deepEqual(names('Samantha            en_US    # Hello!\n' + rest), same);
  assert.deepEqual(names('Samantha (English (US)) en_US    # Hello!\nSamantha (English (US)) en_US    # Hello!\n' + rest), same);
  assert.deepEqual(voice.parseVoices(''), []);
});

test('raw audio gets a header that says how to play it', () => {
  const pcm = Buffer.from([1, 0, 2, 0]), out = voice.wav(pcm, 'audio/pcm;rate=44100;channels=2');
  assert.equal(out.toString('latin1', 0, 4) + out.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.deepEqual([out.readUInt32LE(4), out.readUInt16LE(22), out.readUInt32LE(24), out.readUInt32LE(28), out.readUInt16LE(34), out.readUInt32LE(40)], [40, 2, 44100, 176400, 16, 4]);
  assert.deepEqual(out.subarray(44), pcm);
  assert.equal(voice.wav(pcm, null).readUInt32LE(24), 24000);
});

test('OpenRouter errors say why, and a model without voices is sent none', async t => {
  const real = global.fetch, PATH = process.env.PATH;
  t.after(() => { global.fetch = real; process.env.PATH = PATH; });
  process.env.PATH = '/vetted-nowhere'; // keeps the local voice quiet
  const errors = [], sent = [];
  const answer = json => { global.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: false, status: 400, json }; }; };
  const speak = () => voice.speak('Hello.', { engine: 'openrouter', apiKey: 'K', model: 'm', voice: '', onError: e => errors.push(e) });
  answer(async () => ({ error: { message: 'An explicit voice is required.' } })); await speak();
  answer(async () => { throw new Error('not json'); }); await speak();
  assert.equal('voice' in sent[0], false);
  assert.deepEqual([errors[0], errors[2]], ['OpenRouter: An explicit voice is required. Using the local voice.', 'OpenRouter: HTTP 400. Using the local voice.']);
});

test('the OpenRouter list gives each model its voices', async t => {
  const real = global.fetch;
  t.after(() => { global.fetch = real; });
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: 'q/b', supported_voices: null }, { id: 'g/a', supported_voices: ['Kore'] }] }) });
  assert.deepEqual(await voice.openRouterModels(), [{ id: 'g/a', voices: ['Kore'] }, { id: 'q/b', voices: [] }]);
});
