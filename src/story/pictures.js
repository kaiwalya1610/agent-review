'use strict';
// Diagrams from an image model, for what a pen cannot draw: the writer asks for one in the script; here the request is read,
// turned into a brief and painted, labels included. The objects a page asks for are read here too.
const { post, costOf, redactProse } = require('../openrouter');

const MODELS_URL = 'https://openrouter.ai/api/v1/images/models';
const DEFAULT_MODEL = 'google/gemini-nano-banana-3';
const FEWEST_PARTS = 4, MOST_PARTS = 12, MOST_OBJECTS = 3; // objects: on one page
const MOST_BYTES = 20_000_000;
const MOST_SPEND = .5, UNPRICED = .15; // dollars for the pictures of one story; what one counts for when its price is not given
const RATIOS = { wide: '16:9', square: '1:1', tall: '3:4' };

const PALETTE = 'Colours: blue-black ink, muted blue and warm yellow, with one stronger accent on what matters most. A colour the art direction gives a meaning keeps it.';
// hint tells the writer when a style fits; prompt tells the image model how to paint it.
const STYLES = {
  notebook: { label: 'Notebook sketch', hint: 'everyday objects and people, fits every page', prompt: `A confident hand-drawn ink illustration, the way an engineer sketches: lively outlines of uneven weight, light watercolour fills, a little cross-hatching for shade. ${PALETTE}` },
  isometric: { label: 'Isometric miniature', hint: 'services, servers and queues working together as a place', prompt: `An isometric miniature seen from above at 30 degrees, like a small tabletop model: clean solid forms, soft even light, crisp thin outlines. Every object has the same angle and scale. ${PALETTE}` },
  cutaway: { label: 'Cutaway', hint: 'how a mechanism works inside', prompt: `A technical cutaway illustration: the outer shell is sliced open so the working parts inside can be seen, with fine ink outlines and flat tinted surfaces. ${PALETTE}` },
  blueprint: { label: 'Blueprint', hint: 'structure and how parts fit together', prompt: 'An engineering drawing in fine, precise blue-black line work with pale blue tinted surfaces, showing construction and joints. No grid and no measurements.' },
  papercraft: { label: 'Paper craft', hint: 'layers, stacks and things that fold or build up', prompt: `A model made of cut and folded card, photographed from the front: layered paper with visible edges and gentle shading on the paper itself. ${PALETTE}` },
  comic: { label: 'Comic', hint: 'a situation with characters, a mishap or a surprise', prompt: `A clean comic drawing with bold ink outlines, expressive simple characters and flat colours. No speech bubbles and no panels. ${PALETTE}` },
};

const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const safe = (v, n) => clean(redactProse(String(v ?? '')), n); // before it is cut short, which could leave half a key
const nameOf = v => safe(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 31).replace(/-$/, '');
const listOf = v => (Array.isArray(v) ? v : []);

// The writer's request, or null when it is not one. It must say what the pen could not do.
function readDiagram(raw, { style }, taken) {
  const name = nameOf(raw?.name), look = safe(raw?.look, 1200);
  if (!name || taken.has(name) || !look || !clean(raw.why, 300)) return null;
  const parts = new Map(); // part names are unique inside their diagram
  for (const p of listOf(raw.parts)) {
    const part = { name: nameOf(p?.name), label: safe(p?.label, 40), look: safe(p?.look, 600) }, means = safe(p?.means, 200);
    if (part.name && part.label && part.look && !parts.has(part.name) && parts.size < MOST_PARTS) parts.set(part.name, { ...part, ...(means ? { means } : {}) });
  }
  if (parts.size < FEWEST_PARTS) return null;
  taken.add(name);
  const idea = safe(raw.idea, 600);
  return {
    name,
    style: Object.hasOwn(STYLES, style) ? style : Object.hasOwn(STYLES, raw.style) ? raw.style : 'notebook',
    shape: Object.hasOwn(RATIOS, raw.shape) ? raw.shape : 'wide',
    ...(idea ? { idea } : {}),
    look,
    parts: [...parts.values()],
  };
}

// Plain things to be found in a picture library. room: how many the story may still have.
function readObjects(raw, taken, room) {
  const objects = [];
  for (const o of listOf(raw)) {
    const name = nameOf(o?.name), find = safe(o?.find, 200).split(' ').slice(0, 3).join(' ').slice(0, 60), shows = safe(o?.shows, 160);
    if (!name || !find || !shows || taken.has(name) || objects.length >= Math.min(MOST_OBJECTS, room)) continue;
    taken.add(name);
    objects.push({ name, find, shows });
  }
  return objects;
}

