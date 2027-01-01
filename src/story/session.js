'use strict';
// One story being told: asks for the script, keeps the pages and the speech ahead of the reader ready, and answers questions.
// The page only reports where the reader is. Everything the next steps need is made before they get there.
const { artist, aside, readFirstPage, readPage, readAside } = require('./prompts');
const { pageData, profileFor, cleanResults } = require('./data');
const { redactText } = require('../walkthrough/agent');
const { MAX_ARG_PROMPT_BYTES } = require('../explain/cli');

// How many pages past the reader's are drawn and spoken. A page can take over three minutes to draw and well under one to
// hear; a clip takes seconds.
const PAGES_AHEAD = 5, SPEECH_AHEAD = 2;
const CLIPS_AT_ONCE = 3;
const PAGE_DATA_BYTES = 14_000;
const ASK_BYTES = MAX_ARG_PROMPT_BYTES - 1000; // a question carries the whole story and the page; the code gets what is left
const ASKED_PAGE_CHARS = 40_000;
const MOST_PINS = 200; // a page reports what it shows, and a page is written by a model
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const lastLine = e => e.startLine + e.text.split('\n').length - 1;
const bytes = v => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v));
const placeOf = e => `${e.rel}, lines ${e.startLine}-${lastLine(e)}${e.side === 'old' ? ', before the change' : ''}`;
const numbered = e => ({ id: e.id, file: e.rel, ...(e.side === 'old' ? { side: 'before the change' } : {}), code: e.text.split('\n').map((l, i) => `${e.startLine + i}| ${l}`).join('\n') });

