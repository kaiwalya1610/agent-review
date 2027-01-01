'use strict';
// Painted pictures: cutting them into pieces (on made-up pixels), and placing the pieces on a page.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { cutPieces } = require('../media/story/cutout');

const KEY = [255, 0, 255];
function sheet(width, height, noise = 10, colour = KEY) {
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 3;
  const jitter = () => (seed = (seed * 16807) % 2147483647) % (noise * 2 + 1) - noise;
  for (let p = 0; p < data.length; p += 4) data.set([...colour.map(v => v + (noise ? jitter() : 0)), 255], p);
  return { data, width, height };
}
// Paints where inside(x, y) holds, smoothing the border as a real picture would.
function draw({ data, width, height }, rgb, inside) {
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let hit = 0;
    for (const dx of [.125, .375, .625, .875]) for (const dy of [.125, .375, .625, .875]) hit += inside(x + dx, y + dy);
    if (!hit) continue;
    const p = (y * width + x) * 4, t = hit / 16;
    for (let c = 0; c < 3; c++) data[p + c] = data[p + c] * (1 - t) + rgb[c] * t;
    data[p + 3] = Math.max(data[p + 3], t * 255);
  }
}
const circle = (cx, cy, r) => (x, y) => Math.hypot(x - cx, y - cy) <= r;
const rect = (x0, y0, x1, y1) => (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
const disc = (img, cx, cy, r, rgb) => { draw(img, [255, 255, 255], circle(cx, cy, r)); draw(img, rgb, circle(cx, cy, r - 8)); };
const at = (piece, x, y) => [...piece.data.subarray((y * piece.width + x) * 4, (y * piece.width + x) * 4 + 4)];
const near = (got, want, slack, what) => assert.ok(Math.abs(got - want) <= slack, `${what}: ${got}, expected about ${want}`);
const FOUR = { cols: 2, rows: 2, count: 4, seeThrough: true };
const COLOURS = [[30, 90, 200], [40, 160, 80], [220, 140, 20], [60, 60, 60]];

test('four discs on noisy magenta come out whole, with see-through corners and no magenta on the rim', () => {
  const img = sheet(400, 400);
  COLOURS.forEach((c, i) => disc(img, 100 + (i % 2) * 200, 100 + Math.floor(i / 2) * 200, 60, c));
  const before = img.data.slice(), got = cutPieces(img, FOUR);
  assert.deepEqual(img.data, before); // the input is left as it was
  assert.equal(got.length, 4);
  got.forEach((p, i) => {
    assert.equal(p.cut, true);
    near(p.width, 124, 2, 'width'); near(p.height, 124, 2, 'height');
    assert.equal(at(p, 0, 0)[3], 0);
    assert.equal(at(p, p.width - 1, p.height - 1)[3], 0);
    assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [...COLOURS[i], 255]);
    for (let q = 0; q < p.data.length; q += 4) if (p.data[q + 3]) assert.ok(Math.hypot(...KEY.map((v, c) => p.data[q + c] - v)) > 180, `tinted pixel ${[...p.data.subarray(q, q + 4)]}`);
  });
});

test('a closed-in sliver of the colour that was asked for goes too, also in the shade', () => {
  const img = sheet(400, 400);
  disc(img, 200, 200, 120, [30, 90, 200]);
  draw(img, [200, 28, 190], rect(150, 199, 158, 202)); // as a model painted it
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  assert.equal(at(p, 154 - 200 + (p.width >> 1), p.height >> 1)[3], 0);
});

test('the hole of a ring is see-through, and a small spot of a colour nobody asked for stays', () => {
  const GREEN = [0, 220, 0], img = sheet(400, 400, 10, GREEN);
  disc(img, 200, 200, 120, [30, 90, 200]);
  draw(img, GREEN, circle(200, 200, 40));
  draw(img, [20, 210, 20], rect(130, 199, 133, 202)); // 9 px, under 0.01% of the picture
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  const x0 = 200 - (p.width >> 1), y0 = 200 - (p.height >> 1);
  assert.equal(at(p, 200 - x0, 200 - y0)[3], 0);
  assert.deepEqual(at(p, 131 - x0, 200 - y0), [20, 210, 20, 255]);
});

