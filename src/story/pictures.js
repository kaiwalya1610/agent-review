'use strict';
// Pictures from an image model, for the few things a pen cannot draw. The writer asks for one in the script; here the
// request is read, turned into a prompt and sent. Cutting the result into pieces is the notebook's work (cutout.js).
const { redactText } = require('../walkthrough/agent');
const { post, redactProse } = require('../openrouter');

const MODELS_URL = 'https://openrouter.ai/api/v1/images/models';
const DEFAULT_MODEL = 'google/gemini-nano-banana-3';
const MOST_PARTS = 6;
const MOST_BYTES = 20_000_000;
const MOST_SPEND = .5, UNPRICED = .15; // dollars for the pictures of one story; what one counts for when its price is not given
const TRANSPARENCY = ['auto', 'cutout', 'opaque'];
const KINDS = ['sheet', 'cutout', 'scene'];
const KEY_COLOUR = 'pure magenta (#FF00FF)'; // none of the styles uses it; cutout.js looks for it
// Things only the pen can draw, exactly and with their words. Asked for as an object, "decision trees" came back as saplings in a crate.
const DIAGRAM = /\b(?:(?:decision|classification|regression|binary|search|syntax|boosted|branching)[ -]trees?|random[ -]forests?|neural[ -]net(?:work)?s?|state[ -]machines?|flow[ -]?charts?|(?:bar|pie|line)[ -](?:charts?|graphs?)|diagrams?|histograms?|scatter[ -]?plots?)\b/i;

const PALETTE = 'Colours: blue-black ink, muted blue and warm yellow, with one stronger accent on what matters most. A colour the art direction gives a meaning keeps it.';
// hint tells the writer when a style fits; prompt tells the image model how to paint it.
const STYLES = {
  notebook: { label: 'Notebook sketch', hint: 'everyday objects and people, fits every page', prompt: `A confident hand-drawn ink illustration from an engineer's notebook: lively outlines of uneven weight, light watercolour fills, a little cross-hatching for shade. ${PALETTE}` },
  isometric: { label: 'Isometric miniature', hint: 'services, servers and queues working together as a place', prompt: `An isometric miniature seen from above at 30 degrees, like a small tabletop model: clean solid forms, soft even light, crisp thin outlines. Every object has the same angle and scale. ${PALETTE}` },
  cutaway: { label: 'Cutaway', hint: 'how a mechanism works inside', prompt: `A technical cutaway illustration: the outer shell is sliced open so the working parts inside can be seen, with fine ink outlines and flat tinted surfaces. ${PALETTE}` },
  blueprint: { label: 'Blueprint', hint: 'structure and how parts fit together', prompt: 'An engineering drawing in fine, precise blue-black line work with pale blue tinted surfaces, showing construction and joints. No grid and no measurements.' },
  papercraft: { label: 'Paper craft', hint: 'layers, stacks and things that fold or build up', prompt: `A model made of cut and folded card, photographed from the front: layered paper with visible edges and gentle shading on the paper itself. ${PALETTE}` },
  comic: { label: 'Comic', hint: 'a situation with characters, a mishap or a surprise', prompt: `A clean comic drawing with bold ink outlines, expressive simple characters and flat colours. No speech bubbles and no panels. ${PALETTE}` },
};

const clean = (v, n) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const safe = (v, n) => clean(redactText(String(v ?? '')).text, n); // before it is cut short, which could leave half a key
const nameOf = v => clean(v, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 31).replace(/-$/, '');

// The writer's request, or null when it is not one. It must say what the pen could not do.
function readArt(raw, { style, transparency }, taken) {
  if (!KINDS.includes(raw?.kind) || !clean(raw.why, 300)) return null;
  const parts = [], most = raw.kind === 'sheet' ? MOST_PARTS : 1;
  for (const p of Array.isArray(raw.parts) ? raw.parts : []) {
    const name = nameOf(p?.name), look = safe(p?.look, 1200), means = safe(p?.means, 200);
    if (!name || !look || DIAGRAM.test(look) || taken.has(name) || parts.length === most) continue;
    taken.add(name);
    parts.push({ name, look, ...(means ? { means } : {}) });
  }
  if (!parts.length) return null;
  const idea = safe(raw.idea, 600);
  return {
    kind: raw.kind === 'sheet' && parts.length === 1 ? 'cutout' : raw.kind,
    style: Object.hasOwn(STYLES, style) ? style : Object.hasOwn(STYLES, raw.style) ? raw.style : 'notebook',
    shape: ['wide', 'square', 'tall'].includes(raw.shape) ? raw.shape : raw.kind === 'scene' ? 'wide' : 'square',
    seeThrough: raw.kind !== 'scene' && transparency !== 'opaque',
    ...(idea ? { idea } : {}),
    parts,
  };
}

function gridOf({ parts: { length: count } }) {
  return { cols: count < 2 ? 1 : count < 5 ? 2 : 3, rows: count < 3 ? 1 : 2, count };
}