// ask({ question?, instructions, validate, data, signal, timeoutMs }) makes one AI call: { status, payload, message }.
// send(message) goes to the page. changed() runs when there is something new to save.
function createStory({ question, ask, send, log, changed = () => {} }) {
  const stop = new AbortController();
  let scenes = [], script = null, written = false, shown = false, evidence = [], results = null, voice = null, speech = null, here = { scene: 'cover', beat: 0 }, asking = null, pins = [];
  const live = () => !stop.signal.aborted;

  // What a prompt may see of the code and results it names. The page itself gets all of their lines and rows.
  const materialFor = ids => {
    const datasets = (results?.datasets || []).filter(d => ids.includes(d.id));
    return {
      code: evidence.filter(e => ids.includes(e.id)).map(numbered),
      ...(datasets.length ? { results: profileFor({ datasets, comparisons: results.comparisons.filter(c => ids.includes(c.a) || ids.includes(c.b)) }, PAGE_DATA_BYTES) } : {}),
    };
  };
  // What a question may see: all results, and as much code as fits beside the rest, that of the page it was asked on first.
  function materialForAsk(sc, instructions, rest) {
    const own = sc.uses || [], datasetIds = (results?.datasets || []).map(d => d.id);
    let room = ASK_BYTES - bytes(instructions) - bytes({ ...rest, ...materialFor(datasetIds), leftOut: evidence.map(placeOf) });
    const fits = [...evidence].sort((a, b) => own.includes(b.id) - own.includes(a.id)).filter(e => {
      const size = bytes(numbered(e)) + 1;
      if (size > room) return false;
      room -= size;
      return true;
    });
    const leftOut = evidence.filter(e => !fits.includes(e)).map(placeOf);
    return { ...materialFor([...fits.map(e => e.id), ...datasetIds]), ...(leftOut.length ? { leftOut } : {}) };
  }
  const words = beats => beats.map(({ say, wait }) => ({ say, wait }));
  const outline = () => ({ title: script.title, look: script.look, ...(written ? {} : { note: 'The later pages are still being written.' }), pages: scenes.slice(1).map((s, i) => ({ page: i + 1, title: s.title, beats: words(s.beats), draw: s.draw })) });

  // ---- Pages ----
  function sendPage(sc) {
    const html = sc.html || plainPage(sc), wanted = id => sc.uses.includes(id) || new RegExp(`\\b${id}\\b`).test(html);
    const code = Object.fromEntries(evidence.filter(e => wanted(e.id)).map(e => [e.id, { text: e.text, startLine: e.startLine, name: e.rel, side: e.side }]));
    const data = Object.fromEntries((results?.datasets || []).filter(d => wanted(d.id)).map(d => [d.id, pageData(d)]));
    sc.state = 'ready';
    changed();
    if (shown) send({ type: 'page', scene: sc.id, html, code, data, ...(sc.failed ? { failed: sc.failed } : {}) });
  }
  // The page of last resort: the words, and the real code if there is any. It has no script, so it cannot break.
  function plainPage(sc) {
    const e = evidence.find(x => sc.uses.includes(x.id));
    return `<h1 style="position:absolute;left:70px;top:48px;width:1140px">${esc(sc.title)}</h1><div style="position:absolute;left:70px;top:150px;width:${e ? 500 : 1000}px;display:grid;gap:18px;font-size:${sc.beats.length > 4 ? 21 : 25}px">${sc.beats.map((b, i) => `<p data-beat="${i}">${esc(b.say)}</p>`).join('')}</div>`
      + (e ? `<real-code ref="${e.id}" lines="${e.startLine}-${Math.min(e.startLine + 15, lastLine(e))}" style="position:absolute;left:620px;top:150px;width:600px;height:500px"></real-code>` : '');
  }
  async function draw(sc, broken) {
    sc.state = 'drawing';
    sc.tries = (sc.tries || 0) + 1;
    const res = await ask({
      instructions: artist, validate: readPage, signal: stop.signal, timeoutMs: 240_000,
      data: { script: outline(), page: scenes.indexOf(sc), ...materialFor(sc.uses), ...(broken ? { broken: { ...broken, note: 'Your last version of this page failed with this error. Fix it and return the whole fragment.' } } : {}) },
    });
    if (!live() || !scenes.includes(sc)) return;
    if (res.status !== 'ready') {
      log(`Story page "${sc.title}": ${res.message}`);
      const tried = (res.attempts || []).filter(a => !a.skipped), hopeless = tried.length > 0 && tried.every(a => a.permanent);
      if (sc.tries < 2 && !hopeless) return draw(sc, broken);
      if (broken && sc.drawn) { sc.state = 'ready'; return; }
      sc.html = null;
      sc.failed = res.message;
      return sendPage(sc);
    }
    if (broken && sc.drawn) sc.prevHtml = broken.html;
    sc.html = res.payload;
    sc.failed = undefined;
    sendPage(sc);
  }

  // ---- Speech: a few clips at a time, nearest to the reader first. Kept, so opening the story again costs nothing. ----
  const lines = () => scenes.flatMap(sc => sc.beats.map((b, i) => ({ sc, i, b })));
  const sendClip = ({ sc, i, b }) => send({ type: 'clip', key: `${sc.id}:${i}`, audio: b.clip && new Uint8Array(b.clip) });
  let making = 0;
  function speakAhead(near) {
    const all = lines(), from = all.findIndex(l => l.sc.id === here.scene && l.i === here.beat);
    const waiting = [...all.slice(from), ...all.slice(0, from)].filter(l => near.includes(l.sc) && !l.b.asked);
    while (speech && making < CLIPS_AT_ONCE && waiting.length) {
      const line = waiting.shift(), mine = speech;
      line.b.asked = true;
      making++;
      mine.clip(line.b.say).catch(e => { if (speech === mine) log(`Story voice: ${e.message}`); return null; }).then(clip => {
        making--;
        if (speech === mine) { line.b.clip = clip; line.b.made = true; sendClip(line); }
        lookAhead();
      });
    }
  }
  function lookAhead() {
    if (!live()) return;
    const at = scenes.findIndex(s => s.id === here.scene), ahead = n => scenes.slice(at, at + n + 1);
    for (const sc of ahead(PAGES_AHEAD)) if (!sc.state) draw(sc);
    speakAhead(ahead(SPEECH_AHEAD));
  }

  // The first page is written long before the last one. Its drawing starts then, so it is there when the title page has been told.
  function setScript(s, from) {
    // Secrets go before anything is drawn or saved. What a page never had cannot be shown, circled or reported by it.
    evidence = from.evidence.map(e => ({ ...e, text: redactText(e.text, true).text }));
    results = from.results && cleanResults(from.results);
    const [, first] = scenes, plan = p => JSON.stringify([p.title, p.beats, p.draw, p.uses]), kept = first && plan(first) === plan(s.pages[0]);
    script = s;
    scenes = [{ id: 'cover', title: s.title, state: 'ready', beats: s.opening.map(say => ({ say })) }, ...s.pages];
    if (kept) scenes[1] = first;
  }
  function heard(text, material) {
    if (scenes.length || !live()) return;
    const start = readFirstPage(text);
    if (!start) return;
    setScript(start, material());
    draw(scenes[1]);
  }

  const publicScene = ({ id, title, beats, back, heard }) => ({ id, title, back, heard, beats: words(beats) });
  return {
    signal: stop.signal,
    get script() { return written ? script : null; },
    // write(signal, onText) makes the call or calls that end in a script; material() is what they were given.
    async begin({ write, material }) {
      const res = await write(stop.signal, text => heard(text, material));
      if (!live() || !res) return null;
      if (res.status !== 'ready') return res;
      written = true;
      setScript(res.payload, material());
      changed();
      return res;
    },
    // Everything needed to tell it again without asking an AI. Pages not drawn yet are drawn when the reader gets there.
    snapshot: () => ({ script, evidence, results, pins, at: here, scenes: scenes.map((sc, i) => ({ ...sc, state: sc.state === 'ready' && (i === 0 || sc.html) ? 'ready' : undefined, failed: undefined, tries: undefined, drawn: undefined, prevHtml: undefined, beats: words(sc.beats) })) }),
    restore(saved) {
      ({ script, evidence, results, pins, scenes } = saved);
      for (const sc of scenes.slice(1)) if (!sc.html) { sc.state = undefined; sc.failed = undefined; sc.mended = undefined; }
      written = true;
      const last = scenes.at(-1), ended = saved.at.scene === last.id && saved.at.beat === last.beats.length - 1;
      here = ended ? { scene: 'cover', beat: 0 } : saved.at;
      if (ended) for (const sc of scenes) sc.heard = undefined;
    },
    // Also for a tab opened again: it gets the pages and clips already made, and the place the reader had reached.
    show() {
      shown = true;
      send({ type: 'story', voice, at: here, story: { title: script.title, question, ideas: script.ideas, scenes: scenes.map(publicScene) } });
      for (const sc of scenes.slice(1)) if (sc.state === 'ready') sendPage(sc);
      for (const l of lines()) if (l.b.made) sendClip(l);
      lookAhead();
    },
    // next makes the clips; without it only the settings the page shows have changed.
    setVoice(settings, next) {
      voice = settings;
      if (next !== undefined) {
        speech?.dispose();
        speech = next;
        for (const { b } of lines()) b.asked = b.made = b.clip = undefined;
      }
      if (!written) return;
      send({ type: 'voice', voice, fresh: next !== undefined });
      lookAhead();
    },
    at(scene, beat) {
      const sc = scenes.find(s => s.id === scene);
      if (!sc) return;
      if (sc.back) sc.heard = true;
      here = { scene, beat };
      changed();
      lookAhead();
    },
    broke(id, error, drawn = false) {
      const sc = scenes.find(s => s.id === id);
      if (!sc?.html || sc.state !== 'ready') return; // a plain page has nothing to mend
      log(`Story page "${sc.title}" broke: ${error}`);
      if (drawn) sc.drawn = true;
      if (sc.mended) {
        if (sc.drawn) { // the page worked until now: keep it, or go back to it when the mended one never came up
          const working = !drawn && sc.prevHtml;
          sc.prevHtml = undefined;
          if (!working) return;
          sc.html = working;
          return sendPage(sc);
        }
        sc.html = null;
        sc.failed = String(error);
        return sendPage(sc);
      }
      sc.mended = true;
      return draw(sc, { error: String(error), html: sc.html });
    },
    redraw(id) {
      const sc = scenes.find(s => s.id === id);
      if (!sc || sc.id === 'cover' || sc.state === 'drawing') return;
      sc.failed = undefined;
      sc.tries = undefined;
      sc.mended = undefined;
      sc.drawn = undefined;
      sc.prevHtml = undefined;
      return draw(sc);
    },
    // The answer becomes a page of its own, right after the one the reader stopped at.
    async ask({ question: q, circled, scene, beat }) {
      asking?.abort();
      const mine = asking = new AbortController(), at = scenes.findIndex(s => s.id === scene), sc = scenes[at];
      if (!sc) return;
      const data = { script: outline(), here: { page: at, title: sc.title, beat, saying: sc.beats[beat]?.say, html: sc.html?.slice(0, ASKED_PAGE_CHARS) }, ...(circled ? { circled } : {}) };
      const res = await ask({
        question: q, instructions: aside, validate: readAside, signal: AbortSignal.any([stop.signal, mine.signal]), timeoutMs: 240_000,
        data: { ...data, ...materialForAsk(sc, aside, { question: q, ...data }) },
      });
      if (!live() || mine.signal.aborted) return;
      if (res.status !== 'ready') {
        log(`Story question on "${sc.title}": ${res.message}`);
        return send({ type: 'noAside', text: res.message, question: q });
      }
      const extra = { id: `q${scenes.length}`, draw: '', ...res.payload, back: { scene, beat } };
      scenes.splice(scenes.indexOf(sc) + 1, 0, extra);
      send({ type: 'aside', scene: publicScene(extra) });
      sendPage(extra);
      speakAhead([extra]);
    },
    // The page says which real lines it is showing. Each stretch of lines becomes one pin, with everything said over it.
    // Returns the pins on the page now.
    pin(scene, beat, cards) {
      const sc = scenes.find(s => s.id === scene), say = sc?.beats[beat]?.say;
      if (!say) return [];
      return cards.flatMap(({ ref, startLine, endLine }) => {
        const e = evidence.find(x => x.id === ref), start = Math.max(e?.startLine, Math.round(startLine)), end = Math.min(e && lastLine(e), Math.round(endLine));
        if (!(start <= end)) return [];
        let pin = pins.find(p => p.ref === ref && p.start === start && p.end === end);
        if (!pin && pins.length >= MOST_PINS) return [];
        if (!pin) pins.push(pin = { ref, start, end, title: sc.title, says: [] });
        if (!pin.says.some(s => s.scene === scene && s.beat === beat)) { pin.says.push({ scene, beat, say }); changed(); }
        return [pin];
      });
    },
    get pins() { return pins; },
    cancelAsk() { asking?.abort(); },
    source: ref => evidence.find(e => e.id === ref),
    end() { stop.abort(); speech?.dispose(); speech = null; },
  };
}

module.exports = { createStory, PAGES_AHEAD, SPEECH_AHEAD };