test('a soft shadow on the key colour goes too, and leaves no magenta', () => {
  const img = sheet(400, 400, 4);
  for (let y = 0; y < 400; y++) for (let x = 0; x < 400; x++) { // darker towards the middle of the shadow, as a blur would be
    const dark = 1 - .5 * Math.max(0, 1 - Math.hypot(x - 215, (y - 300) * 2) / 130);
    for (let c = 0; c < 3; c++) img.data[(y * 400 + x) * 4 + c] *= dark;
  }
  disc(img, 200, 200, 100, [40, 160, 80]);
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  near(p.width, 204, 3, 'width'); near(p.height, 204, 3, 'height');
  for (let q = 0; q < p.data.length; q += 4) if (p.data[q + 3]) assert.ok(Math.min(p.data[q], p.data[q + 2]) - p.data[q + 1] <= 56, // white may keep a hint, as without a shadow
    `tinted pixel ${[...p.data.subarray(q, q + 4)]}`);
});

test('a dark purple part of an object is not taken for the shadow of the key colour', () => {
  const img = sheet(400, 400);
  disc(img, 200, 200, 120, [30, 90, 200]);
  draw(img, [130, 0, 130], circle(200, 200, 50));
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [130, 0, 130, 255]);
});

test('an object leaning over its cell line stays whole and does not leak into the neighbour', () => {
  const img = sheet(400, 200);
  draw(img, [30, 90, 200], rect(60, 60, 230, 140)); // 30 px over the line, middle in the first cell
  draw(img, [40, 160, 80], rect(280, 60, 360, 140));
  const [a, b] = cutPieces(img, { cols: 2, rows: 1, count: 2, seeThrough: true });
  near(a.width, 174, 2, 'leaning'); near(b.width, 84, 2, 'neighbour');
});

test('a sheet that came back as framed tiles of the key colour is cut around the objects, not around the tiles', () => {
  const img = sheet(400, 400, 3, [252, 252, 252]); // a white margin and white gutters, which nobody asked for
  for (const [x, y] of [[8.4, 8.4], [204.6, 8.4], [8.4, 204.6], [204.6, 204.6]]) draw(img, KEY, rect(x, y, x + 187, y + 187)); // the last tile is empty
  COLOURS.slice(0, 3).forEach((c, i) => disc(img, 102 + (i % 2) * 196, 102 + Math.floor(i / 2) * 196, 60, c));
  const got = cutPieces(img, { ...FOUR, count: 3 });
  got.forEach((p, i) => {
    near(p.width, 124, 3, 'width'); near(p.height, 124, 3, 'height');
    assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [...COLOURS[i], 255]);
    assert.ok(Math.min(...at(p, p.width >> 1, 6)) > 240, 'the white rim stays');
    for (let q = 0; q < p.data.length; q += 4) if (p.data[q + 3]) assert.ok(Math.hypot(...KEY.map((v, c) => p.data[q + c] - v)) > 180, `tinted pixel ${[...p.data.subarray(q, q + 4)]}`);
  });
});

test('lines between the objects of a sheet are taken out', () => {
  const img = sheet(400, 400);
  COLOURS.forEach((c, i) => disc(img, 100 + (i % 2) * 200, 100 + Math.floor(i / 2) * 200, 60, c));
  draw(img, [252, 252, 252], (x, y) => Math.abs(x - 200) < 4 || Math.abs(y - 200) < 4);
  cutPieces(img, FOUR).forEach((p, i) => { near(p.width, 124, 2, 'width'); near(p.height, 124, 2, 'height'); assert.deepEqual(at(p, 62, 62), [...COLOURS[i], 255]); });
});

