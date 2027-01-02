# Openverse objects, painted diagrams and sounds in stories

Status: approved and built on 2027-01-02. Replaces the parts of `2026-12-31-story-pictures-design.md` that it names.
Calls made without asking are marked **(call)**.

## Intent

Use each source for what it is good at. Openverse has millions of free, openly licensed images, so an ordinary padlock or
mailbox need not be generated. The image model makes what nobody else has: an intricate diagram of the reader's own project,
in 3D or cut open, with its labels. Simple drawings stay with the pen.

| What the page needs | Who makes it |
|---|---|
| A simple flow, a chart of real data, anything that moves or is touched | Pen |
| An ordinary object or icon | Openverse; the pen when nothing fits |
| An intricate diagram of this project | Image model, labels included |
| A short sound | A small set that ships with Vetted |

## Decided by the reader of this design

- The image model is for complicated diagrams only, not for basic assets.
- It writes the labels itself. Modern models are trusted to do that: no pen labels on top, no proofreading step.
- The pen points at each part of a diagram as the narrator mentions it.
- Stock images: search, then a model that reads images picks the best match or none.

## Goals

- A diagram that looks better than boxes and arrows and names the real parts of the project.
- No wrong stock picture. None is better than a poor one.
- Nothing here can stop or break a story.

## Not goals

- Live audio search, background music, video or 3D files. Openverse holds only images and audio.
- Pictures in the code tour or the sidebar.
- Editing a diagram, or paying for a second try.
- Licences that require credit. Only CC0 and public domain are searched.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| Take the top result | First match for the search word | Simple, but "conveyor belt" gives an airport photo |
| **Search, then look (picked)** | Six matches, a model picks one or none | Better matches; one small request per object, needs the OpenRouter key |
| Fixed library | Hundreds of checked images in the extension | Instant and offline, but misses anything unusual and takes long to sort |

Sounds use the fixed library way, because about 15 cover most stories.

## What was measured (2027-01-02)

- Anonymous Openverse limits: **10 searches a day**, 100 requests a minute, 20,000 thumbnails a day.
- "server rack" with `category=illustration` had 1 result, so category may order results but never filter them.
- `filetype`, `width` and `height` are often null, and results can be SVG or EPS.
- `/v1/images/{id}/thumb/` returned JPEG or PNG for all three images tried, 600 px by default. With
  `?full_size=true&compressed=false` it gave up to 1300 px. Not tried: an original that is an SVG.
- A see-through PNG can come back as a JPEG with its background filled in.

## How it works

### 1. Writer

A page of the script may carry two optional fields, only when pictures are on. They replace `picture`.

```json
"diagram": {
  "name": "checkout-map", "style": "isometric", "shape": "wide",
  "why": "what the pen could not do here",
  "idea": "what the reader must understand from it",
  "look": "the whole arrangement: what stands where, how parts connect, viewpoint, light",
  "parts": [{ "name": "gateway", "label": "API Gateway", "look": "a toll gate with a striped barrier", "means": "the rate limiter" }]
},
"objects": [{ "name": "lock", "find": "padlock", "shows": "one closed padlock" }]
```

- `name` follows today's rule (`/^[a-z][a-z0-9-]{0,30}$/`, unique in the story, a later duplicate is dropped). Part names are
  unique inside their diagram.
- A diagram has 4 to 12 parts and a `why`; otherwise it is dropped **(call)**. At most `perStory` diagrams in a story, one per page.
- `label` is at most 40 characters and is painted exactly as written. It uses real names from the evidence.
- `find` is one to three everyday English words. At most 3 objects on a page and 6 in a story **(call)**.
- All of these pass through `redactText` before they are cut short, as `readArt` does now.

The rules the writer gets change to match. Ask for a diagram when the structure has depth, nesting or many parts that work
together. Never for a simple flowchart, a chart of data, or anything that has to move. `draw` says which part is pointed at on
which beat. Objects are for plain things that need no explaining. The `DIAGRAM` filter and the "nothing exact, no words" rules go.

### 2. Get the assets

Before a page is drawn, its own assets are made, and those of earlier pages that its `draw` names. Two queues, so that a
quick search never waits behind a diagram that takes three minutes:

- **Diagrams**, one at a time: paint, then locate.
- **Objects**, one at a time: saved copy, else search, pick, fetch.

### 3. Paint a diagram