// native: the model can leave the background out by itself. A model that cannot must never hear the word "transparent":
// it paints the grey checkerboard that stands for it.
// It reads as a brief to an illustrator: what the picture is for, then what is in it, then how it is made. art.about is
// where it belongs: { story, page, said, look }, all of it words of the script.
function picturePrompt({ about, idea, ...art }, native) {
  const { cols, rows, count } = gridOf(art), one = count === 1, scene = art.kind === 'scene';
  const across = ['', ['middle'], ['left', 'right'], ['left', 'middle', 'right']][cols], place = i => `${rows > 1 ? `${i < cols ? 'top' : 'bottom'} ` : ''}${across[i % cols]}`;
  const shown = p => `${p.look}${p.means ? ` (It stands for ${p.means.replace(/\.$/, '')}.)` : ''}`;
  const purpose = [
    'Create an illustration for a spoken, illustrated walkthrough that explains a piece of software to a developer. It appears large on a cream notebook page while a narrator talks, with handwritten notes and arrows added around it afterwards. Its job is to make one idea click at a glance, and to be beautiful enough to remember.',
    ...(about ? [`The walkthrough is called "${about.story}". This page is called "${about.page}".`, `While the picture is on the page, the narrator says: "${about.said}"`] : []),
    ...(idea ? [`What the reader has to understand from the picture: ${idea}`] : []),
    ...(about?.look ? [`Art direction of the whole walkthrough, to follow where it applies to this picture: ${about.look}`] : []),
    'Technical words above have their software meaning. Use all of this to decide what to emphasise, which moment to show and how the parts relate. It is background for you: none of its words are written in the picture.',
  ];
  const subject = scene || one ? [shown(art.parts[0])]
    : [`Exactly ${count} separate objects, spread out evenly on one shared background:`, ...art.parts.map((p, i) => `- ${place(i)}: ${shown(p)}`), ...(count < cols * rows ? [`- ${place(count)}: nothing, leave it empty`] : [])];
  const composition = scene ? ['It fills the whole frame, edge to edge. One clear focal point, where the idea happens, with depth from front to back and one warm light from the side. One side stays calm and empty for handwritten notes.']
    : one ? ['One complete object in the middle, filling about 75% of the picture, seen from the angle that shows best how it works. The part where the idea happens is the clearest and has the strongest colour. Nothing else is in the picture.']
      : ['The objects are one family: the same hand, light, viewpoint and scale. Each is complete and stands alone, large, with wide empty space around it. They never touch or overlap.'];
  const background = scene ? []
    : !art.seeThrough ? ['The background is plain off-white paper, the same everywhere.']
      : [native ? 'The background is fully transparent. No ground, no cast shadows.'
        : `The whole background is one flat, even ${KEY_COLOUR}, a single unbroken surface that reaches all four edges of the picture, exactly the same everywhere, also in gaps and holes. No border, tiles, panels or dividing lines. No gradient, texture, ground, cast shadow, glow or reflection on it. Nothing in the ${one ? 'object' : 'objects'} is magenta or pink.`,
      'A clean, even white outline runs around the whole shape of each object, like a die-cut sticker.'];
  return [
    ['Purpose', purpose], ['Subject', subject], ['Composition', composition],
    ['Style', [STYLES[art.style].prompt, 'The work of a skilled editorial illustrator: a strong, simple silhouette, believable materials, a few well-chosen details. It is made for this story, not clip art or an app icon.']],
    ['Background', background],
    ['Text', ['No words, letters, numbers, labels, logos, brand marks, signatures or watermarks anywhere.']],
  ].filter(([, lines]) => lines.length).map(([name, lines]) => `${name}\n${lines.join('\n')}`).join('\n\n');
}

// The image models and what each can do. Public, so no key is sent.
async function openRouterImageModels() {
  const res = await fetch(MODELS_URL, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()).data.map(({ id, name, supported_parameters: can = {} }) => ({
    id, name: name || id, seeThrough: !!can.background?.values?.includes('transparent'), ratios: can.aspect_ratio?.values || [], formats: can.output_format?.values || [], sizes: can.resolution?.values || [],
  })).sort((a, b) => a.id.localeCompare(b.id));
}

const ratioOf = r => { const [w, h] = r.split(':').map(Number); return w / h; };
// The shape to ask for, or the nearest one the model has. It need not be exact: a sheet is cut by its proportions.
function ratioFor(art, model) {
  const { count } = gridOf(art), want = count > 4 ? '3:2' : count > 2 ? '1:1' : count === 2 ? '16:9' : { wide: '16:9', square: '1:1', tall: '3:4' }[art.shape];
  if (!model) return want; // not on the list, or the list could not be had: every model known so far takes these
  const far = r => Math.abs(Math.log(ratioOf(r) / ratioOf(want)));
  return model.ratios.filter(r => ratioOf(r)).sort((a, b) => far(a) - far(b))[0];
}

const isPicture = b => b.subarray(0, 4).toString('hex') === '89504e47' || b.subarray(0, 3).toString('hex') === 'ffd8ff' || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');

// models is the list above, or empty when it could not be had. Only settings the model is known to take are sent.
// The words of the prompt come from an AI that read the reader's code, so known secrets are removed first.
async function openRouterPicture(art, { apiKey, model, models, transparency }, signal) {
  const known = models.find(m => m.id === model), native = art.seeThrough && transparency !== 'cutout' && !!known?.seeThrough, ratio = ratioFor(art, known);
  const res = await post('images', apiKey, {
    model, prompt: redactProse(picturePrompt(art, native)),
    ...(ratio ? { aspect_ratio: ratio } : {}),
    ...(known?.sizes?.includes('2K') ? { resolution: '2K' } : {}), // a sheet is cut into pieces, and the notebook shows no more than this
    ...(native ? { background: 'transparent', ...(known.formats.includes('png') ? { output_format: 'png' } : {}) } : {}),
  }, signal, 180000); // a strong model takes its time
  const { data, usage } = await res.json(), picture = Buffer.from(data?.[0]?.b64_json || '', 'base64');
  if (!isPicture(picture) || picture.length > MOST_BYTES) throw new Error('OpenRouter: the image model gave no picture that can be read');
  if (Number.isFinite(usage?.cost)) picture.cost = usage.cost; // in dollars
  return picture;
}

module.exports = { STYLES, TRANSPARENCY, DEFAULT_MODEL, MOST_SPEND, UNPRICED, readArt, gridOf, picturePrompt, openRouterImageModels, openRouterPicture };