test('a strongly coloured object on a white background is not taken for a tile', () => {
  const img = sheet(400, 400, 3, [252, 252, 252]);
  draw(img, [230, 20, 30], circle(200, 200, 150));
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [230, 20, 30, 255]);
});

test('a white object on a white background is not hollowed out', () => {
  const img = sheet(400, 400, 3, [252, 252, 252]);
  draw(img, [40, 40, 60], circle(200, 200, 120));
  draw(img, [250, 250, 250], circle(200, 200, 110));
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  assert.equal(at(p, 0, 0)[3], 0);
  assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [250, 250, 250, 255]);
});

test('a sheet on another grid than asked for is named in reading order, or not at all', () => {
  const colours = (got, size) => got.map(p => p && at(p, size, size).slice(0, 3));
  const stacked = sheet(400, 400); // asked for side by side
  disc(stacked, 210, 100, 60, COLOURS[0]); disc(stacked, 190, 300, 60, COLOURS[1]);
  assert.deepEqual(colours(cutPieces(stacked, { cols: 2, rows: 1, count: 2, seeThrough: true }), 62), COLOURS.slice(0, 2));
  const row = sheet(600, 600); // asked for as two rows
  disc(row, 100, 310, 60, COLOURS[0]); disc(row, 300, 290, 60, COLOURS[1]); disc(row, 500, 305, 60, COLOURS[2]);
  draw(row, COLOURS[2], rect(490, 220, 500, 230)); // a spark above the last one goes with it
  const got = cutPieces(row, { ...FOUR, count: 3 });
  assert.deepEqual(colours(got.slice(0, 2), 62), COLOURS.slice(0, 2));
  near(got[2].height, 149, 3, 'with its spark');
  assert.equal(cutPieces(row, FOUR).filter(Boolean).length, 0); // four were asked for: which three are these?
});

test('an object in two parts does not shift the names when another object is missing', () => {
  const img = sheet(400, 400);
  draw(img, COLOURS[0], rect(60, 40, 140, 85)); draw(img, COLOURS[0], rect(60, 110, 140, 160));
  disc(img, 300, 100, 60, COLOURS[1]); disc(img, 100, 300, 60, COLOURS[2]);
  const got = cutPieces(img, FOUR);
  near(got[0].height, 124, 2, 'both parts');
  assert.deepEqual(got.slice(1).map(p => p && at(p, 62, 62).slice(0, 3)), [COLOURS[1], COLOURS[2], null]);
});

test('two objects run together across cells are split at the line, and an empty cell gives nothing', () => {
  const img = sheet(400, 400);
  draw(img, [30, 90, 200], rect(40, 60, 360, 140));
  disc(img, 100, 300, 50, [40, 160, 80]);
  const got = cutPieces(img, FOUR);
  near(got[0].width, 164, 2, 'left half'); near(got[1].width, 164, 2, 'right half');
  assert.ok(got[2]);
  assert.equal(got[3], null);
  assert.equal(cutPieces(img, { ...FOUR, count: 2 }).length, 2);
});

test('a picture that is already see-through keeps its own alpha', () => {
  const img = sheet(200, 200);
  img.data.fill(0);
  draw(img, [250, 0, 250], circle(100, 100, 50)); // magenta on purpose: no colour is removed here
  const half = (100 * 200 + 100) * 4 + 3;
  img.data[half] = 128;
  const [p] = cutPieces(img, { cols: 1, rows: 1, count: 1, seeThrough: true });
  assert.equal(p.cut, true);
  near(p.width, 104, 2, 'width');
  assert.deepEqual(at(p, p.width >> 1, p.height >> 1), [250, 0, 250, 128]);
});

