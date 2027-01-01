# Pictures in stories

Status: requested on 2026-12-31, with "start implementing it once planning is done". Calls made without asking are marked **(call)**.

## Intent

Some ideas have a look that pen strokes cannot give: five services working together as a place, a machine cut open, a
physical comparison with depth. A story may now ask an image model for those, and only those. Pictures and drawings live
on the same page: a painted queue has a pen arrow running into it, a handwritten label under it, and appears on its beat.

## Goals

- An image model of its own, with its own settings, reached through OpenRouter with the key the voice already uses.
- Pictures only where a drawing would not do. Most stories have none or one.
- One paid picture gives several pieces: a sheet is cut up by our own code and the pieces go to different places and beats.
- See-through pieces from any model: by the model itself when it can, else cut out on this machine.
- A picture that cannot be made never stops a story.

## Not goals

- Pictures in the code tour (comments in the editor have no canvas) or in the sidebar.
- Words, numbers or code inside a picture. Those come from the pen and the reader's files, so they are right.
- Editing pictures, or paying for a better second try.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| Artist asks for pictures | The page's script requests images as it runs | No way to know the cost ahead; the locked page has no network |
| Picture and page at once | Both calls run together | Saves about 10 s, but a failed picture wastes a page that takes over a minute |
| **Writer decides, then paint, then draw (picked)** | The script names the pictures; each is painted before its page is drawn | The artist is only ever told about pictures that exist |

Cutting out happens in the notebook (browser canvas), not the extension host: it reads any format, and the host has no
image library.

## How it works

1. **Writer.** With pictures on, a page of the script may carry `picture`. It must say why the pen is not enough; without
   that it is dropped. At most `perStory` survive. With pictures off the prompt is word for word what it was.
2. **Paint.** Before the page is drawn, one picture at a time, so that a failing model is noticed before the next request.
   Known secrets are removed from the prompt first. No picture: the page is drawn without one, and the artist is not told
   there could have been. A page also waits for the pictures of earlier pages its brief names.
3. **Artist.** Gets every picture painted so far, its own page's first: the names, what each shows and its shape. Places them with `pen.image`. It cannot see them, so it
   labels beside them and never points inside them by eye.
4. **Cut.** The notebook finds the background, removes it, splits a sheet into pieces and trims them.
5. **Reuse.** A piece can be used by any later page or answer at no cost.

### Kinds

| Kind | What | Background |
|---|---|---|
| `sheet` | 2 to 6 separate objects on an even grid, cut into pieces | see-through |
| `cutout` | one object | see-through |
| `scene` | one full illustration, lies under everything on the page like a taped print | opaque |

### Styles

`notebook`, `isometric`, `cutaway`, `blueprint`, `papercraft`, `comic`. `auto` lets the writer pick.

### See-through or not (`transparency`)

- `auto`: a model that lists `background: transparent` is asked for it. Any other paints on one flat key colour, and Vetted cuts it out.
- `cutout`: always the key colour, also for models that could do better.
- `opaque`: never see-through. Pieces keep a paper background and are cut along the grid.

Cutting does not trust the request. If the edge of the picture is already see-through, its alpha is used. Else, if the
edge is one even colour, that colour is flooded away from the edge inwards. If it was only a frame around the key colour, that goes next. Else the picture stays opaque.

Image models put soft shadows on the background even when told not to. When the key colour is a strong one, darker shades of
it count as background too. An area closed in by an object is taken out only for a strong key colour, and only when it has
enough of the bright colour itself: a dark purple part of an object stays, and so does a white one on a white background.

### Splitting a sheet

After the background is gone, connected shapes are found. Each belongs to the grid cell its middle is in, so an object that
leans over a line is not cut and a neighbour does not leak in. Shapes that run together across cells are split at the lines.
Each piece is trimmed to its own box. A cell with nothing in it gives no piece, and the page shows a pen box with the name.

The model may use another grid than it was asked for. When objects share cells or stand on the lines, and there are as many
as were asked for, they are named in reading order. When the number is wrong too, no name can be trusted: every name of that
sheet becomes a pen box. A wrong picture under a name is worse than none.

## Cost, consent, privacy

