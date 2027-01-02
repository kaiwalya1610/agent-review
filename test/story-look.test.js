'use strict';
// The two requests to the model that reads images: where the parts of a diagram are, and which picture fits.
const test = require('node:test'), assert = require('node:assert/strict');
const { LOOK_MODEL, locate, choose } = require('../src/story/look');
const { costOf } = require('../src/openrouter');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex'), JPG = Buffer.from('ffd8ffe0', 'hex'), WEBP = Buffer.from('RIFF0000WEBPVP8 ');
const diagram = { name: 'map', idea: 'Requests wait.', look: 'A road.', parts: ['gate', 'queue', 'till', 'book', 'bin', 'flat', 'out'].map(name => ({ name, label: name.toUpperCase(), look: `a ${name}` })) };
const signal = () => new AbortController().signal;

function fake(t, content, usage) {
  const real = global.fetch, sent = [];
  t.after(() => { global.fetch = real; });
  global.fetch = async (url, o) => { sent.push({ url, ...JSON.parse(o.body) }); return new Response(typeof content === 'string' ? content : JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }], usage })); };
  return sent;
}
const urls = body => body.messages[0].content.filter(c => c.type === 'image_url').map(c => c.image_url.url);

test('parts are found as fractions of the picture, and boxes that make no sense are dropped', async t => {
  const sent = fake(t, { parts: [
    { name: 'gate', box_2d: [100, 200, 300, 600] }, { name: 'queue', box_2d: null }, { name: 'till', box_2d: [0, 0, 1000, 950] },
    { name: 'book', box_2d: [10, 10, 20] }, { name: 'bin', box_2d: [500, 100, 400, 200] }, { name: 'flat', box_2d: [1, 5, 9, 5] },
    { name: 'out', box_2d: [0, 900, 100, 1100] }, { name: 'stranger', box_2d: [1, 1, 2, 2] },
  ] }, { cost: .002 });
  assert.deepEqual(await locate(PNG, diagram, 'k', signal()), { boxes: { gate: [.2, .1, .4, .2] }, cost: .002 });
  const [body] = sent;
  assert.equal(body.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(body.model, LOOK_MODEL);
  assert.equal(LOOK_MODEL, 'google/gemini-3.8-flash');
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.match(body.messages[0].content[0].text, /the box that tightly holds the drawn part together with its label/);
  assert.deepEqual([body.response_format.type, body.response_format.json_schema.strict, !!body.response_format.json_schema.name], ['json_schema', true, true]);
  assert.deepEqual(urls(body), [`data:image/png;base64,${PNG.toString('base64')}`]);
  const words = body.messages[0].content[0].text;
  for (const said of ['box_2d', '[ymin, xmin, ymax, xmax]', 'gate', '"GATE"', 'a queue']) assert.ok(words.includes(said), said);
});

test('a picture is chosen or none, each numbered, with its own mime type', async t => {
  const sent = fake(t, { index: 1, shows: `a brass padlock ${'x'.repeat(300)}` });
  const got = await choose([PNG, JPG, WEBP], { find: 'padlock', shows: 'one closed padlock' }, 'k', signal());
  assert.deepEqual([got.pick.index, got.pick.shows.length, got.cost], [1, 160, .01]);
  assert.deepEqual(sent[0].reasoning, { effort: 'low' });
  assert.deepEqual(urls(sent[0]).map(u => u.slice(0, u.indexOf(';'))), ['data:image/png', 'data:image/jpeg', 'data:image/webp']);
  const content = sent[0].messages[0].content;
  assert.match(content[0].text, /padlock[\s\S]*one closed padlock/);
  assert.deepEqual(content.slice(1).map(c => c.type === 'text' ? c.text : 'image'), ['Picture 0', 'image', 'Picture 1', 'image', 'Picture 2', 'image']);
});

test('no fitting picture is an answer, and so is an index that is not one of them', async t => {
  for (const index of [null, 3, -1, .5]) {
    fake(t, { index, shows: 'x' }, { cost: .001 });
    assert.deepEqual(await choose([PNG, JPG, PNG], { find: 'a', shows: 'b' }, 'k', signal()), { pick: null, cost: .001 }, `${index}`);
  }
});

test('a reply that is not the expected JSON is an error of OpenRouter', async t => {
  for (const reply of ['<html>', '{}', JSON.stringify({ choices: [{ message: { content: 'sure!' } }] }), JSON.stringify({ choices: [{ message: { content: 'null' } }] }), JSON.stringify({ choices: [{ message: { content: '{"other":1}' } }] })]) {
    fake(t, reply);
    await assert.rejects(locate(PNG, diagram, 'k', signal()), /^Error: OpenRouter: /, reply);
    await assert.rejects(choose([PNG], { find: 'a', shows: 'b' }, 'k', signal()), /^Error: OpenRouter: /, reply);
  }
});

test('the cost of a request counts what a reader\'s own provider key pays, and is unknown rather than free', async t => {
  for (const [usage, cost] of [
    [{ cost: .02 }, .02], [{ cost: 0 }, 0], [undefined, undefined], [{}, undefined], [{ cost: 'x' }, undefined],
    [{ cost: .02, is_byok: false, cost_details: { upstream_inference_cost: 5 } }, .02],
    [{ cost: 0, is_byok: true, cost_details: { upstream_inference_cost: .04 } }, .04],
    [{ cost: .01, is_byok: true, cost_details: { upstream_inference_cost: .04 } }, .05],
    [{ is_byok: true, cost_details: { upstream_inference_cost: .04 } }, .04],
    [{ cost: 0, is_byok: true }, undefined], [{ cost: 0, is_byok: true, cost_details: { upstream_inference_cost: null } }, undefined], [{ is_byok: true }, undefined],
  ]) assert.equal(costOf(usage), cost, JSON.stringify(usage));
  const byok = { cost: 0, is_byok: true, cost_details: { upstream_inference_cost: .003 } };
  fake(t, { parts: [] }, byok);
  assert.equal((await locate(PNG, diagram, 'k', signal())).cost, .003);
  fake(t, { index: 0, shows: 'x' }, byok);
  assert.equal((await choose([PNG], { find: 'a', shows: 'b' }, 'k', signal())).cost, .003);
  fake(t, { parts: [] }, { cost: 0, is_byok: true });
  assert.equal((await locate(PNG, diagram, 'k', signal())).cost, .01);
});
