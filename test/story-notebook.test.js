'use strict';
// Pointing at the parts of a painted diagram, the spotlight, the tile behind an object, and the sounds of a story.
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const { cutPieces } = require('../media/story/cutout');
const { loadKit } = require('../src/story/panel');

// The vm harnesses of story.test.js, taken from its text so there is only one copy of them.
const STORY = fs.readFileSync(path.join(__dirname, 'story.test.js'), 'utf8');
const between = (from, to) => STORY.slice(STORY.indexOf(from), STORY.indexOf(to));
const harness = (name, code, vmUsed = vm) => new Function('fs', 'path', 'vm', 'assert', '__dirname', `${code}\nreturn ${name};`)(fs, path, vmUsed, assert, __dirname);
const runKit = harness('runKit', between('const KIT_SRC', "test('a day in the results"));

const SRC = 'data:image/webp;base64,AA==';
const MAP = { src: SRC, w: 1000, h: 500, kind: 'diagram', cut: false, boxes: {
  gate: { label: 'API Gateway', box: [.1, .2, .2, .4] },
  book: { label: 'Notebook', box: [.5, .4, .4, .5] },
  page: { label: 'Locked Page', box: [.6, .5, .1, .1] },
} };
const plain = v => JSON.parse(JSON.stringify(v));
const all = (node, sel) => node.querySelectorAll(sel);
const broke = posted => posted.filter(m => m.type === 'broke');

test('a part of a diagram is a target the pen follows, also when marked after the diagram moved', async () => {
  const { ctx, posted, pageEl } = await runKit({
    boot: { pictures: { map: MAP } },
    drawing: [
      'const map = pen.image("map", 100, 100, 1000, 500); const gate = map.part("gate");',
      '__out.box = gate.now();',
      'const before = pen.mark(gate, "circle"); pen.link(gate, map.part("page"));',
      'map.move(30, -20, 0);',
      'const after = pen.mark(gate, "circle");',
      '__out.moved = gate.now(); __out.after = after.now(); __out.before = before.at;',
      'map.move(40, -20, 0); __out.both = [before.at, after.at];',
    ],
  });
  assert.deepEqual(broke(posted), []);
  const out = plain(ctx.__out);
  assert.deepEqual(out.box, { x: 200, y: 200, w: 200, h: 200 });
  assert.deepEqual(out.moved, { x: 230, y: 180, w: 200, h: 200 });
  assert.deepEqual([out.after.x, out.after.y], [216, 166]); // a circle starts 14 px out, where the part is now
  assert.deepEqual(out.before, [30, -20]);
  assert.deepEqual(out.both, [[40, -20], [10, 0]]);
  // Behind the page, like a scene, with its frame, and marks keep clear of it.
  const [art] = pageEl.children;
  assert.equal(art.getAttribute('id'), 'pen-scenes');
  assert.equal(art.children[0].className, 'print shape');
});

test('an unknown part breaks the page; a lost picture or one without boxes stands for its parts', async () => {
  const bad = await runKit({ boot: { pictures: { map: MAP } }, drawing: ['pen.image("map", 0, 0, 100, 100).part("constructor");'] });
  assert.match(broke(bad.posted)[0].error, /There is no part "constructor". Available: gate, book, page/);
  const { ctx, posted } = await runKit({
    boot: { pictures: { lost: null, bare: { ...MAP, boxes: {} }, none: { ...MAP, boxes: undefined } } },
    drawing: ['__out.same = ["lost", "bare", "none"].map(n => { const it = pen.image(n, 10, 20, 300, 200); pen.mark(it.part("gate"), "spotlight"); return it.part("gate") === it; });'],
  });
  assert.deepEqual(broke(posted), []);
  assert.deepEqual(plain(ctx.__out.same), [true, true, true]);
});

const spots = pageEl => all(pageEl, '.spot').map(g => ({ in: g.parentElement.getAttribute('id'), view: plain(g.children[0].attrs), d: g.children[0].children[0].attrs.d, g }));