Off by default **(call)**: it spends money and sends something new. Turning it on asks once, saying what is sent (the
brief for the picture with the title and narration of its page, written by the AI from the reader's code, result files and question, known secrets removed) and that it costs credits.
Default model `google/gemini-nano-banana-3`: real transparency, at the image price per token of the cheapest Gemini model.
Nothing depends on the model: only settings it lists are sent, 2K among them. After each picture its real cost (`usage.cost`)
is added up. When that plus the dearest picture so far passes $0.50, the story asks for no more. A picture without a price
counts as $0.15.

## The brief

A picture is as good as its prompt, and a model that knows the purpose paints better. So the painter gets a whole brief: what the
picture is for; the story's title and art direction and the page's title and narration (`art.about`, added by `session.js` when it is painted, never saved);
the `idea` to get across; what each object stands for (`means`); then subject, composition, style, background. Technical words belong in
`idea` and `means`. `look` stays in everyday words, because it is painted as it stands.

## What went wrong first

A review of a decision-tree model got three saplings in a crate, on hot pink tiles. The writer had asked for "branching decision trees",
and an image model takes words literally. So the writer is told to paint how an idea works and not its name, and `readArt`
drops a part that names a diagram: the pen draws those. The tiles came from a model that put white frames around its key colour;
the cutter now takes off a frame, and lines between objects, before the colour itself.

## Failure

Two failures in a row, or one that will not go away (401, 402, 403, 404), end the painting for that story, with one notice.
A picture painted for a first page that the final script then dropped counts towards the most a story may have.
Reopening a saved story paints nothing for pages already drawn. Only if a picture's file is gone are the pages that used it
drawn again, and the picture painted again. A picture larger than 20 MB is refused.

## Interfaces (fixed; every part builds against these)

**Picture as the writer sends it**, on a page: `"picture": {"kind","style","shape","why","idea","parts":[{"name","means","look"}]}`

**Picture once read** (`scene.art`, plain JSON, saved with the story):
`{ kind: 'sheet'|'cutout'|'scene', style, shape: 'wide'|'square'|'tall', seeThrough: boolean, idea?, parts: [{ name, look, means? }] }`
`name` matches `/^[a-z][a-z0-9-]{0,30}$/` and is unique in the story (a later duplicate is dropped).

**Painted** (`scene.picture`, never in story.json): a `Buffer`. The picture's id is its scene's id. In a snapshot the scene has `painted: true` instead.

**`src/story/pictures.js`** exports
- `STYLES`: `{ [id]: { label, prompt } }`; `TRANSPARENCY = ['auto', 'cutout', 'opaque']`; `DEFAULT_MODEL`
- `readArt(raw, { style, transparency }, taken: Set) -> art | null` (adds the names it keeps to `taken`)
- `gridOf(art) -> { cols, rows, count }`: 1→1x1, 2→2x1, 3-4→2x2, 5-6→3x2
- `picturePrompt(art, native: boolean) -> string`
- `openRouterImageModels() -> Promise<[{ id, name, seeThrough, ratios: string[], formats: string[] }]>`
- `openRouterPicture(art, { apiKey, model, models, transparency }, signal) -> Promise<Buffer>`; errors are `Error('OpenRouter: …')`, with `final: true` when trying again is no use

**`prompts.js`**: `writer(again, pictures)`, `readScript(raw, pictures)`, `readFirstPage(raw, pictures)`, `readScriptOrRequest(raw, pictures)` with
`pictures = { most, style, transparency } | null`. `artist` and `aside` stay as they are; `illustrator` and `picturedAside` are the same plus the rules for pictures.

**`session.js`**: `createStory({ ..., paint })`, `paint(art, signal) -> Promise<Buffer|null>`; `begin({ write, material, pictures })`;
`restore(saved, painted = {})` with `painted = { [sceneId]: Buffer }`; `story.painted() -> { [sceneId]: Buffer }`.

**`saved.js`**: `save(id, about, story, painted = {})` writes each picture once as `<sceneId>.picture`; `load(id) -> { about, story, painted }`.

**Host to notebook**: a `page` message may have
`pictures: [{ id, kind, seeThrough, cols, rows, names: string[], bytes: Uint8Array }]`: only those whose names the page's HTML has in quotes.

**`media/story/cutout.js`** (node and browser): `cutPieces({ data, width, height }, { cols, rows, count, seeThrough }) -> [{ data, width, height, cut: boolean } | null]`, one for each cell in reading order.

**Notebook to page**: `boot.pictures: { [name]: { src: dataUrl, w, h, kind, cut } | null }`. `null`: it was painted, but this piece could not be read.

**Page**: `pen.image(name, x, y, w, h, opts)` returns a thing like any other. It fits inside the box, whole and centred, and the
thing's box is the picture as fitted. `opts.label` is written under it. A name not in `boot.pictures` throws; `null` draws a pen box with the name.
`pen.flow` nodes may have `picture: name`.

**Settings** (`agentReview.images.*`, application scope): `enabled` (false), `model`, `style` (`auto`), `transparency` (`auto`), `perStory` (3, 1 to 8).
Key: the secret `agentReview.voice.openRouterKey`, shared with the voice.

**Sidebar**: `ai` state has `images: { enabled, model, models, style, styles: [{id,label}], transparency, perStory, hasKey }`; actions
`saveImages { enabled, model, style, transparency, perStory, apiKey }`, `loadImageModels`, and the existing `clearVoiceKey`.

## Verification

Unit tests with made-up pixels, fake fetch and fake providers. The real notebook and locked page in Chromium with a synthetic
sheet, light and dark. A real Gemini picture needs the reader's key and money, so that is offered, not assumed.