// It reads as a brief to an illustrator: what the diagram is for, then what is in it, then how it is made. about is where it
// belongs: { story, page, said, look }, all of it words of the script.
function diagramPrompt({ about, idea, look, style, parts }) {
  const shown = p => `- "${p.label}": ${p.look}${p.means ? ` (It stands for ${p.means.replace(/\.$/, '')}.)` : ''}`;
  return [
    ['Purpose', [
      'Create a diagram for a spoken, illustrated walkthrough that explains a piece of software to a developer. It appears large while a narrator talks and points at one part after another. Its job is to make how the parts work together click at a glance, and to be beautiful enough to remember.',
      ...(about ? [`The walkthrough is called "${about.story}". This page is called "${about.page}".`, `While the diagram is on the page, the narrator says: "${about.said}"`] : []),
      ...(idea ? [`What the reader has to understand from it: ${idea}`] : []),
      ...(about?.look ? [`Art direction of the whole walkthrough, to follow where it applies here: ${about.look}`] : []),
      'Technical words above have their software meaning. Use all of this to decide what to emphasise and how the parts relate. It is background for you: the only words in the picture are the labels below.',
    ]],
    ['Subject', [look, `Its ${parts.length} parts:`, ...parts.map(shown)]],
    ['Composition', ['It fills the whole frame. The background is plain, even off-white paper to all four edges, with no page, binding, frame or desk. Every part is large, whole and clearly apart from the others, and how they connect is easy to follow.']],
    ['Style', [STYLES[style].prompt, 'The work of a skilled technical illustrator: strong, simple forms, believable materials, a few well-chosen details. It is made for this project, not clip art or a row of icons.']],
    ['Text', [`Write exactly these labels, spelled exactly so, each once, large and clear, next to or on its part: ${parts.map(p => `"${p.label}"`).join(', ')}.`, 'No other words, letters, numbers, logos, brand marks, signatures or watermarks anywhere.']],
  ].map(([name, lines]) => `${name}\n${lines.join('\n')}`).join('\n\n');
}

// The image models and what each can do. Public, so no key is sent.
async function openRouterImageModels() {
  const res = await fetch(MODELS_URL, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).data.map(({ id, name, supported_parameters: can = {} }) => ({
    id, name: name || id, ratios: can.aspect_ratio?.values || [], sizes: can.resolution?.values || [],
  })).sort((a, b) => a.id.localeCompare(b.id));
}

const ratioOf = r => { const [w, h] = r.split(':').map(Number); return w / h; };
// The shape to ask for, or the nearest one the model has.
function ratioFor(shape, model) {
  const want = RATIOS[shape];
  if (!model) return want; // not on the list, or the list could not be had: every model known so far takes these
  const far = r => Math.abs(Math.log(ratioOf(r) / ratioOf(want)));
  return model.ratios.filter(r => ratioOf(r)).sort((a, b) => far(a) - far(b))[0];
}

const isPicture = b => b.subarray(0, 4).toString('hex') === '89504e47' || b.subarray(0, 3).toString('hex') === 'ffd8ff' || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');

// models is the list above, or empty when it could not be had. Only settings the model is known to take are sent.
// The words of the prompt come from an AI that read the reader's code, so known secrets are removed first.
async function openRouterPicture(diagram, { apiKey, model, models }, signal) {
  const known = models.find(m => m.id === model), ratio = ratioFor(diagram.shape, known);
  const res = await post('images', apiKey, {
    model, prompt: redactProse(diagramPrompt(diagram)),
    ...(ratio ? { aspect_ratio: ratio } : {}),
    ...(known?.sizes?.includes('2K') ? { resolution: '2K' } : {}), // the labels have to stay sharp, and the notebook shows no more than this
  }, signal, 180000); // a strong model takes its time
  const { data, usage } = await res.json(), picture = Buffer.from(data?.[0]?.b64_json || '', 'base64');
  const cost = costOf(usage);
  if (!isPicture(picture) || picture.length > MOST_BYTES) throw Object.assign(new Error('OpenRouter: the image model gave no picture that can be read'), { cost }); // paid for all the same
  if (cost !== undefined) picture.cost = cost; // in dollars
  return picture;
}

module.exports = { STYLES, DEFAULT_MODEL, MOST_SPEND, UNPRICED, MOST_BYTES, isPicture, readDiagram, readObjects, diagramPrompt, openRouterImageModels, openRouterPicture };
