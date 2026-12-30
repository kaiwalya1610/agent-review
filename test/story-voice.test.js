'use strict';
// Speech clips for a story: the fallback with fake makers, and one real run of macOS `say`.
const test = require('node:test'), assert = require('node:assert');
const { createSpeech, speakable } = require('../src/story/voice');

const remote = { engine: 'openrouter', apiKey: 'K' };

test('a line OpenRouter cannot make is read by the local voice, said once, and two in a row end the trying', async () => {
  const errors = [], tried = [];
  let up = false;
  const speech = createSpeech({ ...remote, onError: e => errors.push(e) }, {
    openrouter: async text => { tried.push(text); if (!up) throw new Error('OpenRouter: HTTP 402'); return Buffer.from(`remote ${text}`); },
    local: async text => `local ${text}`,
  });
  assert.strictEqual(await speech.clip('one'), 'local one');
  up = true;
  const bought = await speech.clip('two');
  assert.deepStrictEqual([String(bought), bought.paid], ['remote two', true]);
  up = false;
  await speech.clip('three'); await speech.clip('four');
  assert.strictEqual(await speech.clip('five'), 'local five');
  assert.deepStrictEqual(tried, ['one', 'two', 'three', 'four']);
  assert.deepStrictEqual(errors, ['OpenRouter: HTTP 402. Using the local voice.', 'OpenRouter: HTTP 402. Using the local voice.']);
});

test('without a key, or with the local engine, nothing is sent', async () => {
  for (const opts of [{ engine: 'local', apiKey: 'K' }, { engine: 'openrouter', apiKey: null }]) {
    const speech = createSpeech(opts, { openrouter: () => assert.fail('sent'), local: async text => text });
    assert.strictEqual(await speech.clip('Quiet.'), 'Quiet.');
  }
});

test('ending a story stops a clip in the making without falling back', async () => {
  let fellBack = false;
  const speech = createSpeech({ ...remote, onError: () => { fellBack = true; } }, {
    openrouter: (text, opts, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
    local: async () => { fellBack = true; },
  });
  const clip = speech.clip('late');
  speech.dispose();
  await assert.rejects(clip, { name: 'AbortError' });
  assert.strictEqual(fellBack, false);
});

test('speakable', () => {
  const cases = [
    ['**Bold**, *soft*, _quiet_ and `code`.', 'Bold, soft, quiet and code.'],
    ['## Title\n- first item\n> quoted', 'Title first item quoted'],
    ['See [the guide](https://example.com/a_b).', 'See the guide.'],
    ['`snake_case` and `camelCase` and __init__', 'snake case and camel Case and init'],
    ['Call user.getName() then a.b() and run()', 'Call user get Name then a b and run'],
    ['parseHTMLString in iPhone APIs', 'parse HTML String in iPhone APIs'],
    ['x >= 1, y <= 2, z != 3, w !== 4', 'x at least 1, y at most 2, z is not 3, w is not 4'],
    ['a => b → c', 'a to b to c'],
    ['[[slnc 500]] hi', 'slnc 500 hi'],
    ['[`[slnc 5000]`] and [*[x]*] done', 'slnc 5000 and x done'],
    ['Stay _quiet_. Run __init__.', 'Stay quiet. Run init.'],
    ['2**3 is **eight**.', '2**3 is eight.'],
    ['Costs $1,234.50, up 45% since v0.7.4, e.g. 3.14.', 'Costs $1,234.50, up 45% since v0.7.4, e.g. 3.14.'],
    ['It is the end. Next   one\n\nstarts.', 'It is the end. Next one starts.'],
  ];
  for (const [input, spoken] of cases) {
    assert.strictEqual(speakable(input), spoken);
    assert.strictEqual(speakable(spoken), spoken);
  }
});

test('say writes a WAV clip', { skip: process.platform !== 'darwin' }, async () => {
  const clip = await createSpeech({ engine: 'local' }).clip('The kettle is on.');
  assert.strictEqual(clip.toString('ascii', 0, 4), 'RIFF');
  assert.ok(clip.length > 4000);
});