test('a spotlight on a part dims only its diagram; on anything else the page, whose hole alone follows', async () => {
  const { posted, pageEl, ctx } = await runKit({
    boot: { pictures: { map: MAP } },
    drawing: [
      '__out.map = pen.image("map", 100, 100, 1000, 500); const box = pen.box(20, 20, 100, 50);',
      '__out.a = pen.mark(__out.map.part("gate"), "spotlight", { beat: 1, until: 1, click: () => {}, drag: true });',
      '__out.b = pen.mark(box, "spotlight"); __out.map.move(50, 0, 0); box.move(200, 0, 0);',
    ],
  });
  assert.deepEqual(broke(posted), []);
  const [onPart, onPage] = spots(pageEl);
  assert.equal(onPart.in, 'pen-scenes'); // over the diagram, under the pen's own lines
  assert.deepEqual([onPart.view.x, onPart.view.y, onPart.view.width, onPart.view.height], ['91', '91', '1018', '518']);
  assert.deepEqual(plain(ctx.__out.a.at), [50, 0]);
  assert.equal(onPart.g.dataset.beat, '1-1');
  assert.equal(onPart.g.className, 'spot off'); // not yet at its beat, and no hit, grab or shape
  assert.equal(onPage.in, 'ink');
  assert.deepEqual([onPage.view.width, onPage.view.height], ['1920', '1080']);
  assert.deepEqual(plain(ctx.__out.b.at), [0, 0]); // the sheet stays
  assert.ok(onPage.d.includes('M226 8h'), onPage.d); // the hole is where the box is now: 220 - 12 + 18, 20 - 12
});

test('a spotlight made by a layer has the layer\'s beats and goes when the layer is cleared', async () => {
  const { posted, pageEl, ctx } = await runKit({
    boot: { beat: 0, pictures: { map: MAP } },
    drawing: ['const map = pen.image("map", 0, 0, 1000, 500); __out.L = pen.layer({ beat: 1 }); __out.L.mark(map.part("gate"), "spotlight");'],
  });
  assert.deepEqual(broke(posted), []);
  const [spot] = all(pageEl, '.spot');
  assert.equal(spot.parentElement.dataset.beat, 1);
  assert.equal(spot.parentElement.className, 'off');
  ctx.__out.L.clear();
  assert.equal(all(pageEl, '.spot').length, 0);
});

test('a spotlight lasts for its own beat, so that two in a row never dim each other', async () => {
  const { pageEl } = await runKit({
    boot: { pictures: { map: MAP }, beats: 3 },
    drawing: ['const map = pen.image("map", 0, 0, 1000, 500); pen.mark(map.part("gate"), "spotlight", { beat: 1 }); pen.mark(map.part("book"), "spotlight", { beat: 2 });'],
  });
  assert.deepEqual(all(pageEl, '.spot').map(g => g.dataset.beat), ['1-1', '2-2']);
});

test('a spotlight on the whole diagram dims the page around it', async () => {
  const { pageEl } = await runKit({ boot: { pictures: { map: MAP } }, drawing: ['pen.mark(pen.image("map", 100, 100, 1000, 500), "spotlight");'] });
  assert.equal(spots(pageEl)[0].view.width, '1920');
});

test('what is circled on a diagram starts with the labels of its parts', async () => {
  const { posted, ctx, emit } = await runKit({
    boot: { pictures: { map: MAP } },
    beforeRun: ({ doc }) => { doc.createTreeWalker = () => ({ nextNode: () => false }); },
    drawing: ['__out.map = pen.image("map", 0, 0, 1018, 518);'], // the picture then lies at 9, 9, 1000 x 500
  });
  const circle = rect => { emit('message', { source: ctx.parent, data: { kit: { type: 'textIn', id: 1, rect } } }); return posted.at(-1).text; };
  assert.equal(circle({ x: 100, y: 100, w: 220, h: 220 }), 'API Gateway'); // its middle is inside
  assert.equal(circle({ x: 650, y: 280, w: 30, h: 20 }), 'Locked Page'); // only the circle's middle: the smallest of the two it is in
  assert.equal(circle({ x: 500, y: 200, w: 450, h: 300 }), 'Locked Page, Notebook');
  assert.equal(circle({ x: 1100, y: 600, w: 50, h: 50 }), '');
  ctx.__out.map.show(false);
  assert.equal(circle({ x: 100, y: 100, w: 220, h: 220 }), '');
});

