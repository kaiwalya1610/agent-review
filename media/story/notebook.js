'use strict';
// The notebook: turns pages, plays the voice, keeps the reader's place and scribbles. The host writes the story and makes
// the clips; each page runs in its own locked frame (kit.js). Stopping anywhere works because the page is a function of
// the beat and the voice is an ordinary track with a position.
(() => {
  const api = acquireVsCodeApi(), post = m => api.postMessage(m), $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const NONCE = document.currentScript.nonce, NS = 'http://www.w3.org/2000/svg';
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let kit = null, story = null, scenes = [], at = { s: 0, b: 0 }, begun = false, playing = false, over = false, beatDone = false;
  let voice = { on: true, rate: 1, rates: [1], label: '' }, track = null, waitingFor = null, held = null;
  let answer = null, early = false; // the answer page still to be opened; whether the reader did what a beat asks for before it was said
  let unanswered = false; // a question failed, and the reader has not closed the message yet
  let pinned = false; // the lines on the page are pinned in the file
  const undrawn = new Set(); // pages the reader chose to hear without their drawing
  const clips = new Map(), frames = new Map(), marks = new Map(), cuts = new Map();
  const sounds = new Map(); // name to blob: URL
  let soundsOn = false, due = null, effect = null; // due: the sound of a beat whose narration has not started yet

  const scene = () => scenes[at.s], beat = () => scene()?.beats[at.b];
  const keyOf = (sc, b) => `${sc.id}:${b}`;
  const isDark = () => document.body.matches('.vscode-dark,.vscode-high-contrast:not(.vscode-high-contrast-light)');

  // ---- Painted pictures ----
  // The locked page cannot open a blob: of this one, so each piece travels inside it as a data: URL.
  const MOST_PIXELS = 2048; // along the longer side: more than a page can show
  async function cutUp(pic) {
    const image = await createImageBitmap(new Blob([pic.bytes])), canvas = el('canvas'), g = canvas.getContext('2d', { willReadFrequently: true });
    const scale = Math.min(1, MOST_PIXELS / Math.max(image.width, image.height));
    canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return cutout.cutPieces(g.getImageData(0, 0, canvas.width, canvas.height), { ...pic, count: pic.names.length }).map(p => {
      if (!p) return null;
      canvas.width = p.width; canvas.height = p.height;
      g.putImageData(new ImageData(p.data, p.width, p.height), 0, 0);
      return { src: canvas.toDataURL('image/webp', .92), w: p.width, h: p.height, kind: pic.kind, cut: p.cut };
    });
  }
  // The pieces a page names, by name. A picture is cut once; one that cannot be read leaves its names empty.
  async function picturesFor(html, sent) {
    const found = {};
    for (const pic of sent) {
      if (!cuts.has(pic.id)) cuts.set(pic.id, cutUp(pic).catch(() => []));
      const parts = await cuts.get(pic.id);
      pic.names.forEach((name, i) => { if ([`"${name}"`, `'${name}'`, `\`${name}\``].some(q => html.includes(q))) found[name] = parts[i] ? { ...parts[i], boxes: pic.boxes } : null; });
    }
    return found;
  }

  // ---- Pages ----
  // A page also keeps the notebook's own policy, whose nonce would let its scripts import() from anywhere. This one has no
  // source a URL could match, so both together allow the scripts put in here and nothing else.
  const LOCK = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; require-trusted-types-for 'script'; trusted-types default";
  const inert = html => html.replace(/<(\/?)((?:[^\s<>/]*:)?(?:iframe|frame|frameset|object|embed|portal|fencedframe|link|meta|base))\b/gi, '<$1x-$2'); // see the lock in kit.js
  // Model script gets the page's nonce so the policy lets it run; on* attributes are moved to script because the policy refuses them.
  function compose(sc) {
    const scripts = [], page = new DOMParser().parseFromString(`<body>${sc.page.html}</body>`, 'text/html');
    for (const s of page.querySelectorAll('script')) { if (!s.src) scripts.push(s.textContent); s.remove(); }
    let h = 0;
    for (const n of page.querySelectorAll('*')) for (const a of [...n.attributes]) {
      if (!/^on/i.test(a.name)) continue;
      n.setAttribute('data-h', n.getAttribute('data-h') || ++h);
      scripts.push(`document.querySelector('[data-h="${n.getAttribute('data-h')}"]').addEventListener(${JSON.stringify(a.name.slice(2).toLowerCase())}, function (event) { ${a.value} });`);
      n.removeAttribute(a.name);
    }
    const tag = code => `<script nonce="${NONCE}">${code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--')}</scr` + 'ipt>';
    const boot = JSON.stringify({ beat: -1, beats: sc.beats.length, code: sc.page.code, data: sc.page.data, pictures: sc.page.pictures, reduced: calm }).replace(/</g, '\\u003c');
    const mono = getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family') || '';
    return `<!doctype html><html lang="en" class="${isDark() ? 'dark' : ''}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${LOCK}"><title>${sc.title.replace(/[<&]/g, ' ')}</title><style>${kit.fonts}\n${kit.css}\n:root{--mono:${mono.replace(/[<>{};]/g, '') || 'Fira Code'},Menlo,monospace}</style>`
      + inert([...page.head.querySelectorAll('style')].map(s => s.outerHTML).join('')) + `</head><body><div id="page">${inert(page.body.innerHTML)}</div>`
      + `<script type="application/json" id="boot">${boot}</scr` + 'ipt>' + `<script type="application/json" id="drawing">${JSON.stringify(scripts).replace(/</g, '\\u003c')}</scr` + 'ipt>'
      + tag(`(()=>{${kit.rough}\nwindow.rough=rough})()`) + tag(kit.d3) + tag(kit.js) + '</body></html>';
  }
  function mount(sc) {
    const old = frames.get(sc?.id);
    if (!sc?.page || old?.page === sc.page) return;
    const frame = el('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = sc.title;
    frame.width = 1280; frame.height = 720;
    const f = { frame, sc, up: false, beat: -1, page: sc.page, old: old?.up ? old : null }; // a mended page takes over once it is up
    if (old && !old.up) remove(old);
    f.late = setTimeout(() => broke(f, 'The page did not finish loading.'), 9000);
    frame.srcdoc = compose(sc);
    frames.set(sc.id, f);
    $('sheet').insertBefore(frame, $('scribbles'));
  }
  const remove = f => { if (f) { clearTimeout(f.late); f.frame.remove(); remove(f.old); } };
  const drop = id => { remove(frames.get(id)); frames.delete(id); };
  const tell = (f, kitMessage) => f.frame.contentWindow?.postMessage({ kit: kitMessage }, '*');
  function broke(f, error, drawn = false) {
    clearTimeout(f.late);
    if (f.told) return;
    f.told = true;
    post({ type: 'broke', scene: f.sc.id, error: String(error).slice(0, 300), drawn: !!(drawn || f.up) });
  }
  // The page here, the one before and the two after stay ready. The rest are put away and can be built again.
  function keepNear() {
    scenes.forEach((sc, i) => { if (i >= at.s - 1 && i <= at.s + 2) mount(sc); else drop(sc.id); });
  }
  function showPage(instant, back) {
    const sc = scene(), top = frames.get(sc.id), f = top?.up ? top : top?.old, sheet = $('sheet'), ready = !!f || undrawn.has(sc.id);
    for (const g of frames.values()) for (const x of [g, g.old]) x?.frame.classList.toggle('here', x === f);
    $('cover').hidden = !sc.cover; $('wait').hidden = !!(sc.cover || ready);
    $('failed').hidden = !(!sc.cover && ready && sc.failed);
    $('failedText').textContent = sc.failed ? `This page could not be drawn. ${sc.failed}` : '';
    $('scribbles').style.display = sc.cover || !ready ? 'none' : '';
    if (sc.cover) return coverAt();
    if (!ready) return showWait(sc);
    if (!f) return drawScribbles();
    if (f.cards?.beat === at.b) onCode(f);
    if (f.beat !== at.b) { tell(f, { type: 'beat', beat: at.b, instant: instant || (f.beat !== -1 && at.b !== f.beat + 1) || (f.beat === -1 && at.b > 0) }); f.beat = at.b; }
    tell(f, { type: 'play', on: playing });
    if (sheet.dataset.scene !== sc.id) {
      sheet.dataset.scene = sc.id;
      sheet.classList.remove('turning', 'back'); void sheet.offsetWidth;
      sheet.classList.add('turning'); sheet.classList.toggle('back', !!back);
      drawScribbles();
    }
    fit();
  }
  // The page shows real lines: the editor pins the same ones in the file.
  // It waits for the page to settle, so a page that reports without end pins nothing.
  let settling = null, opened = 0;
  function onCode(f) {
    clearTimeout(settling);
    settling = setTimeout(() => { if (f.sc === scene() && f.cards.beat === at.b) post({ type: 'code', scene: f.sc.id, beat: f.cards.beat, cards: f.cards.cards }); }, 120);
  }
  function showPin(label) {
    pinned = !!label;
    $('pinned').hidden = !pinned;
    $('pinnedAt').textContent = label || '';
  }
  function fit() {
    const box = $('stage').getBoundingClientRect(), k = Math.min((box.width - 24) / 1280, (box.height - 12) / 720);
    Object.assign($('sheet').style, { transform: `scale(${k}) translate(-50%, -50%)` });
    for (const f of frames.values()) {
      const { w = 1280, h = 720 } = f.size || {}, s = Math.min(1280 / w, 720 / h);
      Object.assign(f.frame.style, { width: `${w}px`, height: `${h}px`, transform: `translateX(${(1280 - w * s) / 2}px) scale(${s})` });
    }
  }
  function showWait(sc) {
    $('waitTitle').textContent = story ? sc.title : 'Reading before the story starts';
    $('waitText').textContent = sc?.failed || (story ? 'Drawing this page' : $('waitText').textContent);
    $('waitSkip').hidden = !story;
    $('giveUp').hidden = !!story;
  }

  // ---- Voice: three kinds of track with the same four calls ----
  const lengthOf = text => Math.max(1.6, text.length / 14.5);
  function fileTrack(clip, onEnd, onFail) {
    const a = new Audio(clip.url);
    let pending = null, active = true;
    const applySeek = () => {
      if (pending == null || !Number.isFinite(a.duration)) return;
      a.currentTime = pending * a.duration;
      pending = null;
    };
    const fail = () => {
      if (!active) return;
      active = false;
      const share = pending;
      pending = null;
      a.onended = a.onloadedmetadata = a.onerror = null;
      a.pause();
      onFail?.(share);
    };
    a.playbackRate = voice.rate; a.onended = onEnd; a.onloadedmetadata = applySeek; a.onerror = fail;
    return {
      play: () => Promise.resolve(a.play()).catch(e => {
        if (!active) return;
        if (e?.name === 'NotAllowedError') return pause();
        if (e?.name === 'AbortError') return;
        fail();
      }),
      pause: () => a.pause(),
      stop: () => { active = false; pending = null; a.onended = a.onloadedmetadata = a.onerror = null; a.pause(); },
      rate: r => { a.playbackRate = r; },
      seek: share => { pending = share; if (Number.isFinite(a.duration)) applySeek(); },
      now: () => a.currentTime,
      length: () => (Number.isFinite(a.duration) ? a.duration : 1),
    };
  }
  function quietTrack(text, onEnd) {
    let spent = 0, since = null, timer = null, speed = voice.rate;
    const len = lengthOf(text), now = () => Math.min(len, spent + (since != null ? (performance.now() - since) / 1000 * speed : 0));
    const halt = () => { spent = now(); since = null; clearTimeout(timer); };
    const go = () => { halt(); since = performance.now(); timer = setTimeout(onEnd, (len - spent) * 1000 / speed); };
    return { play: go, pause: halt, stop: halt, rate: r => { const on = since != null; halt(); speed = r; if (on) go(); }, seek: share => { const on = since != null; halt(); spent = share * len; if (on) go(); }, now, length: () => len };
  }
  function browserTrack(text, onEnd) {
    let from = 0, said = 0, u = null;
    const say = () => {
      speechSynthesis.cancel();
      const mine = u = new SpeechSynthesisUtterance(text.slice(from));
      mine.rate = voice.rate;
      mine.onboundary = e => { if (mine === u) said = from + e.charIndex; };
      mine.onend = () => { if (mine === u) onEnd(); };
      speechSynthesis.speak(mine);
    };
    const len = lengthOf(text);
    return { play: say, pause: () => { u = null; from = text.lastIndexOf(' ', said) + 1; speechSynthesis.cancel(); }, stop: () => { u = null; speechSynthesis.cancel(); }, rate: () => {},
      seek: share => { from = said = text.lastIndexOf(' ', Math.round(share * text.length)) + 1; if (playing) say(); }, now: () => said / text.length * len, length: () => len };
  }
  function startTrack() {
    stopTrack();
    beatDone = false;
    const sc = scene(), b = beat(), key = keyOf(sc, at.b);
    if (!b || !playing || $('wait').hidden === false) return;
    const ended = () => { track = null; beatOver(); };
    const fallback = share => {
      if (scene() !== sc || beat() !== b) return;
      track = null;
      if (!playing) return;
      track = quietTrack(b.say, ended);
      if (share != null) track.seek(share);
      track.play();
    };
    if (!voice.on) track = quietTrack(b.say, ended);
    else {
      const clip = clips.get(key);
      if (clip?.url) track = fileTrack(clip, ended, fallback);
      else if (clip) track = window.speechSynthesis?.getVoices().length ? browserTrack(b.say, ended) : quietTrack(b.say, ended);
      else {
        // The words and the drawing are already up. If the clip is not here soon, read at a quiet pace instead.
        waitingFor = key;
        held = setTimeout(() => { if (waitingFor === key) { waitingFor = null; track = quietTrack(b.say, ended); track.play(); sound(); } }, 5000);
        return;
      }
    }
    track.play();
    sound();
  }
  function stopTrack() { clearTimeout(held); waitingFor = null; track?.stop(); track = null; }

  // A beat's short sound, once, as its narration starts. What is not played then is not played later.
  function sound() {
    const url = sounds.get(due);
    due = null;
    if (!url || !soundsOn || !voice.on) return;
    effect = new Audio(url);
    effect.volume = .33; // under the narrator
    Promise.resolve(effect.play()).catch(() => {}); // a sound that cannot be played is silence
  }
  const hush = () => { effect?.pause(); effect = null; };

  // ---- Moving through the story ----
  function go(s, b, { instant = false, first = false } = {}) {
    if (!scenes[s]) return;
    const back = s < at.s || (s === at.s && b < at.b), turned = s !== at.s, from = at;
    over = early = beatDone = false;
    at = { s, b: Math.max(0, Math.min(b, scenes[s].beats.length - 1)) };
    hush();
    due = playing && (first || s > from.s || (s === from.s && at.b > from.b)) ? beat().sound : null; // forward only
    if (answer && (scene().id === answer.id) !== !!answer.opened) answer = null; // left again, or come to by reading on
    if (!pending && !unanswered && (!answer || answer.opened)) $('reply').replaceChildren();
    stopTrack();
    if (turned) { showPin(''); setCircled(''); }
    $('turn').replaceChildren();
    keepNear();
    showPage(instant || back, back);
    caption(); timeline(); controls();
    post({ type: 'at', scene: scene().id, beat: at.b });
    if (turned) $('stage').setAttribute('aria-label', scene().title);
    startTrack();
  }
  function step(d) {
    if (!story) return;
    if (d > 0 && at.b + 1 < scene().beats.length) return go(at.s, at.b + 1);
    if (d > 0) return onward();
    if (at.b > 0) return go(at.s, at.b - 1);
    if (at.s > 0) go(at.s - 1, scenes[at.s - 1].beats.length - 1);
  }
  // After an answer that was opened out of turn, the story goes back to the moment it was stopped at.
  function onward() {
    if (answer?.opened) {
      const { scene: from, beat: b, end } = scene().back;
      scene().heard = true;
      if (end) return finish();
      go(scenes.findIndex(x => x.id === from), b, { instant: true });
      if (scene().back) answer = { id: from, opened: true }; // a question asked about an answer
      return;
    }
    let next = at.s + 1;
    while (scenes[next]?.back && scenes[next].heard) next++; // an answer already seen is not repeated on the way forward
    if (scenes[next]) return go(next, 0);
    finish();
  }
  function turnPage(d) {
    if (!story) return;
    if (d > 0) return at.s + 1 < scenes.length ? go(at.s + 1, 0) : finish();
    go(at.b > 0 ? at.s : Math.max(0, at.s - 1), 0);
  }
  function beatOver() {
    const b = beat();
    beatDone = true;
    light(Infinity); timeline();
    if (b.wait && !early) {
      playing = false; controls(); showTry(b.wait);
      const f = frames.get(scene().id);
      if (f) tell(f, { type: 'play', on: true });
      return;
    }
    const last = at.b === scene().beats.length - 1;
    held = setTimeout(() => { if (playing) step(1); }, last ? 850 : 260);
  }
  function showTry(text) {
    const next = el('button', 'on', 'Go on');
    next.onclick = () => { play(true); };
    $('turn').replaceChildren(el('span', 'try', text), next);
  }
  function finish() {
    playing = false; over = true; stopTrack(); hush(); controls(); timeline();
    const again = el('button', '', 'From the top');
    again.onclick = fromTheTop;
    $('turn').replaceChildren(el('span', 'hint', story.ideas.length ? 'That is the story, and it is saved. Pull on another thread:' : 'That is the story, and it is saved.'), ...story.ideas.map(q => {
      const b = el('button', '', q);
      b.onclick = () => ask(q);
      return b;
    }), again);
  }
  function fromTheTop() { playing = true; for (const sc of scenes) sc.heard = false; go(0, 0); }
  function play(advance) {
    if (!story) return;
    if (over) return fromTheTop();
    playing = true;
    const f = frames.get(scene().id);
    if (f) tell(f, { type: 'play', on: true });
    $('turn').replaceChildren(); controls();
    if (advance) return step(1);
    if (track) track.play(); else startTrack();
  }
  function pause() {
    playing = false;
    clearTimeout(held); waitingFor = null;
    track?.pause();
    hush();
    const f = frames.get(scene()?.id);
    if (f) tell(f, { type: 'play', on: false });
    controls();
  }

  // ---- Words under the page ----
  let words = [];
  function caption() {
    const text = beat()?.say || '', parts = text.split(/(\s+)/), box = $('caption');
    words = []; let n = 0;
    box.replaceChildren(...parts.map(p => {
      const start = n; n += p.length;
      if (!p.trim()) return document.createTextNode(p);
      const w = el('span', 'w', p);
      w.title = 'Hear it from here';
      w.onclick = () => {
        const share = start / Math.max(1, text.length);
        over = false;
        if (!playing) play();
        else if (!track) startTrack();
        track?.seek(share);
      };
      words.push({ w, start });
      return w;
    }));
    box.hidden = !!scene()?.cover;
    if (!voice.on && !playing) light(Infinity);
  }
  // Speech runs at an even pace, so a word's place in the text is its place in time.
  function light(seconds) {
    const share = seconds === Infinity ? Infinity : seconds / (track?.length() || 1) * (beat()?.say || '').length;
    const done = words.filter(w => w.start <= share).length;
    words.forEach(({ w }, i) => w.classList.toggle('said', i < done));
    if (scene()?.cover) coverAt(done / Math.max(1, words.length));
  }

  // ---- The pencil line: one stroke for the whole story, a loop for every question asked along the way ----
  let geo = null;
  function layoutLine() {
    const box = $('line'), w = box.clientWidth - 30, y = 25, total = scenes.reduce((n, s) => n + s.beats.length + .6, 0);
    if (w < 40 || !scenes.length) return;
    let x = 14, d = `M${x} ${y}`, seed = 5;
    const noise = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - .5) * 3.4; }, probe = document.createElementNS(NS, 'path'), spans = [];
    const len = () => { probe.setAttribute('d', d); return probe.getTotalLength(); };
    for (const sc of scenes) {
      const x0 = x, x1 = x + (sc.beats.length + .6) / total * w, start = len();
      if (sc.back) { const m = (x0 + x1) / 2, r = Math.min(13, (x1 - x0) * .7); d += ` Q${m - r * .4} ${y + noise()} ${m + r * .5} ${y - 6} C${m + r * 1.3} ${y - 22} ${m - r * 1.3} ${y - 22} ${m - r * .5} ${y - 6} Q${m + r * .4} ${y} ${x1} ${y + noise()}`; } else {
        for (let p = x0 + 16; p < x1 - 8; p += 16) d += ` L${p.toFixed(1)} ${(y + noise()).toFixed(1)}`;
        d += ` L${x1} ${y + noise()}`;
      }
      x = x1;
      spans.push({ x0, x1, a: start, b: len() });
    }
    geo = { d, spans, total: len() };
    const svg = document.createElementNS(NS, 'svg');
    svg.innerHTML = `<path class="plain" d="${d}"/><path class="inked" d="${d}" stroke-dasharray="0 ${geo.total + 10}"/><g class="pencil"><path d="M0 0 L5 -13 L17 -25 L25 -17 L13 -5 Z" fill="var(--marker)" stroke="var(--ink)" stroke-width="2"/><path d="M0 0 L5 -13 L13 -5 Z" fill="var(--ink)" stroke="var(--ink)" stroke-width="1.4"/></g>`;
    box.replaceChildren(svg, ...scenes.map((sc, i) => {
      const b = el('button', `stop${i > scenes.length * .7 ? ' last' : ''}`);
      b.style.left = `${spans[i].x0}px`;
      b.setAttribute('aria-label', `Go to ${sc.title}`);
      b.append(el('span', '', sc.title));
      b.onclick = e => { e.stopPropagation(); go(i, 0); };
      return b;
    }));
    timeline();
  }
  function timeline() {
    const svg = $('line').querySelector('svg');
    if (!svg || !geo?.spans[at.s]) return;
    const sp = geo.spans[at.s], part = track ? Math.min(1, track.now() / Math.max(.1, track.length())) : (over || beatDone) ? 1 : 0;
    const len = over ? geo.total : sp.a + (sp.b - sp.a) * Math.min(1, (at.b + part) / scene().beats.length);
    const inked = svg.querySelector('.inked'), p = inked.getPointAtLength(len);
    inked.setAttribute('stroke-dasharray', `${len} ${geo.total + 10}`);
    svg.querySelector('.pencil').style.transform = `translate(${p.x}px, ${p.y}px)`;
    $('line').querySelectorAll('.stop').forEach((b, i) => b.classList.toggle('past', i <= at.s));
  }
  $('line').onclick = e => {
    if (!geo) return;
    const x = e.clientX - $('line').getBoundingClientRect().left;
    const i = geo.spans.findIndex(p => x < p.x1), s = i < 0 ? geo.spans.length - 1 : i, sp = geo.spans[s];
    if (sp) go(s, Math.floor((x - sp.x0) / (sp.x1 - sp.x0) * scenes[s].beats.length));
  };
  (function tick() {
    if (track && playing) { light(track.now()); timeline(); }
    requestAnimationFrame(tick);
  })();

  // ---- Cover ----
  function cover() {
    const c = scenes[0], h = $('coverTitle');
    $('asked').textContent = story.question;
    h.replaceChildren(story.title);
    h.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 460 14" preserveAspectRatio="none" aria-hidden="true"><path d="M4 9 C90 3 160 12 240 7 S400 4 456 8" pathLength="1"/></svg>');
    if (!calm) h.querySelector('path').animate([{ strokeDasharray: '1 1', strokeDashoffset: 1 }, { strokeDasharray: '1 1', strokeDashoffset: 0 }], { duration: 700, delay: 250, fill: 'backwards', easing: 'ease-out' });
    $('opening').replaceChildren(...c.beats.map((b, i) => el('span', 'later', (i ? ' ' : '') + b.say)));
  }
  function coverAt() {
    [...$('opening').children].forEach((n, i) => n.classList.toggle('later', begun && i > at.b));
  }
  $('start').onclick = () => { begun = true; $('start').hidden = true; playing = true; go(0, 0, { first: true }); $('play').focus(); };
  $('aloud').onchange = () => setVoice($('aloud').checked);
  $('otherVoice').onclick = () => post({ type: 'voiceSettings' });
  function showVoice() {
    $('aloud').checked = voice.on;
    $('reader').textContent = voice.on ? `with ${voice.label}.` : 'The words light up as they would be read.';
    $('voice').title = voice.on ? 'Read aloud: on' : 'Read aloud: off';
    $('voice').setAttribute('aria-pressed', voice.on);
    $('rate').replaceChildren(...[...new Set([...voice.rates, voice.rate])].sort((a, b) => a - b).map(r => new Option(`${r}x`, r, false, r === voice.rate)));
  }
  function setVoice(on) {
    voice.on = on;
    if (!on) hush();
    showVoice();
    post({ type: 'voice', on });
    if (playing) startTrack(); else stopTrack();
  }

  // ---- Buttons ----
  const ICONS = { play: '<path d="M6 4 L20 12 L6 20 Z" fill="currentColor"/>', pause: '<path d="M7 5 V19 M17 5 V19" stroke-width="4"/>' };
  function controls() {
    $('play').querySelector('svg').innerHTML = playing ? ICONS.pause : ICONS.play;
    $('play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
    $('play').title = `${playing ? 'Stop here' : 'Go on'} (Space)`;
    const mains = scenes.filter(s => !s.back && !s.cover), n = mains.indexOf(scene());
    $('where').textContent = !story || scene().cover ? '' : scene().back ? 'Your question' : `Page ${n + 1} of ${mains.length}`;
    $('prev').disabled = !story || (at.s === 0 && at.b === 0);
    $('next').disabled = !story || over;
    $('play').disabled = !story;
    $('foot').style.visibility = story && begun ? '' : 'hidden';
  }
  $('play').onclick = () => (playing ? pause() : play(!track && !!beat()?.wait && $('turn').childElementCount > 0));
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => { if (!playing) playing = true; step(1); };
  $('pinned').onclick = () => { pause(); post({ type: 'readPin' }); };
  $('rate').onchange = () => { voice.rate = Number($('rate').value); track?.rate(voice.rate); post({ type: 'rate', rate: voice.rate }); };
  $('voice').onclick = () => setVoice(!voice.on);
  $('waitSkip').onclick = () => { undrawn.add(scene().id); showPage(); playing = true; controls(); startTrack(); };
  $('redraw').onclick = () => {
    const sc = scene();
    if (!sc || sc.cover || sc.redrawing) return;
    sc.redrawing = true; sc.failed = ''; sc.page = null; sc.sent = (sc.sent || 0) + 1; // a page still being cut is stale
    undrawn.delete(sc.id); drop(sc.id); stopTrack(); hush(); showPage();
    post({ type: 'redraw', scene: sc.id });
  };
  $('giveUp').onclick = () => post({ type: 'cancel' });

  // ---- Scribbling on the page, and asking about what was circled ----
  let drawing = false, stroke = null, circled = null, marked = null;
  const pathOf = pts => pts.length < 3 ? `M${pts.map(p => p.join(' ')).join(' L')}` : `M${pts[0].join(' ')} ` + pts.slice(1, -1).map((p, i) => `Q${p.join(' ')} ${(p[0] + pts[i + 2][0]) / 2} ${(p[1] + pts[i + 2][1]) / 2}`).join(' ');
  function drawScribbles() {
    const list = marks.get(scene()?.id) || [];
    $('scribbles').replaceChildren(...list.map(pts => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', pathOf(pts)); return p; }));
    $('erase').hidden = !drawing || !list.length;
  }
  function scribble(on) {
    drawing = on;
    if (on) pause();
    $('scribbles').classList.toggle('on', on);
    $('pen').setAttribute('aria-pressed', on);
    if (!circled) hint();
    drawScribbles();
  }
  $('pen').onclick = () => scribble(!drawing);
  $('erase').onclick = () => { marks.get(scene().id)?.pop(); drawScribbles(); };
  const spot = e => { const r = $('scribbles').getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 1280, (e.clientY - r.top) / r.height * 720].map(v => Math.round(v * 10) / 10); };
  $('scribbles').onpointerdown = e => { stroke = [spot(e)]; $('scribbles').setPointerCapture(e.pointerId); const list = marks.get(scene().id) || []; list.push(stroke); marks.set(scene().id, list); };
  $('scribbles').onpointermove = e => { if (stroke) { stroke.push(spot(e)); drawScribbles(); } };
  $('scribbles').onpointerup = () => {
    if (!stroke) return; // pressed somewhere else and let go here
    const pts = stroke; stroke = null;
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), rect = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const round = pts.reduce((n, p, i) => n + (i ? Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0), gap = Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]);
    const f = frames.get(scene().id);
    // An underline or an arrow points at something too, unless a circle already says what is meant.
    const loop = rect.w >= 24 && rect.h >= 18 && gap <= round * .28;
    if (!f || Math.max(rect.w, rect.h) < 24 || (circled && !loop)) return;
    const { w = 1280, h = 720 } = f.size || {}, s = Math.min(1280 / w, 720 / h), left = (1280 - w * s) / 2, more = loop ? 0 : 26;
    marked = { x: (rect.x - left) / s - more / 2, y: rect.y / s - more, w: rect.w / s + more, h: rect.h / s + more * 1.4 };
    tell(f, { type: 'textIn', id: 1, rect: marked });
  };
  const hint = () => { $('question').placeholder = circled ? 'What about it?' : drawing ? 'Circle something, then ask about it' : 'Stop me and ask'; };
  function setCircled(words) {
    if (!words) marked = null;
    circled = words ? { words, ...marked } : null;
    $('circled').hidden = !circled;
    $('circledText').textContent = words;
    hint();
    if (circled) $('question').focus();
  }
  $('uncircle').onclick = () => setCircled('');

  let pending = null;
  function ask(text) {
    const question = text.trim();
    if (!question || !story || pending) return;
    pause();
    unanswered = false;
    pending = { scene: scene().id, beat: at.b, end: over };
    post({ type: 'ask', question, circled, scene: scene().id, beat: at.b });
    $('question').value = ''; scribble(false); setCircled('');
    $('play').focus(); // so the arrow keys move the story again
    $('sendAsk').disabled = true;
    const cancel = el('button', '', 'Never mind');
    cancel.onclick = () => { pending = null; post({ type: 'cancelAsk' }); $('sendAsk').disabled = false; $('reply').replaceChildren(); };
    $('turn').replaceChildren();
    $('reply').replaceChildren(el('span', 'hint asked', `Drawing an answer to “${question.slice(0, 90)}”. Go on reading if you like.`), cancel);
  }
  $('ask').onsubmit = e => { e.preventDefault(); ask($('question').value); };
  $('question').onfocus = () => { clearTimeout(held); if (playing) pause(); };

  document.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' && e.target.type === 'text') { if (e.key === 'Escape') e.target.blur(); return; }
    if ((e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (key(e.key, e.shiftKey)) e.preventDefault();
  });
  function key(k, shift) {
    if (!story || !begun) return false;
    if (k === ' ') $('play').click();
    else if (k === 'ArrowRight') { if (shift) turnPage(1); else $('next').click(); } else if (k === 'ArrowLeft') { if (shift) turnPage(-1); else step(-1); } else if (k === 'a') $('question').focus();
    else if (k === 'd') scribble(!drawing);
    else if (k === 'f') { if (pinned) $('pinned').click(); }
    else if (k === 'Escape') { scribble(false); setCircled(''); } else return false;
    return true;
  }

  // ---- Messages ----
  const fromPage = {
    up(f, m) { clearTimeout(f.late); f.up = true; const mended = !!f.old; remove(f.old); f.old = null; f.size = { w: Math.max(1280, +m.w || 0), h: Math.max(720, +m.h || 0) }; fit(); if (f.sc === scene()) { const waited = !$('wait').hidden; showPage(mended); if (waited && playing) startTrack(); } },
    broke: (f, m) => broke(f, m.error, !!m.drawn),
    code(f, m) { f.cards = { beat: +m.beat, cards: (Array.isArray(m.cards) ? m.cards : []).slice(0, 4).map(c => ({ ref: String(c?.ref), startLine: +c?.startLine, endLine: +c?.endLine })) }; if (f.sc === scene() && f.cards.beat === at.b) onCode(f); },
    open(f, m) { if (f.sc === scene() && Date.now() - opened > 1000) { opened = Date.now(); post({ type: 'open', ref: String(m.ref), startLine: +m.startLine, endLine: +m.endLine }); } },
    done(f, m) {
      if (f.sc !== scene() || !beat()?.wait || early) return;
      early = true;
      $('turn').replaceChildren(el('span', 'try', m.text || 'Nicely done.'));
      if (!track) held = setTimeout(() => play(true), 1500); // else the voice finishes first
    },
    note(f, m) { if (f.sc === scene() && !playing) $('turn').replaceChildren(el('span', 'hint', String(m.text)), ...(beat()?.wait ? [Object.assign(el('button', 'on', 'Go on'), { onclick: () => play(true) })] : [])); },
    text(f, m) { if (drawing && f.sc === scene()) setCircled(String(m.text || '').slice(0, 600) || 'this part of the drawing'); },
    key(f, m) { if (f.sc === scene()) key(String(m.key), !!m.shift); },
  };
  const fromHost = {
    kit(m) {
      kit = m; $('fonts').textContent = m.fonts;
      for (const [name, bytes] of Object.entries(m.sounds || {})) sounds.set(name, URL.createObjectURL(new Blob([bytes], { type: 'audio/flac' })));
      if (scenes.length) keepNear();
    },
    sounds(m) { soundsOn = !!m.on; if (!soundsOn) hush(); },
    status(m) { if (!story) { $('asked2').textContent = m.question || ''; $('waitTitle').textContent = 'Reading before the story starts'; $('waitText').textContent = m.text; } },
    story(m) {
      ({ story, voice } = m);
      scenes = story.scenes;
      scenes[0].cover = true;
      cover(); showVoice(); layoutLine();
      const s = scenes.findIndex(x => x.id === m.at.scene);
      begun = s > 0; playing = false; $('start').hidden = begun;
      if (scenes[s].back) answer = { id: scenes[s].id, opened: true };
      go(s, m.at.beat, { instant: true }); // a story opened again goes on where the reader stopped
      if (!begun) $('start').focus({ preventScroll: true });
    },
    // fresh: another voice reads from now on, so the clips made so far are of no use.
    voice(m) {
      const was = voice; voice = m.voice;
      if (!voice.on) hush();
      showVoice();
      if (voice.rate !== was.rate) track?.rate(voice.rate);
      if (!m.fresh) return;
      for (const c of clips.values()) if (c.url) URL.revokeObjectURL(c.url);
      clips.clear();
      if (playing && was.on !== voice.on) startTrack();
      else if (!playing) stopTrack();
    },
    page(m) {
      const sc = scenes.find(s => s.id === m.scene);
      if (!sc) return;
      const sent = sc.sent = (sc.sent || 0) + 1;
      const set = pictures => {
        sc.redrawing = false;
        sc.failed = m.failed || '';
        sc.page = { html: m.html, code: m.code, data: m.data, pictures };
        keepNear();
        if (sc === scene() && !frames.get(sc.id)?.old) showPage(true);
      };
      if (!m.pictures?.length) return set({});
      // Cutting takes a moment. A newer page, a redraw or another story may have come meanwhile.
      picturesFor(m.html, m.pictures).then(found => { if (sc.sent === sent && scenes.includes(sc)) set(found); });
    },
    clip(m) {
      clips.set(m.key, m.audio ? { url: URL.createObjectURL(new Blob([m.audio], { type: 'audio/wav' })) } : {});
      if (waitingFor === m.key) startTrack();
    },
    // The tab may have been closed and opened again since the question, so the answer says itself where it belongs.
    aside(m) {
      $('sendAsk').disabled = false;
      const s = scenes.findIndex(x => x.id === m.scene.back.scene), here = !!pending && !playing;
      scenes.splice(s + 1, 0, { ...m.scene, back: { ...m.scene.back, end: pending?.end } });
      if (at.s > s) at.s++;
      pending = null;
      answer = { id: m.scene.id };
      layoutLine();
      const open = () => { begun = playing = answer.opened = true; $('start').hidden = true; go(scenes.findIndex(x => x.id === m.scene.id), 0); };
      if (here) return open();
      const b = el('button', 'on', 'Your answer is ready');
      b.onclick = open;
      $('reply').replaceChildren(b);
    },
    // What the agent is looking up for the question that is waiting.
    looking(m) { const line = pending && $('reply').querySelector('.asked'); if (line) line.textContent = `${m.text}. Go on reading if you like.`; },
    // Stays while the reader goes on, who may be looking elsewhere when it comes.
    noAside(m) {
      pending = null; unanswered = true;
      $('sendAsk').disabled = false;
      $('question').value ||= m.question;
      const close = el('button', '', 'Close');
      close.onclick = () => { unanswered = false; $('reply').replaceChildren(); };
      $('reply').replaceChildren(el('span', 'try', `No answer to “${m.question.slice(0, 90)}”. ${m.text}`), close);
    },
    failed(m) {
      if (story) return;
      $('giveUp').hidden = true; $('wait').hidden = false; $('cover').hidden = true; $('waitTitle').textContent = 'No story this time'; $('waitText').textContent = m.text; $('wait').querySelector('svg').style.display = 'none'; $('retry').hidden = !!m.final;
    },
    pin(m) { if (m.scene === scene()?.id && m.beat === at.b) showPin(m.label); },
    // A pin in the file asks to hear its part.
    play(m) {
      const s = scenes.findIndex(x => x.id === m.scene);
      if (s < 0) return;
      begun = playing = true; $('start').hidden = true;
      go(s, m.beat, { instant: true });
    },
    notice(m) { $('turn').replaceChildren(el('span', 'hint', m.text)); },
  };
  $('retry').onclick = () => { $('retry').hidden = true; $('giveUp').hidden = false; $('wait').querySelector('svg').style.display = ''; post({ type: 'retry' }); };
  // Only the editor may speak as the host. A drawn page can post anything, so a message from a frame in here, or from one
  // already gone, never counts. The editor's own frame cannot be named: it removes window.parent.
  const isInside = w => { for (; w && w !== w.parent; w = w.parent) if (w.parent === window) return true; return !w; };
  window.addEventListener('message', e => {
    const inside = e.data?.story && [...frames.values()].flatMap(f => (f.old ? [f, f.old] : [f])).find(f => f.frame.contentWindow === e.source);
    if (inside) return Object.hasOwn(fromPage, e.data.story.type) && fromPage[e.data.story.type](inside, e.data.story);
    if (!isInside(e.source) && e.data?.host && Object.hasOwn(fromHost, e.data.host.type)) fromHost[e.data.host.type](e.data.host);
  });

  const theme = () => { document.documentElement.classList.toggle('dark', isDark()); for (const f of frames.values()) tell(f, { type: 'theme', dark: isDark() }); };
  new MutationObserver(theme).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(() => { fit(); layoutLine(); }).observe($('stage'));
  theme(); controls(); $('wait').hidden = false;
  post({ type: 'ready' });
})();
