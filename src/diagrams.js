'use strict';

// Refresh the offline bundle from npm pack mermaid@11.17.2 by extracting
// package/dist/mermaid.min.js and package/LICENSE into media/vendor (MERMAID-LICENSE).
const diagramCSS = `
.diagram{margin:var(--s4) 0 0;padding:var(--s3) 0 0;border-top:1px solid var(--rule);min-width:0}
.diagram figcaption{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);color:var(--ink-2);font:500 var(--t2)/1.4 var(--code)}
.diagram-plot{overflow:auto;max-height:640px;margin-top:var(--s2);text-align:center}
.diagram-plot svg{display:block;margin:auto;height:auto;width:100%;max-width:100%}
.diagram-plot.zoom{max-height:70vh}
.diagram-plot.zoom svg{width:155%;min-width:420px;max-width:none!important}
.diagram-plot svg text{font-family:var(--code)!important}
.diagram details{margin-top:var(--s2);color:var(--ink-2);font:var(--t1)/1.5 var(--code)}
.diagram summary{cursor:pointer}
.diagram ol{margin:var(--s1) 0 0;padding-left:var(--s5)}
.diagram .skel{height:96px;border-radius:var(--r2);background:linear-gradient(90deg,var(--raise),var(--rule),var(--raise));background-size:200% 100%;animation:diagram-skel 1.2s linear infinite}
@keyframes diagram-skel{to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){.diagram .skel{animation:none}}
`;