test('an object that was cut out has a tile for the dark theme; old cutouts have none', async () => {
  const object = { src: SRC, w: 100, h: 100, kind: 'object', cut: true };
  const { posted, pageEl, ctx } = await runKit({
    boot: { pictures: { lock: object, print: { ...object, cut: false }, old: { ...object, kind: 'cutout' } } },
    drawing: ['__out.box = pen.image("lock", 100, 100, 200, 200).box; pen.image("print", 0, 0, 50, 50); pen.image("old", 0, 0, 50, 50);'],
  });
  assert.deepEqual(broke(posted), []);
  assert.equal(all(pageEl, 'rect').filter(r => r.getAttribute('class') === 'tile').length, 1);
  assert.equal(all(pageEl, 'rect').filter(r => r.getAttribute('class') === 'mat').length, 1);
  assert.deepEqual(plain(ctx.__out.box), { x: 90, y: 90, w: 220, h: 220 });
});

// ---- The notebook ----

// The harness of story.test.js, with a blob: URL that tells the sounds and clips apart, and a fake picture decoder.
function notebook({ sounds = true, voice = true } = {}) {
  const extra = {
    URL: { createObjectURL: blob => `blob:${blob.o?.type}:${blob.a[0][0]}`, revokeObjectURL() {} },
    Blob: class { constructor(a, o) { this.a = a; this.o = o; } },
    cutout: { cutPieces }, ImageData: class {},
    createImageBitmap: async () => ({ width: 20, height: 10 }),
  };
  const nb = harness('runNotebook', between('const NOTEBOOK_SRC', "test('1.10a"), {
    createContext(o) {
      const make = o.document.createElement;
      o.document.createElement = tag => Object.assign(make(tag), tag === 'canvas' && { getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(800), width: 20, height: 10 }), putImageData() {} }), toDataURL: () => SRC });
      return vm.createContext(Object.assign(o, extra));
    },
    runInContext: vm.runInContext,
  })();
  nb.story = (at, { clips = true } = {}) => {
    nb.host({ type: 'kit', js: '', css: '', rough: '', d3: '', fonts: '', sounds: { stamp: new Uint8Array([1]), bell: new Uint8Array([2]) } });
    const beats = [{ say: 'one', sound: 'stamp' }, { say: 'two', sound: 'bell' }, { say: 'three', sound: 'nope' }];
    nb.host({ type: 'story', story: { question: 'q', title: 't', ideas: [], scenes: [{ id: 'cover', title: 'Cover', beats: [{ say: 'open', sound: 'stamp' }] }, { id: 'p1', title: 'One', beats }] }, voice: { on: voice, rate: 1, rates: [1], label: 'x' }, at: at || { scene: 'cover', beat: 0 } });
    if (clips) for (let i = 0; i < 3; i++) nb.clip(`p1:${i}`);
    nb.clip('cover:0');
    if (sounds) nb.host({ type: 'sounds', on: true });
  };
  nb.clip = key => nb.host({ type: 'clip', key, audio: new Uint8Array([9]) });
  nb.played = () => nb.audios.filter(a => a.url.startsWith('blob:audio/flac')).map(a => a.url.slice(-1) === '1' ? 'stamp' : 'bell');
  nb.start = () => nb.$('start').onclick();
  nb.next = () => nb.$('next').onclick();
  return nb;
}

test('a sound plays once, quietly, when the narration of a beat starts going forward', () => {
  const nb = notebook();
  nb.story();
  assert.deepEqual(nb.played(), []);
  nb.start();
  assert.deepEqual(nb.played(), ['stamp']);
  assert.equal(nb.audios.at(-1).volume, .33);
  nb.mountReady('p1');
  nb.next(); nb.next();
  assert.deepEqual(nb.played(), ['stamp', 'stamp', 'bell']);
  const bell = nb.audios.filter(a => a.url.startsWith('blob:audio/flac')).at(-1);
  nb.$('play').onclick(); // pause
  assert.equal(bell.playing, false);
  nb.$('play').onclick(); // resume
  nb.$('voice').onclick(); nb.$('voice').onclick(); // the voice off and on again
  nb.host({ type: 'voice', voice: { on: true, rate: 1, rates: [1], label: 'y' }, fresh: true });
  nb.next(); // a name there is no sound for
  nb.$('prev').onclick(); // back to "two"
  assert.deepEqual(nb.played(), ['stamp', 'stamp', 'bell']);
  nb.next();
  nb.$('prev').onclick(); nb.$('prev').onclick(); // back to "one"
  nb.next();
  assert.equal(nb.played().at(-1), 'bell');
  const last = nb.audios.filter(a => a.url.startsWith('blob:audio/flac')).at(-1);
  nb.$('prev').onclick(); // jumping away stops it
  assert.equal(last.playing, false);
});