`picturePrompt` becomes a diagram brief: purpose, idea, arrangement, one line per part with its label in quotes, style. Its
text section says: write exactly these labels, spelled exactly so, each once, large and clear, next to or on its part, and no
other words. Lines that forbid words or keep a side empty for handwriting go. A diagram is always opaque and fills the frame.

### 4. Locate its parts

One request to a model that reads images returns a box for each part, label included, or nothing for a part it cannot find.
Boxes are kept as fractions of the whole image (0 to 1). One that is outside the image, empty, or larger than 90% of it is dropped.

The model is a constant in the code **(call)**: `google/gemini-3.8-flash` with low reasoning effort. In the trial it boxed all 8 parts of a real
diagram with their labels in every run, in 5 to 9 seconds for about half a cent. `google/gemini-3.5-flash-lite` left most labels out.
Box order is `[top, left, bottom, right]` from 0 to 1000.

If locating fails, the diagram is still shown, and the artist is told that it can only point at the whole.

### 5. Find an object

1. **Saved copy.** Kept for all stories, by search words in lower case: the six candidates, and what was picked for each `shows`.
   The same `find` and `shows` costs nothing. The same `find` with another `shows` picks again from those six, without a new search **(call)**,
   so a broken padlock never gets the picture of a closed one. An entry is searched afresh after 30 days, except for a picture already found.
   A network error or a limit is never kept. Above 300 entries the oldest goes.
