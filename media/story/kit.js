'use strict';
// Runs inside the locked page, before the script a model wrote for it. Gives that script three things: `pen` to draw by
// hand, `story` to follow the voice, and real code and real data. It talks to the notebook only through fixed messages.
(() => {
  const boot = JSON.parse(document.getElementById('boot').textContent);
  const page = document.getElementById('page'), W = 1280, H = 720, NS = 'http://www.w3.org/2000/svg';
  const post = (type, more) => parent.postMessage({ story: { type, ...more } }, '*');
  const still = () => boot.reduced || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clean = v => String(v ?? '').slice(0, 300);

  let drawn = false;
  window.addEventListener('error', e => post('broke', { error: clean(e.message) + (e.lineno ? ` (line ${e.lineno})` : ''), drawn }));
  window.addEventListener('unhandledrejection', e => post('broke', { error: clean(e.reason?.message || e.reason), drawn }));

  // ---- The lock ----
  // The policy of the page stops every request, but it does not cover WebRTC, and a nested frame would bring a new copy of
  // whatever is removed here. Two things stop that. A frame can only run a script that carries the nonce, and nothing here
  // lets a page script learn it. And frames are refused: markup goes through the default Trusted Types policy, which the
  // browser enforces, and elements through createElement. A page script can change built-in methods, hence the ones kept aside.
  const NOT_HERE = ['iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'fencedframe', 'link', 'meta', 'base'], { apply } = Reflect;
  const tagOf = Object.getOwnPropertyDescriptor(Element.prototype, 'localName').get, inMarkup = new RegExp(`<(/?)((?:[^\\s<>/]*:)?(?:${NOT_HERE.join('|')}))\\b`, 'gi'); // in XML a tag may have a prefix
  const NONCE = document.currentScript.nonce, setNonce = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'nonce').set;
  let running = null;
  for (const type of [HTMLElement, SVGElement, MathMLElement]) delete type.prototype.nonce;
  delete SecurityPolicyViolationEvent.prototype.originalPolicy;
  for (const name of Object.getOwnPropertyNames(window)) if (/RTC|^XSLTProcessor$|^DOMParser$|^ReportingObserver$/.test(name)) delete window[name];
  for (const name of ['createElement', 'createElementNS']) {
    const make = Document.prototype[name];
    Document.prototype[name] = function (...args) {
      const node = apply(make, this, args), tag = apply(tagOf, node, []);
      for (let i = 0; i < NOT_HERE.length; i++) if (tag === NOT_HERE[i]) throw new Error(`A page cannot hold <${tag}>.`);
      return node;
    };
  }
  delete DOMImplementation.prototype.createDocument;
  Object.freeze(RegExp.prototype); Object.freeze(String.prototype);
  window.trustedTypes.createPolicy('default', { createHTML: s => s.replace(inMarkup, '<$1x-$2'), createScript: s => (s === running ? s : null) });
  document.addEventListener('click', e => { const a = e.target.closest?.('a[href]'); if (a && !a.getAttribute('href').startsWith('#')) e.preventDefault(); }, true);

  // ---- Beats: what is on the page is a function of the beat, so any moment can be jumped to ----
  let beat = boot.beat, playing = true;
  const listeners = [], moments = [];
  // "2" from beat 2 on, "2-4" only then, "0,3" exactly those.
  const shows = (spec, b) => String(spec).split(',').some(part => {
    const [a, z] = part.trim().split('-').map(Number);
    if (/^\d+\s*-\s*\d+$/.test(part.trim())) return b >= a && b <= z;
    return String(spec).includes(',') ? b === a : b >= a;
  });
  function enter(node) {
    if (still()) return;
    if (node.inkIn) return node.inkIn();
    const how = node.dataset.enter || 'write';
    if (how === 'none') return;
    const frames = how === 'pop' ? [{ opacity: 0, scale: .82 }, { opacity: 1, scale: 1 }]
      : how === 'fade' ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ clipPath: 'inset(-12% 100% -12% -4%)' }, { clipPath: 'inset(-12% -6% -12% -4%)' }];
    const ms = how === 'write' ? Math.min(1100, 260 + node.textContent.length * 11) : 320;
    node.animate(frames, { duration: ms, delay: Number(node.dataset.delay) || 0, easing: how === 'pop' ? 'cubic-bezier(.3,1.5,.5,1)' : 'ease-out', fill: 'backwards' });
  }
  function place(node, instant) {
    const on = shows(node.dataset.beat, beat), was = node.placed;
    node.placed = on;
    node.classList.toggle('off', !on);
    if (on && !was && !instant) enter(node);
  }
  function goTo(next, instant) {
    const from = beat;
    beat = next;
    for (const node of document.querySelectorAll('[data-beat]')) place(node, instant);
    for (const code of document.querySelectorAll('real-code')) code.look?.(beat, instant);
    for (const m of moments) {
      if (!m.done && beat >= m.n) { m.done = true; m.show({ instant }); } else if (m.done && beat < m.n) { m.done = false; m.undo?.(); }
    }
    if (from === -1 && !instant) for (const g of [art, svg].flatMap(s => [...s.querySelectorAll(':scope > g:not([data-beat])')])) if (g.inkIn && !still()) g.inkIn(); // the page waited unseen; draw it now
    if (from !== next || instant) for (const fn of listeners) fn(story.beat, { instant: !!instant });
    tidy();
    if (mounted && beat >= 0) post('code', { beat, cards: showing() });
  }
  // Which of the reader's real lines are on the page now: the lit ones, or the whole card if none are.
  function showing() {
    return [...page.querySelectorAll('real-code')].filter(n => n.list && !n.closest('.off') && n.checkVisibility({ visibilityProperty: true })).map(n => {
      const lit = [...n.list.querySelectorAll('.look')], lines = lit.length ? lit : [...n.list.children];
      return { ref: n.getAttribute('ref'), startLine: Number(lines[0]?.dataset.n), endLine: Number(lines.at(-1)?.dataset.n) };
    });
  }

  // ---- Notes keep clear of code and of each other ----
  // The model that lays out a page cannot see it. A note that would land on a code card or on other words moves up or down
  // to the nearest free place before it is seen, together with the lines right above and below it. What it was inside of,
  // or apart from, stays so.
  function tidy() {
    const rect = n => n.getBoundingClientRect(), range = document.createRange();
    const seen = where => [...page.querySelectorAll(where)].filter(n => !n.closest('.off') && n.checkVisibility({ visibilityProperty: true }));
    const over = (a, b, least) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > least;
    const inside = (a, b) => b.left >= a.left - 2 && b.right <= a.right + 2 && b.top >= a.top - 2 && b.bottom <= a.bottom + 2;
    const touching = (a, b) => over(a, b, Math.min(8, a.height * .3, b.height * .3)); // a line of handwriting has air above and below
    const under = (a, b) => b.top - a.bottom > -8 && b.top - a.bottom < 14 && (Math.abs(a.left - b.left) < 14 || Math.abs(a.left + a.right - b.left - b.right) < 28);

    const blocks = [], loose = new Set();
    for (const g of seen('#ink g.note')) {
      const m = g.getScreenCTM(), words = g.querySelector('.pen-text > span');
      if (!words || g.item.free || m.a !== 1 || m.b) continue; // already on the move, or turned
      const line = { g, words, r: rect(words) };
      loose.add(words);
      const block = blocks.find(b => b[0].g.dataset.beat === g.dataset.beat && b.some(o => under(o.r, line.r) || under(line.r, o.r)));
      if (block) block.push(line); else blocks.push([line]);
    }
    const written = seen('*').filter(n => !n.closest('svg,real-code,script,style') && [...n.childNodes].some(c => c.nodeType === 3 && c.data.trim()));
    const fixed = [...seen('real-code,button,input,select'), ...seen('.pen-text > span').filter(n => !loose.has(n))].map(rect);
    for (const n of written) { range.selectNodeContents(n); fixed.push(rect(range)); }
    const shapes = seen('.shape').map(n => ({ around: n.around, r: rect(n) }));
    blocks.forEach((block, i) => {
      if (block.some(({ r }) => fixed.some(o => touching(o, r)))) {
        const later = blocks.slice(i + 1).flat().map(l => l.r), others = shapes.filter(s => !block.some(l => l.g.item === s.around)).map(s => s.r); // its own marks come along
        const fits = dy => block.every(({ r }) => {
          const to = new DOMRect(r.x, r.y + dy, r.width, r.height);
          return to.top > 4 && to.bottom < H - 4 && ![...fixed, ...later].some(o => over(o, to, 2)) && others.every(s => (inside(s, r) ? inside(s, to) : over(s, r, 0) || !over(s, to, 0)));
        });
        for (let d = 4; d <= 140; d += 4) {
          const dy = [-d, d].find(fits);
          if (!dy) continue;
          for (const l of block) { l.g.item.put(l.g.item.at[0], l.g.item.at[1] + dy); l.r = rect(l.words); }
          break;
        }
      }
      fixed.push(...block.map(l => l.r));
    });
  }

  // ---- Real data and real code: the only source of real numbers ----
  const missing = (what, id, have) => new Error(`There is no ${what} "${id}". Available: ${Object.keys(have).join(', ') || 'none'}`);
  // A day alone means that day here. Without a time it would be read as midnight in London, the evening before in New York.
  const asDate = v => (typeof v === 'number' ? new Date(v < 1e11 ? v * 1000 : v) : new Date(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T00:00` : String(v).replace(' ', 'T')));
  function data(id) {
    const d = boot.data[id];
    if (!d) throw missing('data', id, boot.data);
    if (d.kind !== 'table') return { ...d, get: key => d.values?.find(v => v.key === key)?.value };
    const at = name => {
      const i = typeof name === 'number' ? name : d.columns.indexOf(name);
      if (i < 0) throw new Error(`"${d.name}" has no column "${name}". Columns: ${d.columns.join(', ')}`);
      return i;
    };
    const col = name => { const i = at(name), date = d.types?.[i] === 'date'; return d.rows.map(r => (date && r[i] != null ? asDate(r[i]) : r[i])); };
    return { ...d, col, points: (x, y) => { const xs = col(x), ys = col(y); return xs.map((v, i) => [v, ys[i]]).filter(p => p[0] != null && p[1] != null); } };
  }

  const TOKENS = /(\/\/.*$|#.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d[\d_.]*(?:e[+-]?\d+)?)\b|\b(const|let|var|function|return|if|else|elif|for|while|in|of|not|and|or|is|def|class|import|from|export|async|await|try|except|catch|finally|raise|throw|new|with|as|lambda|yield|break|continue|pass|func|fn|pub|use|struct|impl|match|type|interface|enum|public|private|static|void|None|True|False|null|nil|true|false|self|this)\b/g;
  function tint(li, text) {
    const code = document.createElement('span');
    let last = 0;
    for (const m of text.matchAll(TOKENS)) {
      if (m.index > last) code.append(text.slice(last, m.index));
      const i = document.createElement('i');
      i.className = m[1] ? (/^["'`]/.test(m[1]) ? 's' : 'c') : m[2] ? 'n' : 'k';
      i.textContent = m[0];
      code.append(i);
      last = m.index + m[0].length;
    }
    const tail = text.slice(last) || (last ? '' : ' ');
    if (tail) code.append(tail);
    li.append(code);
  }
  // <real-code ref="e1" lines="10-24" focus="1:12-13 2:18"></real-code>
  class RealCode extends HTMLElement {
    connectedCallback() {
      if (this.built) return;
      this.built = true;
      const src = boot.code[this.getAttribute('ref')];
      if (!src) throw missing('code', this.getAttribute('ref'), boot.code);
      const all = src.text.split('\n'), [a, b] = (this.getAttribute('lines') || '').split('-').map(Number);
      const from = Math.max(src.startLine, a || src.startLine), to = Math.min(src.startLine + all.length - 1, b || a || Infinity);
      const lines = all.slice(from - src.startLine, to - src.startLine + 1), indent = Math.min(...lines.filter(l => l.trim()).map(l => l.match(/^\s*/)[0].length));
      const where = document.createElement('button'), list = document.createElement('ol');
      where.className = 'where';
      where.textContent = `${src.name}, line ${from}${src.side === 'old' ? ' (before)' : ''}`;
      where.title = 'Open in the editor';
      where.onclick = () => post('open', { ref: this.getAttribute('ref'), startLine: from, endLine: Math.max(from, to) });
      lines.forEach((text, i) => {
        const li = document.createElement('li');
        li.dataset.n = from + i;
        tint(li, text.slice(Number.isFinite(indent) ? indent : 0));
        list.append(li);
      });
      this.replaceChildren(where, list);
      this.steps = (this.getAttribute('focus') || '').trim().split(/\s+/).filter(Boolean).map(s => {
        const [n, range] = s.split(':'), [x, y] = (range || '').split('-').map(Number);
        return { n: Number(n), x, y: y || x };
      }).sort((p, q) => p.n - q.n);
      this.list = list;
      this.look(beat, true);
      if (this.clientHeight && this.style.height) list.style.maxHeight = `calc(100% - ${where.offsetHeight}px)`;
    }
    look(b, instant) {
      const step = this.steps?.filter(s => s.n <= b).pop();
      this.list?.classList.toggle('looking', !!step);
      for (const li of this.list?.children || []) {
        const on = !!step && Number(li.dataset.n) >= step.x && Number(li.dataset.n) <= step.y;
        if (on && !li.classList.contains('look') && Number(li.dataset.n) === step.x) this.list.scrollTo({ top: li.offsetTop - this.list.clientHeight / 3, behavior: instant || still() ? 'auto' : 'smooth' });
        li.classList.toggle('look', on);
      }
    }
  }

  // ---- Pen ----
  const COLORS = { ink: '--ink', pencil: '--pencil', grey: '--pencil', gray: '--pencil', red: '--red', green: '--green', blue: '--blue', orange: '--orange', yellow: '--marker', marker: '--marker', 'marker-soft': '--marker-soft', paper: '--paper', card: '--card', rule: '--rule' };
  const paint = c => (COLORS[c] ? `var(${COLORS[c]})` : CSS.supports('color', c) ? c : 'var(--pencil)');
  const svgEl = (name, attrs = {}) => { const n = document.createElementNS(NS, name); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
  let seed = 7;

  function makePen(svg, defaults = {}) {
    const rc = window.rough.svg(svg);
    const root = defaults.into || svg;
    // Where this pen puts a scene: behind the page. A layer has its own group there, on the same beats.
    let behind = null;
    function back() {
      if (!art.parentElement) page.insertBefore(art, page.childNodes[0]); // only a page with a scene has this layer
      if (!defaults.into) return art;
      if (!behind) {
        behind = svgEl('g');
        art.append(behind);
        if (root.dataset.beat != null) { behind.dataset.beat = root.dataset.beat; place(behind, true); }
      }
      return behind;
    }

    const look = o => ({
      stroke: paint(o.color || 'ink'), strokeWidth: o.width || 2.3, roughness: o.rough ?? 1, bowing: 1.1, seed: o.seed || ++seed,
      preserveVertices: true, ...(o.dash ? { strokeLineDash: [9, 9], disableMultiStroke: true } : {}),
      ...(o.fill ? { fill: paint(o.fill), fillStyle: o.solid ? 'solid' : o.fillStyle || 'hachure', hachureGap: o.gap || 8, fillWeight: o.fillWeight || 2, hachureAngle: o.angle ?? -42 } : {}),
    });

    // Every drawn thing is one group. It knows its box, so arrows can find it and marks can circle it.
    function item(box, o, build, into = root) {
      const g = svgEl('g'), it = { g, box, links: [], at: [0, 0] };
      build(g);
      into.append(g);
      g.inkIn = () => inkIn(g, o);
      if (o.id) g.id = o.id;
      if (o.beat != null) { g.dataset.beat = o.until != null ? `${o.beat}-${o.until}` : o.beat; place(g, true); if (g.placed && defaults.still !== true && mounted) enter(g); }
      else if (!defaults.still && !o.still && mounted) enter(g);
      const shift = () => { g.style.transform = `translate(${it.at[0]}px, ${it.at[1]}px)`; for (const l of it.links) l(); };
      g.item = it;
      it.now = () => ({ x: box.x + it.at[0], y: box.y + it.at[1], w: box.w, h: box.h });
      it.put = (x, y) => { it.at = [x, y]; shift(); };
      it.move = (dx, dy, ms = 500) => {
        const [x0, y0] = it.at;
        it.free = true;
        return story.tween(ms, k => it.put(x0 + (dx - x0) * k, y0 + (dy - y0) * k));
      };
      it.pulse = () => { if (!still()) g.animate([{ scale: 1 }, { scale: 1.09 }, { scale: 1 }], { duration: 420, easing: 'ease-in-out' }); return it; };
      it.remove = () => g.remove();
      it.show = on => { g.classList.toggle('off', on === false); return it; };
      g.style.transformBox = 'fill-box'; g.style.transformOrigin = 'center';
      if (o.click) {
        g.classList.add('hit'); g.setAttribute('tabindex', '0'); g.setAttribute('role', 'button');
        if (o.label || o.name) g.setAttribute('aria-label', o.name || o.label);
        g.onclick = e => o.click(it, e);
        g.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); o.click(it, e); } };
      }
      if (o.drag) {
        g.classList.add('grab');
        g.onpointerdown = e => {
          const start = [...it.at], x = e.clientX, y = e.clientY;
          g.setPointerCapture(e.pointerId);
          g.onpointermove = m => { it.at = [start[0] + m.clientX - x, start[1] + m.clientY - y]; shift(); if (typeof o.drag === 'function') o.drag({ ...it.now(), item: it }); };
          g.onpointerup = () => { g.onpointermove = null; };
        };
      }
      return it;
    }

    // Lines draw themselves, then the words land.
    function inkIn(g, o) {
      const paths = [...g.querySelectorAll('path')].slice(0, 160), wait = o.delay || 0;
      const total = o.ms || Math.min(900, 340 + paths.length * 40);
      paths.forEach((p, i) => {
        const part = total / Math.max(1, Math.min(paths.length, 6)), delay = wait + Math.min(i, 5) * part * .7;
        if (p.hasAttribute('stroke-dasharray') || p.getAttribute('stroke') === 'none') return p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: part, delay, fill: 'backwards' });
        const len = p.getTotalLength() || 1;
        p.animate([{ strokeDasharray: `${len} ${len}`, strokeDashoffset: len }, { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0 }], { duration: Math.max(180, part * 1.5), delay, easing: 'cubic-bezier(.45,.05,.4,1)', fill: 'backwards' });
      });
      // A painted picture settles in, with the border of a print.
      for (const n of g.querySelectorAll('image,.mat,.tile')) n.animate([{ opacity: 0, scale: .92 }, { opacity: 1, scale: 1 }], { duration: 420, delay: wait, easing: 'ease-out', fill: 'backwards' });
      for (const t of g.querySelectorAll('foreignObject')) t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: wait + (paths.length ? total * .55 : 0), fill: 'backwards' });
    }

    function words(g, x, y, w, h, text, o = {}) {
      if (text == null || text === '') return null;
      const f = svgEl('foreignObject', { x, y, width: Math.max(1, w), height: Math.max(1, h) }), div = document.createElement('div');
      div.className = 'pen-text';
      let size = o.size || 22;
      Object.assign(div.style, { fontSize: `${size}px`, color: paint(o.textColor || (o.words && o.color) || 'ink'), fontWeight: o.bold ? 700 : o.weight || 500 });
      if (o.align) { div.style.textAlign = o.align; div.style.justifyContent = { left: 'flex-start', right: 'flex-end' }[o.align] || 'center'; }
      if (o.top) div.style.alignItems = 'flex-start';
      if (o.oneLine) div.style.whiteSpace = 'pre';
      if (o.mono) Object.assign(div.style, { fontFamily: 'var(--mono)', fontVariationSettings: 'normal' });
      const span = document.createElement('span');
      span.textContent = String(text);
      div.append(span); f.append(div); g.append(f);
      if (!g.isConnected) svg.append(g); // text can only be measured once it is in the page
      while (size > 13 && (span.offsetHeight > h + 2 || span.offsetWidth > w + 2)) div.style.fontSize = `${size -= 1}px`;
      return { f, div, span, size };
    }
    const label = (g, x, y, w, h, text, o) => words(g, x + 10, y + 6, w - 20, h - 12, text, o);
    const shape = (text, o) => (text && typeof text === 'object' ? [null, text] : [text, o || {}]);

    const pen = {
      svg,
      line: (x1, y1, x2, y2, o = {}) => item(span([[x1, y1], [x2, y2]]), o, g => g.append(rc.line(x1, y1, x2, y2, look(o)))),
      path: (d, o = {}) => item({ x: 0, y: 0, w: 0, h: 0 }, o, g => g.append(rc.path(d, look(o)))),
      curve: (pts, o = {}) => item(span(pts), o, g => g.append(rc.curve(pts, look(o)))),
      poly: (pts, o = {}) => item(span(pts), o, g => g.append(rc.polygon(pts, look(o)))),
      box: (x, y, w, h, t, o) => { const [text, opt] = shape(t, o); return item({ x, y, w, h }, { name: text, ...opt }, g => { g.classList.add('shape'); g.append(under(rc.rectangle(x, y, w, h, look(opt)), opt)); label(g, x, y, w, h, text, opt); }); },
      oval: (cx, cy, w, h, t, o) => { const [text, opt] = shape(t, o); return item({ x: cx - w / 2, y: cy - h / 2, w, h }, { name: text, ...opt }, g => { g.classList.add('shape'); g.append(under(rc.ellipse(cx, cy, w, h, look(opt)), opt)); label(g, cx - w * .39, cy - h * .37, w * .78, h * .74, text, opt); }); },
      diamond: (cx, cy, w, h, t, o) => { const [text, opt] = shape(t, o); return item({ x: cx - w / 2, y: cy - h / 2, w, h, diamond: true }, { name: text, ...opt }, g => { g.classList.add('shape'); g.append(under(rc.polygon([[cx, cy - h / 2], [cx + w / 2, cy], [cx, cy + h / 2], [cx - w / 2, cy]], look(opt)), opt)); label(g, cx - w * .3, cy - h * .3, w * .6, h * .6, text, opt); }); },
      // A piece of a painted picture, whole and centred in x, y, w, h, with its label under it.
      image(name, x, y, w, h, o = {}) {
        const pic = boot.pictures[name];
        if (pic === undefined) throw missing('picture', name, boot.pictures);
        if (!pic) { const plain = pen.box(x, y, w, h, o.label || name, o); plain.part = () => plain; return plain; }
        const under = o.label ? 34 : 0, fit = Math.min(w / pic.w, (h - under) / pic.h), pw = pic.w * fit, ph = pic.h * fit;
        const tile = pic.kind === 'object' && pic.cut; // most icons are dark: in the dark theme one lies on light paper
        const px = x + (w - pw) / 2, py = y + (h - under - ph) / 2, rim = tile ? 10 : pic.cut ? 0 : 9, scene = pic.kind === 'scene';
        const box = { x: px - rim, y: py - rim, w: pw + 2 * rim, h: ph + 2 * rim + under };
        const it = item(box, { name: o.label || name, ...o }, g => {
          g.classList.add(pic.cut ? 'cutout' : 'print');
          if (!scene) g.classList.add('shape');
          if (rim) g.append(svgEl('rect', { class: tile ? 'tile' : 'mat', x: px - rim, y: py - rim, width: pw + 2 * rim, height: ph + 2 * rim, ...(tile ? { rx: 14 } : { fill: 'var(--card)' }) }));
          g.append(svgEl('image', { href: pic.src, x: px, y: py, width: pw, height: ph, role: 'img', 'aria-label': o.label || name }));
          words(g, x, py + ph + rim, w, under, o.label, { ...o, size: 20 });
        }, scene || pic.kind === 'diagram' ? back() : root);
        // A painted diagram knows where its parts are. Each is something the pen can aim at, and moves with the picture.
        const boxes = pic.boxes || {}, where = ([bx, by, bw, bh]) => ({ x: px + it.at[0] + bx * pw, y: py + it.at[1] + by * ph, w: bw * pw, h: bh * ph });
        if (Object.keys(boxes).length) it.parts = () => Object.values(boxes).map(p => ({ label: p.label, ...where(p.box) }));
        it.part = part => {
          if (!it.parts) return it;
          if (!Object.hasOwn(boxes, part)) throw missing('part', part, boxes);
          return { of: it, links: it.links, get at() { return it.at; }, now: () => where(boxes[part].box) };
        };
        return it;
      },
      // x, y is the top left corner. With no width the line does not wrap.
      text(x, y, text, o = {}) {
        const opts = { align: 'left', top: true, words: true, size: 24, oneLine: !o.w, ...o }, box = { x, y, w: o.w || W, h: o.h || H };
        return item(box, { ms: 1, ...o }, g => {
          g.classList.add('note');
          const t = words(g, x, y, box.w, box.h, text, opts);
          if (!t) return;
          const w = t.span.offsetWidth + 4, h = t.span.offsetHeight + 4;
          const left = opts.align === 'center' && !o.w ? x - w / 2 : opts.align === 'right' && !o.w ? x - w : x;
          if (!o.w) { t.f.setAttribute('width', w); t.f.setAttribute('x', left); }
          t.f.setAttribute('height', h);
          const nudge = o.w && opts.align === 'center' ? (o.w - w) / 2 : o.w && opts.align === 'right' ? o.w - w : 0;
          Object.assign(box, { x: left + nudge, w, h });
        });
      },
      arrow(x1, y1, x2, y2, o = {}) {
        return item(span([[x1, y1], [x2, y2]]), o, g => drawArrow(g, [x1, y1], [x2, y2], o));
      },
      // An arrow between two drawn things, or elements. It follows them when they move.
      link(a, b, o = {}) {
        const seedling = ++seed, it = item({ x: 0, y: 0, w: 0, h: 0 }, o, g => route(g));
        function route(g) {
          const A = boxOf(a), B = boxOf(b), ca = [A.x + A.w / 2, A.y + A.h / 2], cb = [B.x + B.w / 2, B.y + B.h / 2];
          drawArrow(g, edge(A, cb), edge(B, ca), { seed: seedling, ...o });
        }
        const again = () => { it.g.replaceChildren(); route(it.g); };
        a.links?.push(again); b.links?.push(again);
        return it;
      },
      mark(target, kind = 'circle', o = {}) {
        if (kind === 'spotlight') return spotlight(target, o);
        const opts = { color: kind === 'highlight' ? 'marker' : 'red', width: 3, ...o };
        const box = grow(boxOf(target), o.pad ?? (kind === 'circle' ? 14 : 6)), { x, y, w, h } = box;
        const [x0, y0] = target?.links ? target.at : [0, 0], it = item(box, { ms: 520, ...opts }, g => {
          g.classList.add('shape'); g.around = target;
          const L = look(opts);
          if (kind === 'circle') g.append(rc.ellipse(x + w / 2, y + h / 2, w * 1.12, h * 1.22, { ...L, roughness: 1.5 }));
          else if (kind === 'underline') g.append(rc.line(x, y + h, x + w, y + h, { ...L, roughness: 1.6 }));
          else if (kind === 'box') g.append(rc.rectangle(x, y, w, h, L));
          else if (kind === 'strike') g.append(rc.line(x, y + h / 2, x + w, y + h / 2, { ...L, roughness: 1.6 }));
          else if (kind === 'cross') g.append(rc.line(x, y, x + w, y + h, L), rc.line(x + w, y, x, y + h, L));
          else if (kind === 'bracket') g.append(rc.linearPath([[x, y], [x - 12, y], [x - 12, y + h], [x, y + h]], L));
          else if (kind === 'highlight') g.append(svgEl('path', { d: `M${x} ${y + h * .56} L${x + w} ${y + h * .5}`, stroke: 'var(--marker-soft)', 'stroke-width': h * .82, fill: 'none', class: 'glow' }));
          else throw new Error(`pen.mark has no kind "${kind}"`);
        });
        target?.links?.push(() => it.put(target.at[0] - x0, target.at[1] - y0));
        return it;
      },
      // A small person: mood is happy, worried, puzzled or flat.
      person(x, y, o = {}) {
        const s = (o.size || 120) / 120, at = (a, b) => [x + a * s, y + b * s], c = o.color || 'ink', L = { ...look({ ...o, fill: undefined }), stroke: paint(c) };
        return item({ x, y, w: 80 * s, h: 120 * s }, o, g => {
          g.classList.add('shape');
          const line = (...p) => g.append(rc.curve(p.map(q => at(...q)), { ...L, roughness: .7 }));
          g.append(rc.circle(...at(40, 24), 42 * s, { ...L, roughness: .9 }));
          for (const ex of [32, 48]) g.append(rc.circle(...at(ex, 21), 3.6 * s, { ...L, fill: paint(c), fillStyle: 'solid', roughness: 0 }));
          const mood = o.mood || 'happy';
          line(...({ happy: [[31, 30], [40, 36], [49, 30]], worried: [[32, 36], [40, 30], [48, 36]], puzzled: [[33, 33], [40, 31], [47, 35]], flat: [[33, 33], [47, 33]] }[mood] || [[33, 33], [47, 33]]));
          if (mood === 'worried') { line([28, 14], [35, 12]); line([45, 12], [52, 14]); }
          line([40, 45], [41, 62], [40, 82]);
          line([40, 82], [32, 100], [27, 118]); line([40, 82], [48, 100], [54, 118]);
          if (mood === 'puzzled') { line([40, 56], [58, 58], [54, 38]); line([40, 56], [24, 66], [20, 78]); words(g, x + 58 * s, y - 14 * s, 26 * s, 34 * s, '?', { size: 28 * s, bold: true, textColor: c }); }
          else if (o.point) { line([40, 56], [60, 52], [80, 46]); line([40, 56], [26, 66], [22, 78]); }
          else { line([40, 56], [27, 64], [20, 76]); line([40, 56], [54, 64], [61, 76]); }
          if (o.label) words(g, x - 40 * s, y + 120 * s, 160 * s, 30, o.label, { size: 19, top: true });
        });
      },
      burst(x, y, o = {}) {
        const n = o.n || 12, r = o.r || 70;
        const it = item({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }, { ms: 260, ...o }, g => {
          for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; g.append(rc.line(x + Math.cos(a) * r * .5, y + Math.sin(a) * r * .5, x + Math.cos(a) * r, y + Math.sin(a) * r, look({ color: ['red', 'blue', 'orange', 'green'][i % 4], width: 3.4, ...o }))); }
        });
        if (o.beat == null) setTimeout(() => it.remove(), 900);
        return it;
      },
      flow: spec => drawFlow(pen, spec),
      chart: spec => drawChart(pen, rc, look, item, words, spec),
      // A layer can be cleared and redrawn as often as a slider moves.
      layer(o = {}) {
        const g = svgEl('g');
        root.append(g);
        if (o.beat != null) { g.dataset.beat = o.until != null ? `${o.beat}-${o.until}` : o.beat; place(g, true); }
        const sub = makePen(svg, { into: g, still: o.still !== false });
        return Object.assign(sub, { g, clear() { g.replaceChildren(); sub.clearBehind(); seed = 7; return sub; } });
      },
      on: (el, o) => makePen(el, o),
    };

    // Dims all but the target. For a part only its diagram is dimmed, under the pen's lines; else the whole page is.
    // It lasts for its own beat unless told otherwise: a second one would dim the first one's hole.
    function spotlight(target, o) {
      const pic = target?.of, area = pic ? pic.now() : { x: 0, y: 0, w: 1920, h: 1080 }; // as large as a page can grow
      const shade = svgEl('path', { 'fill-rule': 'evenodd', stroke: 'none' }); // no stroke: it fades in, it is not drawn
      const cut = () => shade.setAttribute('d', rounded(grow(area, 40), 0) + rounded(grow(boxOf(target), o.pad ?? 12), 18));
      cut();
      const [x0, y0] = target?.links ? target.at : [0, 0], it = item(boxOf(target), { ms: 420, ...o, until: o.until ?? o.beat, click: null, drag: null }, g => {
        g.classList.add('spot');
        const view = svgEl('svg', { x: area.x, y: area.y, width: area.w, height: area.h, viewBox: `${area.x} ${area.y} ${area.w} ${area.h}` }); // cuts the blur off at the edge
        view.append(shade);
        g.append(view);
      }, pic ? (defaults.into ? back() : pic.g.parentElement) : root); // a layer keeps its own: its beats, its clear()
      // Over a picture all of it moves along. Over the page only the hole does, or the page's edge would be left bright.
      target?.links?.push(pic ? () => it.put(target.at[0] - x0, target.at[1] - y0) : cut);
      return it;
    }

    function drawArrow(g, p, q, o) {
      const [x1, y1] = p, [x2, y2] = q, len = Math.hypot(x2 - x1, y2 - y1) || 1, bend = (o.bend || 0) * len;
      const mx = (x1 + x2) / 2 - ((y2 - y1) / len) * bend, my = (y1 + y2) / 2 + ((x2 - x1) / len) * bend, L = look(o);
      g.append(bend ? rc.curve([p, [mx, my], q], { ...L, roughness: .7 }) : rc.line(x1, y1, x2, y2, L));
      const head = (tip, from) => {
        const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]), s = o.head || 14;
        g.append(rc.linearPath([[tip[0] - s * Math.cos(a - .45), tip[1] - s * Math.sin(a - .45)], tip, [tip[0] - s * Math.cos(a + .45), tip[1] - s * Math.sin(a + .45)]], { ...L, strokeLineDash: undefined, roughness: .5 }));
      };
      head(q, bend ? [mx, my] : p);
      if (o.both) head(p, bend ? [mx, my] : q);
      if (o.label) {
        const t = words(g, mx - 110, my - 40, 220, 80, o.label, { size: o.size || 19, textColor: o.color || 'ink', words: true });
        const w = t.span.offsetWidth + 14, h = t.span.offsetHeight + 4, back = svgEl('rect', { x: mx - w / 2, y: my - h / 2, width: w, height: h, rx: 6, fill: 'var(--paper)' });
        g.insertBefore(back, t.f);
      }
    }
    // A filled shape keeps paper under its hatching so nothing shows through the words.
    function under(node, o) {
      if (o.fill && !o.solid) for (const p of node.querySelectorAll('path')) if (p.getAttribute('fill') === 'none' && p.getAttribute('stroke') === paint(o.fill)) p.style.opacity = o.shade ?? .42;
      return node;
    }
    pen.rect = pen.box;
    pen.clearBehind = () => behind?.replaceChildren();
    return pen;
  }

  const span = pts => { const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };
  const grow = (b, p) => ({ x: b.x - p, y: b.y - p, w: b.w + 2 * p, h: b.h + 2 * p });
  const rounded = ({ x, y, w, h }, radius) => {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2)), turn = (dx, dy) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
    return `M${x + r} ${y}h${w - 2 * r}${turn(r, r)}v${h - 2 * r}${turn(-r, r)}h${2 * r - w}${turn(-r, -r)}v${2 * r - h}${turn(r, -r)}z`;
  };
  function boxOf(t) {
    if (t?.now) return t.now();
    if (t?.box) return t.box;
    const el = typeof t === 'string' ? document.querySelector(t) : t;
    if (!el?.getBoundingClientRect) throw new Error(`Nothing on the page matches ${typeof t === 'string' ? `"${t}"` : 'that target'}`);
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  // Where the line from a box's middle to a point leaves the box, with a little air.
  function edge(b, to, air = 9) {
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, dx = to[0] - cx, dy = to[1] - cy, w = b.w / 2 + air, h = b.h / 2 + air;
    if (!dx && !dy) return [cx, cy];
    const k = b.diamond ? 1 / (Math.abs(dx) / w + Math.abs(dy) / h) : Math.min(w / Math.abs(dx || 1e-9), h / Math.abs(dy || 1e-9));
    return [cx + dx * Math.min(1, k), cy + dy * Math.min(1, k)];
  }

  // Boxes and arrows with the layout worked out: ranks by longest path, order by neighbours.
  function drawFlow(pen, { nodes, edges, x = 60, y = 60, w = W - 120, h = H - 120, dir = 'right', size = 21, ...rest }) {
    const by = new Map(nodes.map(n => [n.id, n])), links = edges.filter(e => by.has(e.from) && by.has(e.to) && e.from !== e.to);
    const rank = new Map(nodes.map(n => [n.id, 0])), index = new Map(nodes.map((n, i) => [n.id, i]));
    const forward = links.filter(e => index.get(e.from) < index.get(e.to)); // later nodes pointing back are loops
    for (const n of nodes) for (const e of forward) if (e.from === n.id) rank.set(e.to, Math.max(rank.get(e.to), rank.get(n.id) + 1));
    const cols = [];
    for (const n of nodes) (cols[n.rank ?? rank.get(n.id)] ||= []).push(n);
    const ranks = cols.filter(Boolean), pos = new Map(), across = dir === 'right';
    ranks.forEach((list, r) => {
      const score = n => { const from = forward.filter(e => e.to === n.id && pos.has(e.from)).map(e => pos.get(e.from)); return from.length ? from.reduce((a, b) => a + b, 0) / from.length : .5; };
      list.map(n => [score(n), n]).sort((a, b) => a[0] - b[0]).forEach(([, n], i) => pos.set(n.id, (i + .5) / list.length));
      list.r = r;
    });
    const most = Math.max(...ranks.map(l => l.length)), cw = (across ? w / ranks.length : w / most), ch = (across ? h / most : h / ranks.length);
    const bw = Math.min(250, cw * (across ? .66 : .82)), bh = Math.min(120, ch * (across ? .74 : .56)), out = {};
    ranks.forEach((list, r) => {
      for (const n of list) {
        const along = (r + .5) / ranks.length, side = pos.get(n.id), cx = x + (across ? along : side) * w, cy = y + (across ? side : along) * h;
        const o = { size, beat: rest.beat, ...n, id: undefined, label: undefined }, text = n.text ?? n.label;
        const iw = Math.min(250, cw * .82), ih = Math.min(210, ch * .92);
        out[n.id] = n.picture ? pen.image(n.picture, cx - iw / 2, cy - ih / 2, iw, ih, { ...o, label: text })
          : n.kind === 'decision' ? pen.diamond(cx, cy, bw * 1.16, bh * 1.35, text, { color: 'orange', ...o })
          : n.kind === 'end' ? pen.oval(cx, cy, bw, bh, text, { fill: 'pencil', ...o }) : pen.box(cx - bw / 2, cy - bh / 2, bw, bh, text, o);
      }
    });
    out.links = links.map(e => {
      const back = index.get(e.from) >= index.get(e.to), later = [by.get(e.from).beat, by.get(e.to).beat].filter(b => b != null);
      return pen.link(out[e.from], out[e.to], { bend: back ? .38 : 0, ...(later.length ? { beat: Math.max(...later) } : rest.beat != null ? { beat: rest.beat } : {}), delay: 260, ...e });
    });
    return out;
  }

  // Hand-drawn axes around honest data: the lines go exactly where the numbers say. Hovering reads values out.
  function drawChart(pen, rc, look, item, words, { x = 90, y = 70, w = 1080, h = 480, series = [], title, xLabel, yLabel, xDomain, yDomain, zero, format, xFormat, beat: at, yTicks = 5, xTicks = 6, ...rest }) {
    const d3 = window.d3, all = series.flatMap(s => s.points).filter(p => p && p[1] != null && Number.isFinite(+p[1]));
    if (!all.length) throw new Error('pen.chart needs at least one series with points [[x, y], ...]');
    const first = all[0][0], kind = first instanceof Date ? 'time' : typeof first === 'number' ? 'number' : 'band';
    const names = kind === 'band' ? [...new Set(all.map(p => p[0]))] : null, hasBars = series.some(s => s.kind === 'bars' || s.kind === 'area');
    const X = kind === 'band' ? d3.scaleBand(names, [x, x + w]).padding(.28) : (kind === 'time' ? d3.scaleTime() : d3.scaleLinear()).domain(xDomain || d3.extent(all, p => p[0])).range([x, x + w]);
    let [lo, hi] = yDomain || d3.extent(all, p => +p[1]);
    if (!yDomain && (zero || (zero !== false && hasBars))) { lo = Math.min(0, lo); hi = Math.max(0, hi); }
    if (lo === hi) { lo -= 1; hi += 1; }
    const Y = d3.scaleLinear([lo, hi], [y + h, y]);
    if (!yDomain) Y.nice(yTicks);
    const fmt = format || (v => (Math.abs(v) >= 1e5 ? d3.format('.3~s')(v) : d3.format(',.4~f')(v))), xf = xFormat || (kind === 'time' ? X.tickFormat(xTicks) : v => String(typeof v === 'number' ? d3.format(',.6~g')(v) : v));
    const frame = item({ x, y, w, h }, { beat: at, ...rest }, g => {
      for (const t of Y.ticks(yTicks)) {
        g.append(svgEl('line', { x1: x, x2: x + w, y1: Y(t), y2: Y(t), stroke: 'var(--rule)', 'stroke-width': 1.3 }));
        words(g, x - 98, Y(t) - 14, 88, 28, fmt(t), { size: 17, align: 'right', textColor: 'pencil' });
      }
      const ticks = kind === 'band' ? names : X.ticks(xTicks), step = kind === 'band' ? X.bandwidth() * 1.38 : 130;
      for (const t of ticks) words(g, (kind === 'band' ? X(t) + X.bandwidth() / 2 : X(t)) - step / 2, y + h + 8, step, kind === 'band' ? 44 : 28, xf(t), { size: 17, textColor: 'pencil', top: true });
      const base = kind === 'band' || hasBars ? Y(Math.min(Math.max(0, Y.domain()[0]), Y.domain()[1])) : y + h;
      g.append(rc.line(x, y - 8, x, y + h, look({ rough: .8 })), rc.line(x, base, x + w + 8, base, look({ rough: .8 })));
      if (title) words(g, x, y - 52, w, 40, title, { size: 25, bold: true, align: 'left' });
      if (yLabel) words(g, x - 4, y - (title ? 88 : 46), 420, 30, yLabel, { size: 18, align: 'left', textColor: 'pencil' });
      if (xLabel) words(g, x + w - 420, y + h + (kind === 'band' ? 50 : 34), 420, 30, xLabel, { size: 18, align: 'right', textColor: 'pencil' });
    });
    const bars = series.filter(s => s.kind === 'bars'), cx = v => (kind === 'band' ? X(v) + X.bandwidth() / 2 : X(v));
    const drawn = series.map((s, i) => {
      const color = s.color || ['blue', 'orange', 'green', 'red'][i % 4], pts = s.points.filter(p => p[1] != null && Number.isFinite(+p[1]));
      const o = { beat: s.beat ?? at, until: s.until, ms: s.ms || (s.kind === 'bars' ? 700 : 1300), color, delay: s.delay };
      return item({ x, y, w, h }, o, g => {
        if (s.kind === 'bars') {
          const slot = (kind === 'band' ? X.bandwidth() : Math.max(3, w / pts.length * .72)) / bars.length, n = bars.indexOf(s);
          for (const p of pts) {
            const left = cx(p[0]) - slot * bars.length / 2 + n * slot, top = Math.min(Y(p[1]), Y(0)), tall = Math.max(1, Math.abs(Y(p[1]) - Y(0))), c = typeof s.color === 'function' ? s.color(p) : color;
            g.append(rc.rectangle(left + 1, top, slot - 2, tall, { ...look({ color: c, fill: c, gap: 7, rough: .8 }), seed: ++seed }));
            if (s.values !== false && kind === 'band' && slot > 34) words(g, left - 20, p[1] < 0 ? top + tall + 2 : top - 30, slot + 40, 28, fmt(+p[1]), { size: 18, bold: true });
          }
        } else if (s.kind === 'dots') {
          for (const p of pts) g.append(svgEl('circle', { cx: cx(p[0]), cy: Y(p[1]), r: s.r || 5, fill: paint(color), 'fill-opacity': .72, stroke: 'none' }));
        } else {
          const path = d3.line(p => cx(p[0]), p => Y(p[1]))(pts);
          if (s.kind === 'area') g.append(svgEl('path', { d: d3.area(p => cx(p[0]), Y(Math.max(0, Y.domain()[0])), p => Y(p[1]))(pts), fill: paint(color), 'fill-opacity': .16, stroke: 'none' }));
          g.append(svgEl('path', { d: path, fill: 'none', stroke: paint(color), 'stroke-width': s.width || 3.2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', ...(s.dash ? { 'stroke-dasharray': '10 8' } : {}) }));
          if (s.label && s.labelAt !== false) {
            const end = pts[pts.length - 1];
            words(g, Math.min(x + w + 10, W - 130), Y(end[1]) - 16 + (s.labelShift || 0), Math.max(110, W - (x + w + 14)), 52, s.label, { size: 19, bold: true, align: 'left', top: true, textColor: color });
          }
        }
      });
    });
    // Reading values out
    const lines = series.map((s, i) => ({ s, color: s.color, item: drawn[i], sorted: s.points.filter(p => p[1] != null) }));
    const pad = svgEl('rect', { x, y, width: w, height: h, fill: 'transparent', style: 'pointer-events: all' }), hair = svgEl('line', { y1: y, y2: y + h, stroke: 'var(--pencil)', 'stroke-width': 1.4, 'stroke-dasharray': '4 5', visibility: 'hidden' });
    frame.g.append(hair, pad);
    pad.addEventListener('pointermove', e => {
      const px = e.clientX, near = kind === 'band' ? names.reduce((a, b) => (Math.abs(cx(b) - px) < Math.abs(cx(a) - px) ? b : a)) : X.invert(px);
      let shownAt = near;
      const rows = lines.filter(l => !l.item.g.classList.contains('off')).map(({ s, sorted }, i) => {
        const p = kind === 'band' ? sorted.find(q => q[0] === near) : sorted[Math.min(sorted.length - 1, d3.bisector(q => q[0]).center(sorted, near))];
        if (p && kind !== 'band') shownAt = p[0];
        return p && `${s.label || (lines.length > 1 ? `Line ${i + 1}` : yLabel || 'Value')}  ${fmt(+p[1])}`;
      }).filter(Boolean);
      hair.setAttribute('visibility', 'visible'); hair.setAttribute('x1', cx(shownAt)); hair.setAttribute('x2', cx(shownAt));
      readOut([kind === 'time' ? d3.timeFormat(shownAt.getHours() || shownAt.getMinutes() ? '%d %b %Y %H:%M' : '%d %b %Y')(shownAt) : xf(shownAt), ...rows].join('\n'), cx(shownAt), e.clientY);
    });
    pad.addEventListener('pointerleave', () => { hair.setAttribute('visibility', 'hidden'); readOut(''); });
    return { X, Y, x: cx, y: Y, frame, series: drawn, at: (vx, vy) => [cx(vx), Y(vy)] };
  }
  function readOut(text, x, y) {
    let box = document.getElementById('read-out');
    if (!box) { box = document.createElement('div'); box.id = 'read-out'; page.append(box); }
    box.hidden = !text;
    box.textContent = text;
    if (text) Object.assign(box.style, { left: `${Math.min(x + 16, W - box.offsetWidth - 8)}px`, top: `${Math.max(8, Math.min(y - box.offsetHeight - 12, H - box.offsetHeight - 8))}px` });
  }

  // ---- What the page script can call ----
  const story = window.story = {
    get beat() { return Math.max(0, beat); }, // -1 while the page waits, ready, for the reader
    beats: boot.beats,
    W, H, data, dark: document.documentElement.classList.contains('dark'),
    code: id => { const c = boot.code[id]; if (!c) throw missing('code', id, boot.code); return c.text; },
    on(fn) { listeners.push(fn); if (mounted) fn(story.beat, { instant: true }); },
    at(n, show, undo) { const m = { n, show, undo, done: false }; moments.push(m); if (mounted && beat >= n) { m.done = true; show({ instant: true }); } },
    // Motion that stops when the reader stops the story. Resolves when it is over.
    tween(ms, fn, ease = t => 1 - (1 - t) ** 3) {
      if (still() || ms <= 0) { fn(1); return Promise.resolve(); }
      return new Promise(resolve => {
        let spent = 0, last = performance.now();
        const step = now => {
          if (playing || story.poked) spent += now - last;
          last = now;
          fn(ease(Math.min(1, spent / ms)));
          if (spent < ms) requestAnimationFrame(step); else resolve();
        };
        requestAnimationFrame(step);
      });
    },
    done: text => post('done', { text: clean(text) }), // the reader did what a "wait" beat asked for
    note: text => post('note', { text: clean(text) }),
  };
  let mounted = false, held = [];
  const svg = svgEl('svg', { id: 'ink', viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'false' });
  page.append(svg);
  const art = svgEl('svg', { id: 'pen-scenes', viewBox: `0 0 ${W} ${H}` });
  window.pen = makePen(svg);
  document.addEventListener('pointerdown', () => { story.poked = true; }, true);

  // Stopped, a page shows its whole moment: a drawing under way is finished. Only what goes on and on is held.
  function rest() {
    const running = document.getAnimations().filter(a => a.playState === 'running'), long = running.filter(a => a.effect.getComputedTiming().endTime > 5000);
    for (const a of running) if (long.includes(a)) a.pause(); else a.finish();
    return long;
  }
  window.addEventListener('message', e => {
    if (e.source !== parent) return;
    const m = e.data?.kit;
    if (!m) return;
    if (m.type === 'beat') goTo(m.beat, m.instant);
    else if (m.type === 'play') {
      playing = m.on;
      if (m.on) { story.poked = false; for (const a of held) a.play(); held = []; } else { held = rest(); }
    } else if (m.type === 'theme') { document.documentElement.classList.toggle('dark', m.dark); story.dark = m.dark; }
    else if (m.type === 'textIn') post('text', { id: m.id, text: textIn(m.rect) });
  });
  // The words inside what the reader circled.
  function textIn(r) {
    const seen = [], hit = b => b.width && b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y;
    const parts = partsIn(r); // painted labels are not text, so the parts circled say theirs
    if (parts.length) seen.push(parts.join(', '));
    const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT), range = document.createRange();
    while (walk.nextNode() && seen.join(' ').length < 600) {
      const n = walk.currentNode;
      if (!n.data.trim() || n.parentElement.closest('script,style,.off')) continue;
      range.selectNodeContents(n);
      if ([...range.getClientRects()].some(hit)) seen.push(n.data.trim());
    }
    return seen.join(' ').slice(0, 600);
  }

  // The labels of the diagram parts whose middle is inside the circle, and of the smallest one the circle's middle is in.
  function partsIn(r) {
    const within = (b, x, y) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h, size = p => p.w * p.h;
    const all = [...page.querySelectorAll('g')].filter(g => g.item?.parts && !g.closest('.off')).flatMap(g => g.item.parts()).sort((a, b) => size(a) - size(b));
    const under = all.find(p => within(p, r.x + r.w / 2, r.y + r.h / 2));
    return [...new Set(all.filter(p => p === under || within(r, p.x + p.w / 2, p.y + p.h / 2)).map(p => p.label))];
  }

  document.addEventListener('keydown', e => {
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.key !== 'Escape') return;
    if (e.target.tagName === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
    if (![' ', 'ArrowLeft', 'ArrowRight', 'Escape', 'a', 'd', 'f'].includes(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    post('key', { key: e.key, shift: e.shiftKey });
  });

  // Words that outgrow the width the page gave them get smaller instead of spilling out.
  function snug(node) {
    if (node.closest('real-code, foreignObject, svg') || ![...node.childNodes].some(n => n.nodeType === 3 && n.data.trim())) return;
    node.style.fontSize = node.dataset.size ??= node.style.fontSize;
    const full = parseFloat(getComputedStyle(node).fontSize);
    for (let size = full; node.clientWidth && node.scrollWidth > node.clientWidth + 1 && size > full * .6;) node.style.fontSize = `${size -= 1}px`;
  }

  // How far the drawing really reaches, so the notebook can fit a page that ran over its edge.
  function reach() {
    let right = W, bottom = H;
    for (const n of page.querySelectorAll('*')) {
      if (n.closest('real-code ol, .spot') || n.tagName === 'SCRIPT' || n.tagName === 'STYLE' || n.id === 'ink' || n.id === 'pen-scenes') continue;
      if (n.closest('#pen-scenes') && /^(g|rect)$/i.test(n.tagName)) continue; // the rim of a full-page scene must not shrink the page
      const b = n.getBoundingClientRect();
      if (!b.width || !b.height || b.width > 4000) continue;
      right = Math.max(right, b.right); bottom = Math.max(bottom, b.bottom);
    }
    return { w: Math.min(Math.ceil(right), 1920), h: Math.min(Math.ceil(bottom), 1080) };
  }
  const inked = () => [...page.querySelectorAll('path,line,circle,rect,image,foreignObject,img,canvas,real-code,button,input')].length + page.innerText.trim().length;
  // The page's own script measures words, so it runs once the handwriting is loaded. It may still wait for "load" itself.
  const waiting = [];
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    target.addEventListener = (type, fn, o) => (type === 'load' || type === 'DOMContentLoaded' ? waiting.push(fn) : add(type, fn, o));
  }
  // A frame made while its tab is still opening has no size yet, and everything in it would measure as nothing.
  const laidOut = async () => { while (!page.offsetWidth) await new Promise(done => setTimeout(done, 40)); };
  Promise.all([...document.fonts].map(f => f.load())).then(laidOut).then(() => {
    customElements.define('real-code', RealCode);
    delete CustomElementRegistry.prototype.define; // a class made from an iframe would be one more way to get one
    const drawing = JSON.parse(document.getElementById('drawing').textContent);
    for (const s of [...document.scripts]) s.remove(); // their tags carry the nonce
    if (drawing.length) {
      const s = document.createElement('script');
      apply(setNonce, s, [NONCE]); s.textContent = running = `(function () {${drawing.join('\n;\n')}\n})()`; running = null;
      document.body.append(s);
    }
    for (const fn of waiting) fn.call(window, new Event('load'));
    window.onload?.(new Event('load'));
    page.querySelectorAll('*').forEach(snug);
    new MutationObserver(all => new Set(all.map(m => (m.target.nodeType === 3 ? m.target.parentElement : m.target))).forEach(n => n?.isConnected && snug(n))).observe(page, { childList: true, characterData: true, subtree: true });
    mounted = true;
    goTo(beat, true);
    if (!inked()) return post('broke', { error: 'The page is empty: nothing was drawn.', drawn });
    post('up', reach());
    drawn = true;
  });
})();