test('going past the last beat stops its sound', () => {
  const end = notebook();
  end.story({ scene: 'cover', beat: 0 });
  end.host({ type: 'story', story: { question: 'q', title: 't', ideas: [], scenes: [{ id: 'cover', title: 'Cover', beats: [{ say: 'open' }, { say: 'shut', sound: 'bell' }] }] }, voice: { on: true, rate: 1, rates: [1], label: 'x' }, at: { scene: 'cover', beat: 0 } });
  end.clip('cover:1');
  end.start(); end.next();
  const last = end.audios.filter(a => a.url.startsWith('blob:audio/flac')).at(-1);
  assert.equal(last.playing, true);
  end.next();
  assert.equal(last.playing, false);
});

test('no sound unless the host switched them on, with the voice on, and none for a story opened again', () => {
  for (const opts of [{ sounds: false }, { voice: false }]) {
    const nb = notebook(opts);
    nb.story(); nb.start(); nb.mountReady('p1'); nb.next();
    nb.host({ type: 'sounds', on: true });
    if (opts.voice === false) nb.$('voice').onclick(); // on in the middle of the beat
    nb.$('play').onclick(); nb.$('play').onclick();
    assert.deepEqual(nb.played(), [], JSON.stringify(opts));
  }
  const nb = notebook();
  nb.story({ scene: 'p1', beat: 1 });
  nb.mountReady('p1');
  nb.$('play').onclick();
  assert.deepEqual(nb.played(), []);
});

test('a sound waits for its narration: a page still being drawn, a clip not yet here', () => {
  const drawing = notebook();
  drawing.story(); drawing.start(); drawing.next(); // on to a page that is not there yet
  assert.deepEqual(drawing.played(), ['stamp']);
  drawing.mountReady('p1');
  assert.deepEqual(drawing.played(), ['stamp', 'stamp']);

  const late = notebook();
  late.story(undefined, { clips: false }); late.start(); late.mountReady('p1'); late.next();
  assert.deepEqual(late.played(), ['stamp']);
  late.clip('p1:0');
  assert.deepEqual(late.played(), ['stamp', 'stamp']);
  late.next();
  late.fireLastTimer(); // no clip after 5 s: read at a quiet pace
  assert.deepEqual(late.played(), ['stamp', 'stamp', 'bell']);
  late.clip('p1:1');
  assert.equal(late.played().length, 3);
});

test('a diagram reaches the page whole, with its boxes', async () => {
  const nb = notebook();
  nb.story();
  const frames = () => nb.$('sheet').children.filter(c => c.tagName === 'IFRAME');
  nb.host({ type: 'page', scene: 'p1', html: 'pen.image("map")', code: {}, data: {}, pictures: [{ id: 'd', kind: 'diagram', seeThrough: false, cols: 1, rows: 1, names: ['map'], boxes: MAP.boxes, bytes: new Uint8Array(4) }] });
  await new Promise(done => setImmediate(done));
  const boot = JSON.parse(/id="boot">(.*?)<\/script>/.exec(frames().at(-1).srcdoc)[1]);
  assert.deepEqual(boot.pictures.map, { src: SRC, w: 20, h: 10, kind: 'diagram', cut: false, boxes: MAP.boxes });
});

test('the kit carries the sounds that ship, as plain bytes', () => {
  const dir = path.join(__dirname, '../media/story/sounds');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.flac')) : [];
  const { sounds } = loadKit();
  assert.deepEqual(Object.keys(sounds).sort(), files.map(f => f.slice(0, -5)).sort());
  for (const bytes of Object.values(sounds)) assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
});