// Stringified into the webview, so it may only use its arguments, globals and its own inner helpers.
// Only generated IDs and fixed syntax enter Mermaid's grammar; labels are sanitised and a model never supplies Mermaid text.
// The Mermaid bundle loads when the first diagram is drawn: window.vettedMermaid = { src, nonce } names where.
function renderDiagram(parent, card, view, only) {
  if (view?.trace?.hidden || !(window.mermaid || window.vettedMermaid?.src)) return;
  const label = value => {
    const raw = typeof value === 'object' ? JSON.stringify(value) : String(value ?? 'absent');
    const clean = raw.replace(/>=/g, '≥').replace(/<=/g, '≤').replace(/=>/g, '⇒')
      .replace(/%/g, ' percent').replace(/</g, '‹').replace(/>/g, '›').replace(/[^\p{L}\p{N} _.$,+/!?≥≤≠⇒‹›…^~()*'=-]/gu, ' ').replace(/\s+/g, ' ').trim();
    return clean.length > 48 ? clean.slice(0, 47) + '…' : clean || '…';
  };
  // Mindmap and timeline lines break on parentheses, colons and leading markers.
  const word = value => label(value).replace(/[():]/g, ' ').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim() || '…';
  const plain = value => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cap = (list, n) => (Array.isArray(list) ? list.slice(0, n) : []);

  // Colours come from the page's own tokens, resolved to rgb because Mermaid cannot read color-mix() or var().
  const light = document.body.matches('.vscode-light,.vscode-high-contrast-light');
  const fallback = light
    ? { ink: '#1c1c1c', ink2: '#5a5a5a', rule: '#d6d6d6', paper: '#f8f8f8', raise: '#efefef', no: '#8a1226', warn: '#925a00' }
    : { ink: '#e6e6e6', ink2: '#a0a0a0', rule: '#3a3a3a', paper: '#181818', raise: '#222222', no: '#e8696f', warn: '#eba002' };
  const hex = css => {
    let m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(css), rgb = m && [m[1], m[2], m[3]].map(Number);
    if (!rgb && (m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(css))) rgb = [m[1], m[2], m[3]].map(v => v * 255);
    if (!rgb) { // any other colour syntax: let a canvas turn it into pixels
      const g = document.createElement('canvas').getContext?.('2d');
      if (g) { g.fillStyle = '#000'; g.fillStyle = css; g.fillRect(0, 0, 1, 1); rgb = [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); }
    }
    return rgb && '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
  };
  const colors = {};
  for (const [name, token] of [['ink', '--ink'], ['ink2', '--ink-2'], ['rule', '--rule'], ['paper', '--paper'], ['raise', '--raise'], ['no', '--no'], ['warn', '--warn']]) {
    let value = fallback[name];
    if (typeof window.getComputedStyle === 'function' && document.body.append) {
      const probe = document.createElement('span');
      probe.style.color = `var(${token}, ${fallback[name]})`;
      document.body.append(probe);
      value = hex(window.getComputedStyle(probe).color) || value;
      probe.remove();
    }
    colors[name] = value;
  }
  const { ink, ink2, rule, paper, raise } = colors;

  const blocks = view?.blocks || [];
  const route = blocks.find(b => b.type === 'route' && b.nodes.length);
  const threshold = blocks.find(b => b.type === 'threshold') || (card?.visual?.type === 'threshold' && card.visual);
  const field = blocks.find(b => b.type === 'record' && b.fields.length)?.fields[0];
  const example = blocks.find(b => b.type === 'cases' && b.rows.length)?.rows[0];
  const related = card?.related?.items?.slice(0, 3);

  // One plan per diagram kind: caption, Mermaid source, and the same content in words.
  const typed = d => {
    const t = d?.type;
    if (t === 'flow') {
      const nodes = cap(d.nodes, 12), ids = new Map(nodes.map((n, i) => [n.id, 'N' + i]));
      const edges = cap(d.edges, 18).filter(e => ids.has(e.from) && ids.has(e.to));
      // A decision needs two ways out; with fewer it is an ordinary box. Decision labels wrap so the diamond stays small.
      const kinds = nodes.map(n => n.kind === 'decision' && edges.filter(e => e.from === n.id).length < 2 ? 'step' : n.kind);
      const wrap = text => label(text).split(' ').flatMap(w => w.match(/.{1,14}/gu)).reduce((lines, w) => (lines.length && (lines[lines.length - 1] + ' ' + w).length <= 13 ? lines.push(lines.pop() + ' ' + w) : lines.push(w), lines), []).join('<br/>');
      const shape = (n, i) => kinds[i] === 'decision' ? `N${i}{"${wrap(n.label)}"}` : kinds[i] === 'end' ? `N${i}(["${label(n.label)}"])` : `N${i}("${label(n.label)}")`;
      const at = kind => nodes.map((n, i) => kinds[i] === kind ? 'N' + i : '').filter(Boolean).join(',');
      const source = ['flowchart TD', ...nodes.map(shape),
        ...edges.map(e => `${ids.get(e.from)} -->${e.label ? `|"${label(e.label)}"|` : ''} ${ids.get(e.to)}`),
        `classDef vtDecision stroke:${colors.warn},stroke-width:2.5px`, `classDef vtEnd fill:${ink},stroke:${ink},color:${paper}`,
        ...['decision', 'end'].filter(at).map(k => `class ${at(k)} ${k === 'end' ? 'vtEnd' : 'vtDecision'}`)].join('\n');
      const items = nodes.map(n => {
        const out = edges.filter(e => e.from === n.id);
        const to = e => plain(nodes.find(x => x.id === e.to).label);
        return plain(n.label) + (out.length ? ': ' + out.map(e => e.label ? `if ${plain(e.label)}, ${to(e)}` : `then ${to(e)}`).join('; ') : ' (end)');
      });
      return nodes.length > 1 && edges.length && { title: plain(d.title) || 'Flow', source, items, kind: 'Flow' };
    }
    if (t === 'sequence') {
      const actors = cap(d.actors, 5), at = a => actors.indexOf(a);
      const messages = cap(d.messages, 10).filter(m => at(m.from) >= 0 && at(m.to) >= 0);
      const source = ['sequenceDiagram', ...actors.map((a, i) => `participant P${i} as ${label(a)}`),
        ...messages.map(m => `P${at(m.from)}${m.reply ? '-->>' : '->>'}P${at(m.to)}: ${label(m.text)}`)].join('\n');
      return actors.length > 1 && messages.length && { title: plain(d.title) || 'Sequence', source, items: messages.map(m => `${plain(m.from)} to ${plain(m.to)}: ${plain(m.text)}`), kind: 'Sequence' };
    }
    if (t === 'state') {
      const states = cap(d.states, 8), at = s => states.indexOf(s);
      const moves = cap(d.transitions, 12).filter(m => at(m.from) >= 0 && at(m.to) >= 0);
      const text = v => label(v).replace(/\bdirection\s+(LR|RL|TB|BT|TD)\b/gi, 'direction-$1'); // "direction LR" in a state label is read as a layout command
      const source = ['stateDiagram-v2', ...states.map((s, i) => `state "${text(s)}" as S${i}`),
        ...moves.map(m => `S${at(m.from)} --> S${at(m.to)}${m.label ? ` : ${text(m.label)}` : ''}`)].join('\n');
      return states.length > 1 && moves.length && { title: plain(d.title) || 'States', source, items: moves.map(m => `${plain(m.from)} to ${plain(m.to)}${m.label ? ` (${plain(m.label)})` : ''}`), kind: 'States' };
    }
    if (t === 'mindmap') {
      const branches = cap(d.branches, 6).filter(b => b?.label);
      const source = ['mindmap', `  root["${word(d.root)}"]`,
        ...branches.flatMap((b, i) => [`    B${i}["${word(b.label)}"]`, ...cap(b.children, 5).map((c, j) => `      C${i}x${j}["${word(c)}"]`)])].join('\n');
      return d.root && branches.length && { title: plain(d.title) || 'Overview', source, items: [plain(d.root), ...branches.map(b => `${plain(b.label)}${cap(b.children, 5).length ? ': ' + cap(b.children, 5).map(plain).join(', ') : ''}`)], kind: 'Overview' };
    }
    if (t === 'timeline') {
      const periods = cap(d.periods, 8).filter(p => p?.label && cap(p.events, 4).length);
      const source = ['timeline', ...(d.title ? [`  title ${word(d.title)}`] : []),
        ...periods.map(p => `  ${/^(?:title|section|accTitle|accDescr)\b/i.test(word(p.label)) ? 'Step ' : ''}${word(p.label)} : ${cap(p.events, 4).map(word).join(' : ')}`)].join('\n');
      return periods.length && { title: plain(d.title) || 'Timeline', source, items: periods.map(p => `${plain(p.label)}: ${cap(p.events, 4).map(plain).join(', ')}`), kind: 'Timeline' };
    }
  };

  const viewDiagram = () => typed(view?.diagram);
  const routePlan = () => route && {
    title: 'Code path', kind: 'Flow',
    items: route.edges.map(e => `${plain(route.nodes.find(n => n.id === e.from)?.label)} to ${plain(route.nodes.find(n => n.id === e.to)?.label)} (${plain(e.label || e.kind)})`),
    source: (ids => ['flowchart TD', ...route.nodes.map(n => `${ids.get(n.id)}("${label(n.label)}")`),
      ...route.edges.map(e => `${ids.get(e.from)} ${['uncertain', 'import'].includes(e.kind) ? '-.->' : '-->'}|"${label(e.label || e.kind)}"| ${ids.get(e.to)}`)].join('\n'))(new Map(route.nodes.map((n, i) => [n.id, 'N' + i]))),
  };
  const stepsPlan = () => view?.steps?.length > 1 && {
    title: 'Walkthrough', kind: 'Flow', items: view.steps.slice(0, 5).map(plain),
    source: 'flowchart TD\n' + view.steps.slice(0, 5).map((s, i) => `N${i}("${label(s)}")`).join(' --> '),
  };
  const examplePlan = () => (threshold || example) && (() => {
    const test = side => {
      if (example && !threshold) return label(example[side]);
      const { op, bound } = threshold[side];
      return `${passes(op, threshold.input, bound) ? 'Pass' : 'Fail'} at ${label(bound)}`;
    };
    const input = threshold ? `${label(threshold.field)} = ${label(threshold.input)}` : label(example.input);
    return {
      title: threshold ? 'Boundary example' : 'Example run', kind: 'Example',
      items: [`Input: ${input}`, `Before: ${test('before')}`, `After: ${test('after')}`],
      source: `sequenceDiagram
participant B as Before
participant I as Input
participant A as After
I->>B: ${input}
B-->>I: ${test('before')}
I->>A: ${input}
A-->>I: ${test('after')}`,
    };
  })();
  const recordPlan = () => field && {
    title: label(field.key), kind: 'Change', items: [`${plain(field.key)} was ${plain(field.before)}, now ${plain(field.after)}`],
    source: `stateDiagram-v2
state "Before · ${label(field.before)}" as A
state "After · ${label(field.after)}" as B
A --> B`,
  };
  const localPlan = () => typed(card?.local?.diagram);
  const relatedPlan = () => (related?.length || card?.risks?.length) && (() => {
    const links = related?.length ? related : card.risks.slice(0, 3);
    return {
      title: related?.length ? 'Related edits' : 'Review prompts', kind: 'Links', items: links.map(r => plain(r.label)),
      source: ['flowchart TD', `A("${label(card.symbol || card.label)}")`, ...links.map((r, i) =>
        `A ${r.exact === false ? '-.-' : '---'} B${i}("${label(r.label)}")`)].join('\n'),
    };
  })();
  // A change map: the changed files that refer to each other. Files with no link are left out.
  const mapPlan = () => {
    const edges = cap(view?.map?.edges, 30), linked = new Set(edges.flatMap(e => [e.from, e.to]));
    const nodes = cap(view?.map?.nodes, 60).filter(n => linked.has(n.id)).slice(0, 14), ids = new Map(nodes.map((n, i) => [n.id, 'N' + i]));
    const links = edges.filter(e => ids.has(e.from) && ids.has(e.to));
    const mark = level => level === 'critical' ? 'vtNo' : level === 'caution' ? 'vtWarn' : '';
    const used = ['vtNo', 'vtWarn'].filter(c => nodes.some(n => mark(n.level) === c));
    const source = ['flowchart LR', ...nodes.map((n, i) => `N${i}("${label(n.label)}")`),
      ...links.map(e => `${ids.get(e.from)} ${e.exact === false ? '-.->' : '-->'} ${ids.get(e.to)}`),
      ...used.map(c => `classDef ${c} stroke:${c === 'vtNo' ? colors.no : colors.warn},stroke-width:2.5px`),
      ...used.map(c => `class ${nodes.map((n, i) => mark(n.level) === c ? 'N' + i : '').filter(Boolean).join(',')} ${c}`)].join('\n');
    return links.length && { title: 'Changes map', kind: 'Map', source, items: links.map(e => `${plain(nodes.find(n => n.id === e.from).label)} refers to ${plain(nodes.find(n => n.id === e.to).label)}${e.exact === false ? ' (by name only)' : ''}`) };
  };

  const plan = only === 'changes' ? mapPlan()
    : viewDiagram() || routePlan() || stepsPlan() || examplePlan() || recordPlan() || localPlan() || relatedPlan();
  if (!plan) return;
  const { title, source, items, kind } = plan;

  // The first diagram starts loading the bundle; every figure waits on the same load.
  const state = renderDiagram.state ||= { cache: new Map(), id: 0 };
  if (!window.mermaid) {
    const { src, nonce } = window.vettedMermaid;
    state.loading ||= new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.nonce = nonce;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  const start = () => {
    const inlineFs = document.body?.style?.getPropertyValue?.('--fs');
    const compFs = !inlineFs && typeof window.getComputedStyle === 'function' && document.body
      ? (() => { try { return window.getComputedStyle(document.body)?.getPropertyValue?.('--fs'); } catch { return ''; } })()
      : '';
    const rawFs = parseFloat(inlineFs || compFs);
    const diagFont = Number.isFinite(rawFs) && rawFs > 0 ? Math.max(12, Math.round(rawFs) - 1) : 13;
    const key = [light, diagFont, ...Object.values(colors)].join();
    if (state.key !== key) {
      state.key = key;
      state.cache.clear();
      const scale = {};
      for (let i = 0; i < 12; i++) { scale['cScale' + i] = raise; scale['cScaleLabel' + i] = ink; scale['cScaleInv' + i] = ink2; }
      window.mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, htmlLabels: false,
        theme: 'base', themeVariables: {
          ...scale,
          darkMode: !light, fontFamily: 'Fira Code, monospace', fontSize: `${diagFont}px`, background: paper,
          primaryColor: raise, primaryTextColor: ink, primaryBorderColor: ink2, secondaryColor: raise, tertiaryColor: paper,
          lineColor: ink2, mainBkg: raise, nodeBorder: ink2, nodeTextColor: ink, clusterBkg: paper, clusterBorder: rule,
          edgeLabelBackground: paper, textColor: ink, titleColor: ink,
          actorBkg: raise, actorBorder: ink2, actorTextColor: ink, actorLineColor: rule,
          signalColor: ink2, signalTextColor: ink, labelBoxBkgColor: raise, labelBoxBorderColor: ink2, labelTextColor: ink,
          noteBkgColor: raise, noteTextColor: ink, noteBorderColor: rule, transitionColor: ink2, stateBkg: raise, stateLabelColor: ink,
        },
        themeCSS: `.mindmap-node text,.mindmap-node tspan{fill:${ink}!important}.mindmap-node rect,.mindmap-node path,.mindmap-node circle,.mindmap-node polygon{fill:${raise}!important;stroke:${ink2}!important}.edge{stroke:${rule}!important;stroke-width:2px!important}`,
        flowchart: { padding: 8, rankSpacing: 24, nodeSpacing: 12, wrappingWidth: 180 },
        sequence: { mirrorActors: false, width: 70, height: 32, actorMargin: 12, messageMargin: 22, messageFontSize: diagFont, actorFontSize: diagFont },
      });
    }
    if (!state.cache.has(source)) {
      if (state.cache.size >= 16) state.cache.delete(state.cache.keys().next().value);
      state.cache.set(source, window.mermaid.render('vettedGraph' + ++state.id, source));
    }
    return state.cache.get(source);
  };

  const box = document.createElement('figure'), head = document.createElement('figcaption');
  const toggle = document.createElement('button'), plot = document.createElement('div');
  const more = document.createElement('details'), summary = document.createElement('summary'), steps = document.createElement('ol');
  box.className = 'diagram';
  head.className = 'small';
  plot.className = 'diagram-plot';
  plot.tabIndex = 0;
  plot.setAttribute('aria-label', title);
  toggle.className = 'line small';
  toggle.type = 'button';
  toggle.textContent = 'Enlarge';
  toggle.onclick = () => {
    const zoom = plot.classList.toggle('zoom');
    toggle.textContent = zoom ? 'Fit' : 'Enlarge';
    if (zoom) plot.focus();
  };
  plot.onkeydown = e => {
    if (e.key === 'Escape' && plot.classList.contains('zoom')) { toggle.click(); toggle.focus(); }
    e.stopPropagation();
  };
  summary.textContent = 'Read as text';
  for (const text of items || []) {
    const li = document.createElement('li');
    li.textContent = text;
    steps.append(li);
  }
  more.append(summary, steps);
  head.append(title, toggle);
  box.append(head, plot);
  if (items?.length) box.append(more);
  parent.append(box);

  let skel;
  if (!window.mermaid) {
    skel = document.createElement('div');
    skel.className = 'skel';
    skel.setAttribute('aria-hidden', 'true');
    plot.append(skel);
  }
  // Keep the text and interactive controls usable if loading or rendering fails.
  Promise.resolve(window.mermaid ? start() : state.loading.then(start)).then(({ svg }) => {
    if (!box.isConnected) return;
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.documentElement.localName !== 'svg') return box.remove();
    const out = document.importNode(doc.documentElement, true);
    out.setAttribute('role', 'img');
    out.setAttribute('aria-label', `${kind}: ${(items || []).slice(0, 4).join('; ')}`.slice(0, 240));
    skel?.remove();
    plot.append(out);
  }, () => box.remove());
  return box;
}

module.exports = { renderDiagram, diagramCSS };
