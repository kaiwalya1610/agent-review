'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { renderDiagram } = require('../src/diagrams');
const { passes } = require('../src/walkthrough/blocks');

function capture() {
  const sources = [];
  const node = () => ({ append() {}, setAttribute() {}, remove() {} });
  const document = { createElement: node, body: { matches: () => false } };
  const mermaid = {
    initialize(config) { assert.equal(config.securityLevel, 'strict'); assert.equal(config.htmlLabels, false); },
    render(id, source) { sources.push(source); return Promise.resolve({ svg: '' }); },
  };
  const render = Function('window', 'document', 'passes', 'return ' + renderDiagram)({ mermaid }, document, passes);
  return { sources, draw: (card, view) => render(node(), card, view) };
}

test('AI step labels cannot add nodes, directives, links or HTML and redraws reuse the render', () => {
  const { sources, draw } = capture();
  const view = { steps: ['Read\n%%{init: x}%%\nclick N2 "javascript:alert(1)"', 'Write"] --> Evil[<script>'] };
  draw(null, view);
  draw(null, view);
  assert.equal(sources.length, 1);
  assert.match(sources[0], /^flowchart TD\nN0\("[^"\n]*"\) --> N1\("[^"\n]*"\)$/);
  assert.doesNotMatch(sources[0], /%%|<|javascript:|\[/);
});

test('routes use internal IDs, preserve uncertainty, and skip hidden predictions', () => {
  const { sources, draw } = capture();
  const view = { blocks: [{ type: 'route', nodes: [{ id: 'a?', label: 'Start' }, { id: 'b!', label: 'Finish' }],
    edges: [{ from: 'a?', to: 'b!', kind: 'uncertain' }] }] };
  draw(null, { ...view, trace: { hidden: true } });
  draw(null, view);
  assert.equal(sources.length, 1);
  assert.match(sources[0], /N0 -\.->\|"uncertain"\| N1/);
  assert.doesNotMatch(sources[0], /a\?|b!/);
});

test('boundary and record diagrams compare observed values in order', () => {
  const { sources, draw } = capture();
  draw({ visual: { type: 'threshold', field: 'total', input: 5, before: { op: '>=', bound: 5 }, after: { op: '>=', bound: 6 } } });
  draw(null, { blocks: [{ type: 'record', fields: [{ key: 'feature', before: false, after: true }] }] });
  assert.match(sources[0], /^sequenceDiagram[\s\S]*Pass at 5[\s\S]*Fail at 6/);
  assert.match(sources[1], /^stateDiagram-v2[\s\S]*Before · false[\s\S]*After · true/);
});

// A small DOM stand-in that keeps children and text, enough to see what a figure holds.
function dom({ mermaid, vettedMermaid, getComputedStyle, light = false } = {}) {
  const el = tag => ({
    tag, children: [], style: {}, className: '', classList: { toggle() { return false; }, contains() { return false; } },
    attrs: {}, isConnected: true, removed: false,
    append(...kids) { this.children.push(...kids); },
    setAttribute(k, v) { this.attrs[k] = v; },
    remove() { this.removed = true; },
    set textContent(v) { this.text = v; },
  });
  const sources = [], inits = [], scripts = [];
  const head = { append: s => scripts.push(s) };
  const document = {
    createElement: el, head, body: { matches: () => light, append() {} },
    importNode: n => n,
  };
  const win = { mermaid, vettedMermaid, getComputedStyle };
  if (mermaid) {
    mermaid.initialize = c => inits.push(c);
    mermaid.render = (id, source) => { sources.push(source); return Promise.resolve({ svg: '<svg/>' }); };
  }
  const svg = el('svg');
  const DOMParser = function () { this.parseFromString = () => ({ documentElement: Object.assign(svg, { localName: 'svg' }) }); };
  const render = Function('window', 'document', 'passes', 'DOMParser', 'return ' + renderDiagram)(win, document, passes, DOMParser);
  return { win, sources, inits, scripts, svg, parent: el('div'), draw: (card, view, only) => render(win_parent, card, view, only), render, document };
}
let win_parent;

function drawTyped(diagram, opts) {
  const d = dom({ mermaid: {}, ...opts });
  win_parent = d.parent;
  const figure = d.render(d.parent, null, { diagram }, undefined);
  return { ...d, figure, source: d.sources[0] };
}

const HOSTILE = ['title x', 'section x', 'end', 'classDef a fill:red', 'click A "javascript:alert(1)"', 'accTitle: x', '%%{init: {"securityLevel":"loose"}}%%',
  '- leading dash', '"] --> X["', 'a\nb\nclick X', '<script>alert(1)</script>', '::icon(fa fa-book)', ':::cls', 'a : b : c', '((x))', 'A --> B', '`md`', 'participant X',
  'note over A: x', 'state X', '[*] --> X', '}', ';', '#35;', 'direction LR', 'subgraph x', 'style A fill:#f00', 'linkStyle 0 stroke:red', '| *'];
const FORBIDDEN_LINE = /^\s*(?:click|style|linkStyle|accTitle|accDescr|%%|subgraph|direction|note|participant X|title\b.*(?:flowchart|mermaid)|\[\*\])/i;

test('every diagram type becomes fixed syntax with generated ids', () => {
  const flow = drawTyped({ type: 'flow', title: 'T', nodes: [{ id: 'q', label: 'order.amount ≥ 500?', kind: 'decision' }, { id: 'r', label: 'Return 0', kind: 'end' }, { id: 's', label: 'Go', kind: 'step' }],
    edges: [{ from: 'q', to: 'r', label: 'yes' }, { from: 'q', to: 's', label: 'no' }, { from: 's', to: 'r', label: '' }] }).source;
  assert.match(flow, /^flowchart TD\nN0\{"order\.amount<br\/>≥ 500\?"\}\nN1\(\["Return 0"\]\)\nN2\("Go"\)\nN0 -->\|"yes"\| N1\nN0 -->\|"no"\| N2\nN2 --> N1\n/);
  assert.match(flow, /classDef vtDecision stroke:#[0-9a-f]{6}[^\n]*\nclassDef vtEnd fill:#[0-9a-f]{6}[^\n]*\nclass N0 vtDecision\nclass N1 vtEnd$/);
  const seq = drawTyped({ type: 'sequence', actors: ['getUser', 'db'], messages: [{ from: 'getUser', to: 'db', text: 'query SELECT 1' }, { from: 'db', to: 'getUser', text: 'rows', reply: true }] }).source;
  assert.equal(seq, 'sequenceDiagram\nparticipant P0 as getUser\nparticipant P1 as db\nP0->>P1: query SELECT 1\nP1-->>P0: rows');
  const state = drawTyped({ type: 'state', states: ['^4.1', '^5.0'], transitions: [{ from: '^4.1', to: '^5.0', label: 'modified' }] }).source;
  assert.equal(state, 'stateDiagram-v2\nstate "^4.1" as S0\nstate "^5.0" as S1\nS0 --> S1 : modified');
  const mind = drawTyped({ type: 'mindmap', root: 'package.json', branches: [{ label: 'express', children: ['was ^4', 'now ^5'] }, { label: 'lodash', children: [] }] }).source;
  assert.equal(mind, 'mindmap\n  root["package.json"]\n    B0["express"]\n      C0x0["was ^4"]\n      C0x1["now ^5"]\n    B1["lodash"]');
  const time = drawTyped({ type: 'timeline', title: 'Release', periods: [{ label: 'v1', events: ['Ship', 'Fix'] }, { label: 'title', events: ['Rewrite'] }] }).source;
  assert.equal(time, 'timeline\n  title Release\n  v1 : Ship : Fix\n  Step title : Rewrite');
});

test('hostile text in every label position never adds a line, node, link or directive', () => {
  const lines = source => source.split('\n');
  for (const h of HOSTILE) {
    const cases = [
      [{ type: 'flow', title: h, nodes: [{ id: 'a', label: h, kind: 'decision' }, { id: 'b', label: h, kind: 'end' }, { id: 'c', label: h, kind: 'step' }], edges: [{ from: 'a', to: 'b', label: h }, { from: 'a', to: 'c', label: h }] }, 1 + 3 + 2 + 2 + 2],
      [{ type: 'sequence', title: h, actors: [h, 'db'], messages: [{ from: h, to: 'db', text: h }, { from: 'db', to: h, text: h, reply: true }] }, 1 + 2 + 2],
      [{ type: 'state', title: h, states: [h, 'b'], transitions: [{ from: h, to: 'b', label: h }] }, 1 + 2 + 1],
      [{ type: 'mindmap', title: h, root: h, branches: [{ label: h, children: [h, 'x'] }, { label: 'y', children: [h] }] }, 1 + 1 + 2 + 3],
      [{ type: 'timeline', title: h, periods: [{ label: h, events: [h, 'e2'] }, { label: 'p2', events: [h] }] }, 1 + 1 + 2],
    ];
    for (const [diagram, count] of cases) {
      const { source } = drawTyped(diagram);
      assert.equal(lines(source).length, count, `${diagram.type}: ${JSON.stringify(h)}\n${source}`);
      assert.doesNotMatch(source, /<script|javascript:|%%/i, h);
      assert.doesNotMatch(source, /<(?!br\/>)/, h);
      if (diagram.type === 'timeline') for (const line of lines(source).slice(2)) assert.doesNotMatch(line, /^\s*(?:title|section|acc(?:Title|Descr))\b/i, line);
      else for (const line of lines(source).slice(1)) assert.doesNotMatch(line, FORBIDDEN_LINE, `${diagram.type}: ${line}`);
    }
  }
});

test('a decision needs two ways out and long decision labels wrap', () => {
  const nodes = [{ id: 'a', label: 'Same password, same id', kind: 'decision' }, { id: 'b', label: 'Go', kind: 'step' }, { id: 'c', label: 'Stop', kind: 'end' }];
  const one = drawTyped({ type: 'flow', nodes, edges: [{ from: 'a', to: 'b', label: 'yes' }, { from: 'b', to: 'c', label: '' }] }).source;
  assert.match(one, /\nN0\("Same password, same id"\)\n/);
  assert.doesNotMatch(one, /vtDecision \S*N0|class N0/);
  const two = drawTyped({ type: 'flow', nodes, edges: [{ from: 'a', to: 'b', label: 'yes' }, { from: 'a', to: 'c', label: 'no' }] }).source;
  assert.match(two, /\nN0\{"Same<br\/>password,<br\/>same id"\}\n/);
  assert.match(two, /class N0 vtDecision/);
  const long = drawTyped({ type: 'flow', nodes: [{ id: 'a', label: 'qualifiesForDiscountOrderCheck', kind: 'decision' }, nodes[1], nodes[2]], edges: [{ from: 'a', to: 'b', label: 'yes' }, { from: 'a', to: 'c', label: 'no' }] }).source;
  assert.match(long, /\{"qualifiesForDi<br\/>scountOrderChe<br\/>ck"\}/);
});

test('local diagrams draw after the view, after the card visuals, and before related edits', () => {
  const local = { type: 'sequence', actors: ['a', 'b'], messages: [{ from: 'a', to: 'b', text: 'hi' }] };
  const run = (card, view) => { const d = dom({ mermaid: {} }); win_parent = d.parent; d.render(d.parent, card, view); return d.sources[0]; };
  const related = { items: [{ label: 'x.js:1', exact: true }] };
  assert.match(run({ local: { diagram: local }, related }, null), /^sequenceDiagram/);
  assert.match(run({ local: { diagram: local }, related }, { diagram: { type: 'state', states: ['p', 'q'], transitions: [{ from: 'p', to: 'q' }] } }), /^stateDiagram-v2/);
  assert.match(run({ local: { diagram: local }, visual: { type: 'threshold', field: 'n', input: 5, before: { op: '>=', bound: 5 }, after: { op: '>=', bound: 6 } } }, null), /Pass at 5/);
  assert.match(run({ related }, null), /^flowchart TD\nA\(/);
  assert.equal(run({ local: { diagram: { type: 'flow', nodes: [], edges: [] } } }, null), undefined);
});

test('a change map links changed files, dashes name-only links and leaves out unlinked files', () => {
  const d = dom({ mermaid: {} });
  win_parent = d.parent;
  const map = { nodes: [{ id: 'a', label: 'a.js:3', level: 'critical' }, { id: 'b', label: 'b.test.js:9' }, { id: 'c', label: 'c.js' }, { id: 'z', label: 'lonely' }], edges: [{ from: 'a', to: 'b', exact: true }, { from: 'a', to: 'c', exact: false }] };
  const figure = d.render(d.parent, null, { map, diagram: { type: 'sequence', actors: ['x', 'y'], messages: [{ from: 'x', to: 'y', text: 'no' }] } }, 'changes');
  assert.ok(figure);
  assert.match(d.sources[0], /^flowchart LR\nN0\("a\.js 3"\)\nN1\("b\.test\.js 9"\)\nN2\("c\.js"\)\nN0 --> N1\nN0 -\.-> N2\nclassDef vtNo stroke:#[0-9a-f]{6},stroke-width:2\.5px\nclass N0 vtNo$/);
  assert.doesNotMatch(d.sources[0], /lonely/);
  const many = { nodes: Array.from({ length: 30 }, (_, i) => ({ id: 'n' + i, label: 'f' + i })), edges: Array.from({ length: 29 }, (_, i) => ({ from: 'n' + i, to: 'n' + (i + 1), exact: true })) };
  const d2 = dom({ mermaid: {} });
  d2.render(d2.parent, null, { map: many }, 'changes');
  assert.equal(d2.sources[0].split('\n').filter(l => /^N\d+\(/.test(l)).length, 14);
  const d3 = dom({ mermaid: {} });
  assert.equal(d3.render(d3.parent, null, { map: { nodes: [{ id: 'a', label: 'a' }], edges: [] } }, 'changes'), undefined);
});

test('the Mermaid bundle loads once, on the first diagram, behind a skeleton', async () => {
  const d = dom({ vettedMermaid: { src: 'vscode-resource://m.js', nonce: 'abc' } });
  const view = { steps: ['One', 'Two'] };
  const a = d.render(d.parent, null, view), b = d.render(d.parent, null, { steps: ['Three', 'Four'] });
  assert.equal(d.scripts.length, 1);
  assert.equal(d.scripts[0].src, 'vscode-resource://m.js');
  assert.equal(d.scripts[0].nonce, 'abc');
  for (const f of [a, b]) {
    const plot = f.children.find(c => c.className === 'diagram-plot');
    assert.equal(plot.children[0].className, 'skel');
    assert.equal(plot.children[0].attrs['aria-hidden'], 'true');
  }
  assert.equal(d.sources.length, 0);
  d.win.mermaid = { initialize: c => d.inits.push(c), render: (id, s) => { d.sources.push(s); return Promise.resolve({ svg: '<svg/>' }); } };
  d.scripts[0].onload();
  await new Promise(r => setTimeout(r, 5));
  assert.equal(d.sources.length, 2);
  assert.equal(d.inits.length, 1);
  assert.equal(a.removed, false);
  const plot = a.children.find(c => c.className === 'diagram-plot');
  assert.equal(plot.children[0].removed, true); // skeleton gone
  assert.equal(plot.children[1].attrs.role, 'img');
  assert.match(plot.children[1].attrs['aria-label'], /^Flow: (?:One; Two|Three; Four)/);
});

test('a bundle that fails to load removes the figures and nothing else is drawn', async () => {
  const d = dom({ vettedMermaid: { src: 'x.js', nonce: 'n' } });
  const a = d.render(d.parent, null, { steps: ['One', 'Two'] });
  d.scripts[0].onerror(new Error('blocked'));
  await new Promise(r => setTimeout(r, 5));
  assert.equal(a.removed, true);
  assert.equal(dom({}).render({ append() {} }, null, { steps: ['One', 'Two'] }), undefined); // neither mermaid nor a loader
});

test('figures carry a text version, an Enlarge toggle and a summary on the svg', async () => {
  const d = drawTyped({ type: 'flow', title: 'Retry', nodes: [{ id: 'a', label: 'Tries left?', kind: 'decision' }, { id: 'b', label: 'Charge', kind: 'step' }, { id: 'c', label: 'Give up', kind: 'end' }],
    edges: [{ from: 'a', to: 'b', label: 'yes' }, { from: 'a', to: 'c', label: 'no' }] });
  await new Promise(r => setTimeout(r, 5));
  const [head, plot, details] = d.figure.children;
  assert.equal(head.children[0], 'Retry');
  assert.equal(head.children[1].text, 'Enlarge');
  assert.equal(details.tag, 'details');
  assert.equal(details.children[0].text, 'Read as text');
  assert.deepEqual(details.children[1].children.map(li => li.text), ['Tries left?: if yes, Charge; if no, Give up', 'Charge (end)', 'Give up (end)']);
  assert.equal(plot.children[0].attrs['aria-label'], 'Flow: Tries left?: if yes, Charge; if no, Give up; Charge (end); Give up (end)');
});

test('colours are resolved from the page tokens, and a theme change re-initialises and clears the cache', async () => {
  let ink = 'rgb(10, 20, 30)';
  const getComputedStyle = probe => ({ color: /--ink,/.test(probe.style.color) ? ink : 'color(srgb 0.5 0.5 0.5)' });
  const d = dom({ mermaid: {}, getComputedStyle });
  d.document.body.append = () => {};
  win_parent = d.parent;
  const view = { steps: ['One', 'Two'] };
  d.render(d.parent, null, view);
  assert.equal(d.inits.length, 1);
  const v = d.inits[0].themeVariables;
  assert.equal(v.primaryTextColor, '#0a141e');
  assert.equal(v.lineColor, '#808080');
  assert.equal(v.fontFamily, 'Fira Code, monospace');
  assert.equal(v.fontSize, '13px');
  d.render(d.parent, null, view);
  assert.equal(d.sources.length, 1); // same theme: cached
  ink = 'rgb(240, 240, 240)';
  d.render(d.parent, null, view);
  assert.equal(d.inits.length, 2);
  assert.equal(d.sources.length, 2); // theme changed: drawn again
  assert.equal(d.inits[1].themeVariables.primaryTextColor, '#f0f0f0');
  d.document.body.style = { getPropertyValue: k => (k === '--fs' ? '18px' : '') };
  d.render(d.parent, null, view);
  assert.equal(d.inits.length, 3);
  assert.equal(d.inits[2].themeVariables.fontSize, '17px');
});