test('an uneven background, or one that is to stay, gives opaque grid crops', () => {
  const uneven = sheet(400, 200, 0);
  draw(uneven, [20, 200, 40], rect(0, 0, 200, 200));
  for (const got of [cutPieces(uneven, { cols: 2, rows: 1, count: 2, seeThrough: true }), cutPieces(sheet(400, 200), { cols: 2, rows: 1, count: 2, seeThrough: false })]) {
    for (const p of got) {
      assert.deepEqual([p.cut, p.width, p.height, p.data[3]], [false, 194, 194, 255]);
    }
  }
  const whole = sheet(137, 77), [p] = cutPieces(whole, { cols: 1, rows: 1, count: 1, seeThrough: false });
  assert.deepEqual([p.width, p.height], [137, 77]);
  assert.deepEqual(p.data, whole.data);
});

test('a full-size sheet is cut in a moment', t => {
  const img = sheet(1376, 768);
  for (let i = 0; i < 6; i++) disc(img, 230 + (i % 3) * 458, 192 + Math.floor(i / 3) * 384, 170, COLOURS[i % 4]);
  const from = performance.now(), got = cutPieces(img, { cols: 3, rows: 2, count: 6, seeThrough: true }), ms = performance.now() - from;
  t.diagnostic(`1376x768: ${Math.round(ms)} ms`);
  assert.equal(got.filter(Boolean).length, 6);
  assert.ok(ms < 4000, `${ms} ms`); // about 150 on a free machine; the room is for a busy one
});

// ---- On the page, and in the notebook ----

// The vm harnesses of story.test.js, taken from its text so there is only one copy of them.
const STORY = fs.readFileSync(path.join(__dirname, 'story.test.js'), 'utf8');
const between = (from, to) => STORY.slice(STORY.indexOf(from), STORY.indexOf(to));
const harness = (name, code, vmUsed = vm) => new Function('fs', 'path', 'vm', 'assert', '__dirname', `${code}\nreturn ${name};`)(fs, path, vmUsed, assert, __dirname);
const runKit = harness('runKit', between('const KIT_SRC', "test('a day in the results"));
const PIC = { src: 'data:image/webp;base64,AA==', w: 200, h: 100, kind: 'sheet', cut: true };
const kids = node => node.childNodes.filter(c => c.nodeType === 1);

test('pen.image fits the picture in its box, draws a box for a missing piece and throws for an unknown name', async () => {
  const { ctx, posted, roughCalls, pageEl } = await runKit({
    boot: { pictures: { cog: PIC, lost: null, photo: { ...PIC, kind: 'cutout', cut: false }, hall: { ...PIC, w: 160, h: 90, kind: 'scene', cut: false } } },
    drawing: [
      '__out.cog = pen.image("cog", 100, 100, 300, 200).box;',
      '__out.photo = pen.image("photo", 500, 100, 300, 184, { label: "Print" }).box;',
      '__out.lost = pen.image("lost", 10, 20, 30, 40).box;',
      '__out.hall = pen.image("hall", 0, 0, 1280, 720).now();',
      'const L = pen.layer(); L.image("hall", 0, 0, 200, 100); L.clear(); L.image("hall", 0, 0, 200, 100);',
      'pen.flow({ nodes: [{ id: "a", picture: "cog", text: "Cog" }, { id: "b", text: "Box" }], edges: [{ from: "a", to: "b" }] });',
    ],
  });
  assert.deepEqual(posted.filter(m => m.type === 'broke'), []);
  const out = JSON.parse(JSON.stringify(ctx.__out));
  assert.deepEqual(out.cog, { x: 100, y: 125, w: 300, h: 150 });
  assert.deepEqual(out.photo, { x: 491, y: 91, w: 318, h: 202 }); // 300 x 150 fitted, 9 px of border and 34 for the label
  assert.deepEqual(out.lost, { x: 10, y: 20, w: 30, h: 40 });
  assert.ok(roughCalls.some(c => c.kind === 'rectangle' && c.args[0] === 10));
  assert.deepEqual(out.hall, { x: -9, y: -9, w: 1298, h: 738 });
  const [art, ink] = kids(pageEl);
  assert.equal(art.getAttribute('id'), 'pen-scenes');
  const [hall, layer] = kids(art);
  assert.equal(hall.className, 'print');
  assert.equal(kids(layer).length, 1); // clearing a layer clears what it put behind the page
  assert.deepEqual(kids(ink).map(g => g.className).filter(c => /print|cutout/.test(c)), ['cutout shape', 'print shape', 'cutout shape']);

  const bad = await runKit({ boot: { pictures: { cog: PIC } }, drawing: ['pen.image("wheel", 0, 0, 10, 10);'] });
  assert.match(bad.posted.find(m => m.type === 'broke').error, /There is no picture "wheel". Available: cog/);
  assert.deepEqual(kids(bad.pageEl).map(n => n.getAttribute('id')), ['ink'], 'without a scene there is no layer for one');
});

