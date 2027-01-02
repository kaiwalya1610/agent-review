'use strict';
// The two questions for a model that reads images: where the parts of a painted diagram are, and which of the pictures
// found for an object fits best. It answers in JSON of a given shape.
const { post, costOf } = require('../openrouter');

const LOOK_MODEL = 'google/gemini-3.8-flash';
const UNPRICED_LOOK = .01; // dollars, when the price is not given

const typeOf = b => (b[0] === 0x89 ? 'image/png' : b[0] === 0xff ? 'image/jpeg' : 'image/webp');
const words = text => ({ type: 'text', text });
const image = b => ({ type: 'image_url', image_url: { url: `data:${typeOf(b)};base64,${b.toString('base64')}` } });
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const unreadable = cost => Object.assign(new Error('OpenRouter: the model that reads images gave no answer that can be read'), { cost }); // paid for all the same

// has(reply) tells whether the reply is the one asked for.
async function look(apiKey, content, name, schema, has, signal) {
  const res = await post('chat/completions', apiKey, {
    model: LOOK_MODEL, messages: [{ role: 'user', content }],
    reasoning: { effort: 'low' }, // as good as more thought here, and many times quicker
    response_format: { type: 'json_schema', json_schema: { name, strict: true, schema } },
  }, signal, 60_000);
  let reply, cost = UNPRICED_LOOK;
  try {
    const { choices, usage } = await res.json();
    cost = costOf(usage) ?? UNPRICED_LOOK;
    reply = JSON.parse(choices[0].message.content);
  } catch { throw unreadable(cost); }
  if (!has(reply)) throw unreadable(cost);
  return { reply, cost };
}

// [ymin, xmin, ymax, xmax] of 0..1000, as these models give it, to [x, y, w, h] of 0..1. Null when it makes no sense.
function boxOf(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every(n => Number.isFinite(n) && n >= 0 && n <= 1000)) return null;
  const [top, left, bottom, right] = b, w = right - left, h = bottom - top;
  return w > 0 && h > 0 && w * h <= 900_000 ? [left, top, w, h].map(n => n / 1000) : null;
}

async function locate(picture, diagram, apiKey, signal) {
  const names = diagram.parts.map(p => p.name);
  const ask = [
    'This is a labelled diagram. For every part listed, give the box that tightly holds the drawn part together with its label. box_2d is [ymin, xmin, ymax, xmax], whole numbers from 0 to 1000 relative to the image height and width. Use null for a part that is not in the picture.',
    ...diagram.parts.map(p => `- ${p.name}: labelled "${p.label}", drawn as ${p.look}`),
  ].join('\n');
  const schema = object({ parts: { type: 'array', items: object({ name: { type: 'string' }, box_2d: { type: ['array', 'null'], items: { type: 'integer' } } }) } });
  const { reply, cost } = await look(apiKey, [words(ask), image(picture)], 'boxes', schema, r => Array.isArray(r?.parts), signal);
  const boxes = {};
  for (const p of reply.parts) {
    const box = names.includes(p?.name) && boxOf(p.box_2d);
    if (box) boxes[p.name] = box;
  }
  return { boxes, cost };
}

async function choose(pictures, { find, shows }, apiKey, signal) {
  const ask = [
    `An illustration in a notebook needs a picture found by searching for "${find}". It must show: ${shows}`,
    'Pick the one picture below that shows it best. Prefer one whole object on a plain background. Refuse pictures with readable words, logos or recognisable people. A wrong picture is worse than none: when none fits, answer null.',
    'Answer with "index", the number of the picture or null, and "shows", one sentence on what that picture shows.',
  ].join('\n');
  const schema = object({ index: { type: ['integer', 'null'] }, shows: { type: 'string' } });
  const { reply, cost } = await look(apiKey, [words(ask), ...pictures.flatMap((b, i) => [words(`Picture ${i}`), image(b)])], 'choice', schema, r => r !== null && typeof r === 'object' && 'index' in r, signal);
  const { index } = reply, said = String(reply.shows ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return { pick: Number.isInteger(index) && index >= 0 && index < pictures.length ? { index, shows: said || shows } : null, cost };
}

module.exports = { LOOK_MODEL, locate, choose };