2. **Search** once: `q`, `license=cc0,pdm`, `page_size=20`, adult results left out (the API's default). Results marked sensitive are dropped. Illustrations go
   first, then the rest, and the first six are taken.
3. **Pick.** Their thumbnails go to the same image-reading model with `find` and `shows`. It answers with an index or none, and
   one sentence on what the picture shows. It is told to prefer one whole object on a plain background and to refuse readable
   words, logos and recognisable people.
4. **Fetch** the full size through the same thumbnail address; the thumbnail itself if that fails. Only `api.openverse.org` is contacted, never the
   sites that host the originals. `isPicture` and the 20 MB limit apply.
5. **Cut** in the notebook with today's `cutPieces`, as a 1 by 1 see-through piece. A photo with a busy background stays a framed print.

Most icons are dark, so in the dark theme an object that was cut out gets a light paper tile behind it.

### 6. Artist

It is told only about assets that exist:

- diagram: `{ name, kind: 'diagram', shape, shows: idea, parts: [{ name, label }] }`, with located parts only
- object: `{ name, kind: 'object', shape, shows }`, with the picker's sentence, at most 160 characters

`paintedRules` changes: a diagram is the main thing on its page (about 1100 by 619 when wide), already has its labels, and must
not be labelled again. When the narrator mentions a part, mark that part on that beat:

```js
const map = pen.image("checkout-map", 90, 40, 1100, 620);
pen.mark(map.part("gateway"), "circle", { beat: 1, until: 1 });
pen.mark(map.part("queue"), "spotlight", { beat: 2, until: 2 });
```

`map.part(name)` gives something every pen call can aim at, also after the diagram moves. An unknown name throws, so
the page is mended once like any other mistake. `spotlight` is a new kind of mark: it dims the rest of the picture.

When the reader circles something on a diagram and asks about it, the labels of the located parts inside the circle are sent with
the question, as the words on a page are today **(call)**. Painted labels are not text, so without this the answer would have to guess.

### 7. Sounds

About 15 short effects (page turn, click, stamp, error thud, bell and so on), all CC0, at most 500 KB together, in
`media/story/sounds/`. `SOURCES.md` there lists the title, author, link and licence of each. The user listens to all of them before a release.

- A beat may have `"sound": "stamp"`, a name from the fixed list; anything else is dropped. The writer is told that most beats have none.
- The notebook plays it, not the locked page, which cannot load media. The bytes are sent once with the kit and played from a `blob:` address, as clips are.
- It plays once when the narration of a beat starts, at about a third of the narrator's volume. Not when the reader goes back, resumes
  after a pause or reads with the voice off **(call)**.
- Setting `agentReview.story.sounds`, on by default **(call)**. It does not depend on pictures: it is free and offline.

## What is kept

- `scene.art` is only the plan: `{ diagram?, objects? }`. `setScript` compares it to decide whether page 1 can stay, so results never go in it.
- `scene.assets` has the results by name: `{ kind, shape, shows, boxes?, source? }` in `story.json`, and the bytes in
  `<sceneId>-<name>.picture`. `source` is the title, page link and licence from Openverse, which does not guarantee its licence labels.
- `beats[].sound` has to survive `readBeats` and both uses of `words()`, or page 1 never matches and is paid for twice.
- **Stories saved by 0.10.0** still open with their `sheet`, `cutout` and `scene` pictures from `<sceneId>.picture`. A page of such a story whose
  picture is missing or was never painted is drawn by pen.

## What goes away

The image model no longer paints sheets, single objects or scenes. That removes their prompts, the see-through and key-colour
requests, and the `agentReview.images.transparency` setting. `cutout.js` stays for Openverse objects and old stories.

## Openverse key

Ten searches a day are enough for a few stories, and saved copies help. Openverse has no sign-up page, only a request, so the
pictures card gets **Get more searches**: the reader types an email, Vetted registers an app named `Vetted` with a random ending, keeps the client id and secret in
SecretStorage, and asks them to click the link in the email. Until they do, the anonymous limit applies. Tokens come from `/v1/auth_tokens/token/`
(form encoded), stay in memory, and are fetched again when they expire. If that fails, Vetted searches without one. No shared secret ever ships in the extension.

## Cost, consent, privacy

- Pictures stay off by default and need the OpenRouter key. That covers objects too, since picking uses it.
- The 50 cent limit for a story now counts painting, locating and picking. A locate or pick without a price counts as 1 cent.
  For a reader whose OpenRouter key uses their own provider key, `usage.cost` is 0 and the provider's price is counted instead. A painting is counted before it is sent.
- **Sent to OpenRouter:** the diagram's brief with real names from the project, the painted diagram, and the thumbnails to choose from.
- **Sent to Openverse:** the search words, and the email if the reader asks for more searches. Nothing else from the project.
- The consent text, README and setting descriptions say so. Anyone who turned pictures on before is asked again once, when their
  next story starts. If they say no, pictures are switched off and the story goes on.

## Failure

| What fails | What happens |
|---|---|
| Painting | As today: two failures in a row, or a final one, end diagrams for the story, with one notice |
| Locating | The diagram is shown; the pen marks only the whole |
| Nothing fits, or picking fails | The page is drawn by pen |
| Openverse says 429 | No more searches for this story; one notice that mentions **Get more searches** |
| Openverse cannot be reached twice in a row | No more searches for this story; only logged |
| A sound cannot be played | Silence |

Failures of objects and of diagrams are counted apart.

## Parts

| File | Job |
|---|---|
| `src/story/pictures.js` | Read a diagram request, write its brief, paint it |
| `src/story/look.js` (new) | The two requests to the image-reading model: `locate` and `choose` |
| `src/story/openverse.js` (new) | Search, fetch, key and the saved copies |
| `src/story/prompts.js` | New rules for writer and artist, `objects`, `sound` |
| `src/story/session.js`, `saved.js` | Assets by name, two queues, files |
| `media/story/kit.js`, `kit.css` | `part()`, `spotlight`, the light tile, labels inside a circle |
| `media/story/notebook.js`, `src/story/panel.js` | Cutting objects, playing sounds |
| `src/extension.js`, `src/sidebar-client.js`, `package.json`, `README.md` | Spending, consent, settings, card, texts |

## Order of work

1. **Spike, with the user's OK since it costs a few cents of their credits.** Paint one real labelled diagram of this repository, locate its parts with both
   candidates, and lay the boxes over it. This settles the model and the order of box coordinates. Gemini models often answer
   `[top, left, bottom, right]` from 0 to 1000. If the boxes are poor with both, stop and talk before building the pointing.
2. Assets by name in session and storage, with old stories still opening.
3. Diagrams, pointing, then objects, then sounds.
4. Settings, consent, README.

## Verification

- Unit tests with a fake fetch and recorded Openverse answers; tests never call the real service.
- Tests that pin the old behaviour (no words, no diagrams, sheets, transparency) are changed on purpose, not deleted unseen.
- Page 1 is kept between the early and final script when it has a diagram, an object and a sound.
- A story saved by 0.10.0 opens unchanged.
- The real notebook in Chromium, light and dark: marks land on the parts, also after the diagram moves; a dark icon can be seen; a sound plays once.
- One real story end to end with the user's key, if they agree.

## Left to the builder

Exact wording of the prompts, look of the spotlight and tile, which sounds within the list, and names of internal functions.