// A notebook whose picture decoding is finished by hand.
function notebook() {
  const decoding = [], asked = [];
  const extra = {
    cutout: { cutPieces: (image, o) => (asked.push(o.count), [{ data: new Uint8ClampedArray(4), width: 1, height: 1, cut: true }, null]) },
    createImageBitmap: () => new Promise((resolve, reject) => decoding.push({ resolve: () => resolve({ width: 1, height: 1 }), reject })),
    ImageData: class {},
  };
  const nb = harness('runNotebook', between('const NOTEBOOK_SRC', "test('1.10a"), {
    createContext(o) {
      const make = o.document.createElement;
      o.document.createElement = tag => Object.assign(make(tag), tag === 'canvas' && { getContext: () => ({ drawImage() {}, getImageData: () => ({}), putImageData() {} }), toDataURL: () => 'data:image/webp;base64,AA==' });
      return vm.createContext(Object.assign(o, extra));
    },
    runInContext: vm.runInContext,
  })();
  nb.loadStory([{ id: 'cover', title: 'Cover', beats: [{ say: 'open' }] }, { id: 'p1', title: 'One', beats: [{ say: 'alpha' }] }]);
  const page = (v, pictures) => nb.host({ type: 'page', scene: 'p1', html: `pen.image('cog'); pen.image("gone")`, code: {}, data: { v }, pictures });
  const frames = () => nb.$('sheet').children.filter(c => c.tagName === 'IFRAME');
  const boot = () => JSON.parse(/id="boot">(.*?)<\/script>/.exec(frames().at(-1).srcdoc)[1]);
  return { ...nb, page, frames, boot, decoding, asked };
}
const SHEET = id => [{ id, kind: 'sheet', seeThrough: true, cols: 2, rows: 1, names: ['cog', 'gone', 'unused'], bytes: new Uint8Array(4) }];
const settle = () => new Promise(done => setImmediate(done));

test('a page without pictures is set at once; one with pictures gets the pieces it names, each cut once', async () => {
  const nb = notebook();
  nb.page('plain');
  assert.equal(nb.frames().length, 1);
  assert.deepEqual(nb.boot().pictures, {});
  nb.page('first', SHEET('p1'));
  assert.equal(nb.frames().length, 1);
  nb.decoding[0].resolve();
  await settle();
  assert.deepEqual(nb.boot().pictures, { cog: { src: 'data:image/webp;base64,AA==', w: 1, h: 1, kind: 'sheet', cut: true }, gone: null });
  nb.page('again', SHEET('p1'));
  await settle();
  assert.equal(nb.decoding.length, 1);
  assert.deepEqual(nb.asked, [3]); // one cell for each name
  assert.equal(nb.boot().data.v, 'again');
  nb.page('broken', SHEET('p9'));
  nb.decoding[1].reject(new Error('not a picture'));
  await settle();
  assert.deepEqual(nb.boot().pictures, { cog: null, gone: null });
});

test('an older page whose picture is cut later does not replace a newer one', async () => {
  for (const newer of [undefined, SHEET('b')]) {
    const nb = notebook();
    nb.page('old', SHEET('a'));
    nb.page('new', newer);
    nb.decoding[1]?.resolve();
    nb.decoding[0].resolve();
    await settle();
    assert.equal(nb.frames().length, 1);
    assert.equal(nb.boot().data.v, 'new');
  }
});
