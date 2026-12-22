'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chartPanels, chartShared, chartsCSS } = require('../src/charts');

// The page gets the charts as text, so the tests run that text: functions that lean on module scope would fail here.
const page = new Function(`${chartShared.map(String).join('\n')}\nreturn { chartPanels, renderChart, renderChartPanel, spark };`)();

// A small stand-in for the DOM: enough to build, focus, click and press keys. innerHTML throws, as it must never be used.
class N {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.kids = []; this.dataset = {}; this.style = {}; this.className = ''; this._t = ''; }
  set textContent(v) { this._t = String(v); this.kids = []; }
  get textContent() { return this._t + this.kids.map(k => k.textContent).join(''); }
  set innerHTML(v) { throw new Error('innerHTML used'); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  append(...k) { this.kids.push(...k); }
  replaceChildren(...k) { this.kids = k; }
  focus() { this.owner.focused = this; }
  getBoundingClientRect() { return { left: 0, width: 300 }; }
  all() { return [this, ...this.kids.flatMap(k => k.all())]; }
  cls() { return this.attrs.class ?? this.className; }
}
function host() {
  const o = { focused: null, picked: [], shown: [], hidden: 0 };
  const make = tag => { const n = new N(tag); n.owner = o; return n; };
  o.h = {
    el: (tag, cls, text) => { const n = make(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; },
    svg: (tag, attrs) => { const n = make(tag); for (const k of Object.keys(attrs)) n.setAttribute(k, attrs[k]); return n; },
    tip: { show: (target, lines) => o.shown.push({ target, lines }), hide: () => { o.hidden++; } },
    pick: id => o.picked.push(id),
    width: 320,
  };
  return o;
}
const hasClass = (n, c) => n.cls().split(/\s+/).includes(c);
const byClass = (n, c) => n.all().filter(x => hasClass(x, c));
const marks = n => byClass(n, 'ch-m');
const key = (k, extra) => ({ key: k, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra });

// ---------- fixtures ----------
const hunk = (level, seen) => ({ cid: Math.random().toString(36), risks: level ? [{ level }] : [], state: { seen } });
const file = (id, path, added, removed, changes, edits, riskLevel, hunks) => ({ id, name: path.split('/').pop(), path, dir: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '', added, removed, changes, edits, riskLevel, hunks });
const FIX = {
  decided: 6, total: 10,
  stats: { accepted: 4, rejected: 2 },
  history: [
    { id: 'h4', action: 'accept', time: 121000, label: '', count: 1 },
    { id: 'h3', action: 'accept', time: 0, label: 'unknown time', count: 9 },
    { id: 'h2', action: 'reject', time: 61000, label: '', count: 1 },
    { id: 'h1', action: 'accept', time: 1000, label: '', count: 2 },
  ],
  overview: { functionsModified: { count: 3 }, functionsAdded: { count: 1 }, functionsRemoved: { count: 0 }, conditions: { count: 2 }, configChanges: { count: 0 }, dependencyChanges: { count: 0 }, testFiles: { count: 0 }, deletedCode: { count: 0 } },
  groups: [{
    files: [
      file('a', 'src/a.js', 10, 2, 2, 2, 'critical', [hunk('critical', true), hunk(null, false)]),
      file('b', 'src/b.js', 5, 5, 1, 1, 'caution', [hunk('caution', true)]),
      file('c', 'test/c.test.js', 20, 0, 1, 1, undefined, [hunk(null, false)]),
    ],
  }],
};
const panel = (panels, k) => panels.find(p => p.key === k);
const view = (p, k) => p.views.find(v => v.key === k).spec;

test('chartPanels: numbers match the hand-computed fixture', () => {
  const ps = chartPanels(FIX);
  assert.deepEqual(ps.map(p => p.key), ['progress', 'risk', 'size', 'kind', 'pace']);

  const pr = panel(ps, 'progress');
  assert.equal(pr.title, 'How far along is the review?');
  assert.equal(pr.summary, '6 of 10 changes decided (60%): 4 accepted, 2 rejected, 4 still to review.');
  assert.deepEqual(view(pr, 'gauge'), { type: 'gauge', label: 'decided', value: 6, max: 10 });
  assert.deepEqual(view(pr, 'donut').slices.map(s => s.value), [4, 2, 4]);
  assert.deepEqual(view(pr, 'funnel').steps.map(s => s.value), [10, 8, 6, 4]); // looked at = decided 6 + 2 seen of the 4 pending
  assert.deepEqual(pr.table.rows[0], ['Found', 10]);

  const risk = panel(ps, 'risk');
  assert.equal(risk.summary, '1 change high risk and 1 medium risk among 4 pending; the most is in src.');
  assert.deepEqual(view(risk, 'heat').rows.map(r => [r.name, r.vals.high, r.vals.medium, r.vals.low]), [['src', 1, 1, 1], ['test', 0, 0, 1]]);
  assert.deepEqual(risk.views.map(v => v.key), ['heat', 'stack']);
  assert.deepEqual(view(risk, 'heat').cols.map(c => c.short), ['High', 'Medium', 'Low/none']);

  const size = panel(ps, 'size');
  assert.equal(size.summary, 'test/c.test.js changed most: 20 lines added, 0 removed (48% of 42 changed lines in 3 files).');
  assert.deepEqual(view(size, 'stack').rows.map(r => [r.name, r.vals.added, r.vals.removed]), [['test/c.test.js', 20, 0], ['src/a.js', 10, 2], ['src/b.js', 5, 5]]);
  const sc = view(size, 'scatter');
  assert.equal(sc.yLabel, 'times edited');
  assert.deepEqual(sc.points.map(p => [p.id, p.x, p.y, p.s]), [['c', 20, 1, 'low'], ['a', 12, 2, 'high'], ['b', 10, 1, 'medium']]);
  assert.deepEqual(view(size, 'group').rows.map(r => [r.name, r.vals.added, r.vals.removed]), [['src', 15, 7], ['test', 20, 0]].sort((x, y) => (y[1] + y[2]) - (x[1] + x[2])));

  const kind = panel(ps, 'kind');
  assert.deepEqual(view(kind, 'rank').rows.map(r => [r.name, r.vals.v]), [['Functions edited', 3], ['Conditions changed', 2], ['Functions added', 1]]);
  assert.equal(kind.views.length, 2);

  const pace = panel(ps, 'pace');
  assert.equal(pace.summary, '4 changes decided over 2 minutes, earlier reviews included: 3 accepted, 1 rejected.');
  const line = view(pace, 'line');
  assert.deepEqual(line.xs, [1000, 61000, 121000]);
  assert.deepEqual(line.series.map(s => [s.key, s.values]), [['accepted', [2, 2, 3]], ['rejected', [0, 1, 1]]]);
  assert.deepEqual(view(pace, 'area').series[0].values, [2, 1, 1]);
});

test('chartPanels: empty, thin and unknown data leave panels out', () => {
  assert.deepEqual(chartPanels({ decided: 0, total: 0, stats: {}, history: [], overview: null, groups: [] }), []);
  assert.deepEqual(chartPanels({}), []);

  // one file: no ranking, no scatter, but progress and risk still answer
  const one = chartPanels({ decided: 0, total: 2, stats: {}, history: [], overview: null, groups: [{ files: [file('a', 'src/a.js', 3, 1, 2, 1, undefined, [hunk(null, false), hunk('caution', false)])] }] });
  assert.deepEqual(one.map(p => p.key), ['progress', 'risk']);
  assert.deepEqual(panel(one, 'risk').views.map(v => v.key), ['stack']); // heatmap needs 2 folders

  // everything decided
  const done = chartPanels({ decided: 5, total: 5, stats: { accepted: 4, rejected: 1 }, history: [], groups: [] });
  assert.equal(done.length, 1);
  assert.equal(done[0].summary, 'All 5 changes decided: 4 accepted, 1 rejected.');
  assert.deepEqual(done[0].views.map(v => v.key), ['gauge', 'donut', 'funnel']);

  // a single change has no funnel or split to speak of
  assert.deepEqual(chartPanels({ decided: 0, total: 1, stats: {}, groups: [] })[0].views.map(v => v.key), ['gauge']);

  // unknown times (0) and a single moment draw no time charts
  const hist = [{ action: 'accept', time: 0, count: 3 }, { action: 'reject', time: 0, count: 1 }];
  assert.equal(panel(chartPanels({ total: 1, history: hist }), 'pace'), undefined);
  assert.equal(panel(chartPanels({ total: 1, history: [{ action: 'accept', time: 500, count: 1 }, { action: 'reject', time: 500, count: 1 }] }), 'pace'), undefined);
  assert.equal(panel(chartPanels({ total: 1, history: [{ action: 'unknown', time: 5, count: 1 }, { action: 'accept', time: 9, count: 1 }] }), 'pace'), undefined);

  // radar needs three kinds, the ranked bar two
  const ov = (a, b, c) => ({ functionsModified: { count: a }, functionsAdded: { count: b }, conditions: { count: c } });
  assert.equal(panel(chartPanels({ total: 1, overview: ov(1, 0, 0) }), 'kind'), undefined);
  assert.deepEqual(panel(chartPanels({ total: 1, overview: ov(1, 2, 0) }), 'kind').views.map(v => v.key), ['rank']);
  assert.deepEqual(panel(chartPanels({ total: 1, overview: ov(1, 2, 3) }), 'kind').views.map(v => v.key), ['rank', 'radar']);

  // two files with the same edits count use changes for y
  const flat = chartPanels({ total: 3, groups: [{ files: [1, 2, 3].map(i => file(`f${i}`, `src/f${i}.js`, i, 0, i, 1, undefined, [])) }] });
  assert.equal(view(panel(flat, 'size'), 'scatter').yLabel, 'changes');
  assert.deepEqual(view(panel(flat, 'size'), 'scatter').points.map(p => p.y), [3, 2, 1]);
});

test('chartPanels: 200 files fold into top 8 plus one "more" row', () => {
  const files = Array.from({ length: 200 }, (_, i) => file(`f${i}`, `dir${i % 25}/file${i}.js`, 200 - i, i % 7, 1, 1 + (i % 3), i % 50 === 0 ? 'critical' : undefined, [hunk(i % 50 === 0 ? 'critical' : null, false)]));
  const ps = chartPanels({ decided: 0, total: 200, stats: {}, history: [], overview: null, groups: [{ files }] });
  const size = panel(ps, 'size'), stack = view(size, 'stack');
  assert.equal(stack.rows.length, 9);
  assert.equal(stack.rows[8].name, '192 more files');
  assert.equal(stack.rows[8].id, undefined);
  const lines = f => f.added + f.removed, sorted = files.slice().sort((a, b) => lines(b) - lines(a) || a.path.localeCompare(b.path));
  assert.equal(stack.rows[0].full, sorted[0].path);
  assert.equal(stack.rows[8].vals.added, sorted.slice(8).reduce((n, f) => n + f.added, 0));
  assert.equal(view(size, 'scatter').points.length, 200);
  assert.equal(view(size, 'group').rows.length, 9);
  assert.equal(size.table.rows.length, 21);
  assert.equal(size.table.rows[20][0], '180 more files');
  const risk = panel(ps, 'risk');
  assert.equal(view(risk, 'stack').rows.length, 9);
  assert.equal(view(risk, 'stack').rows.reduce((n, r) => n + r.vals.high + r.vals.medium + r.vals.low, 0), 200);
});

// ---------- rendering ----------
const BAD = /NaN|undefined|Infinity|\[object/;
function clean(root) {
  for (const n of root.all()) {
    for (const [k, v] of Object.entries(n.attrs)) assert.ok(!BAD.test(v), `${n.tag}@${k}="${v}"`);
    assert.ok(!BAD.test(n._t), `${n.tag} text "${n._t}"`);
  }
}
const num = (n, k) => Number(n.attrs[k]);
const segs = n => byClass(n, 'ch-v');

test('every chart type draws clean attributes for typical, zero, single and huge values', () => {
  const o = host();
  const specs = [];
  for (const p of chartPanels(FIX)) for (const v of p.views) specs.push(v.spec);
  const big = 1e12, rows = vals => [{ name: 'a', full: 'a', vals }, { name: 'b', full: 'b', vals }];
  const S = [{ key: 'x', name: 'X', tone: 'ink', pat: 0 }, { key: 'y', name: 'Y', tone: 'ink3', pat: 1 }];
  for (const v of [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: big, y: 1 }]) {
    specs.push({ type: 'stack', label: 's', rows: rows(v), series: S }, { type: 'group', label: 'g', rows: rows(v), series: S }, { type: 'rank', label: 'r', unit: 'u', rows: rows(v), series: S.slice(0, 1) });
    specs.push({ type: 'heat', label: 'h', rows: rows(v), cols: S.map(s => ({ ...s, short: s.name })) });
    specs.push({ type: 'donut', label: 'd', unit: 'changes', slices: S.map(s => ({ ...s, value: v[s.key] })) });
    specs.push({ type: 'funnel', label: 'f', steps: [{ name: 'a', value: v.x, tone: 'ink3' }, { name: 'b', value: v.y, tone: 'ok' }] });
    specs.push({ type: 'radar', label: 'rd', axes: [{ name: 'a', full: 'a', value: v.x }, { name: 'b', full: 'b', value: v.y }, { name: 'c', full: 'c', value: 0 }] });
    specs.push({ type: 'scatter', label: 'sc', xLabel: 'x', yLabel: 'y', series: S, points: [{ id: 'p', name: 'p', full: 'p', x: v.x, y: v.y, s: 'x' }] });
    specs.push({ type: 'gauge', label: 'decided', value: v.x, max: v.x });
    specs.push({ type: 'line', label: 'l', xs: [0, big], series: S.map(s => ({ ...s, values: [0, v[s.key]] })) });
    specs.push({ type: 'area', label: 'a', xs: [5, 6], series: [{ ...S[0], values: [v.x, v.y] }] });
  }
  specs.push({ type: 'donut', label: 'd', unit: 'changes', slices: [{ ...S[0], value: 5 }] }); // one slice is a full ring
  for (const w of [300, 340, 420]) for (const spec of specs) clean(page.renderChart(o.h, spec, w).top);
  clean(page.spark(o.h, [1, 1, 1], 'flat'));
  clean(page.spark(o.h, [], 'none'));
  clean(page.spark(o.h, [3], 'one'));
});

test('geometry: stack widths add up, donut angles are 360, funnel only narrows, gauge arc follows the share', () => {
  const o = host();
  const ps = chartPanels(FIX);

  const stack = page.renderChart(o.h, view(panel(ps, 'size'), 'stack'), 320).top;
  const rows = marks(stack);
  assert.equal(rows.length, 3);
  const scale = Math.max(...rows.map(r => segs(r).reduce((n, s) => n + num(s, 'data-w'), 0) + 2 * (segs(r).length - 1))) / 20; // widest row is 20 lines
  rows.forEach((r, i) => {
    const s = segs(r), total = s.reduce((n, x) => n + num(x, 'data-v'), 0), drawn = s.reduce((n, x) => n + num(x, 'data-w'), 0) + 2 * (s.length - 1);
    assert.ok(Math.abs(drawn - total * scale) < 0.1 * s.length, `row ${i}: ${drawn} vs ${total * scale}`);
  });
  assert.equal(segs(rows[0]).length, 1); // 20 added, 0 removed draws one segment

  const donut = page.renderChart(o.h, view(panel(ps, 'progress'), 'donut'), 320).top;
  const deg = byClass(donut, 'ch-v').map(n => num(n, 'data-deg'));
  assert.equal(deg.length, 3);
  assert.ok(Math.abs(deg.reduce((a, b) => a + b, 0) - 360) < 0.05);
  assert.deepEqual(deg.map(d => Math.round(d)), [144, 72, 144]);

  const funnel = page.renderChart(o.h, view(panel(ps, 'progress'), 'funnel'), 320).top;
  const widths = byClass(funnel, 'ch-v').map(n => num(n, 'width'));
  assert.equal(widths.length, 4);
  assert.deepEqual(widths, widths.slice().sort((a, b) => b - a));
  assert.ok(widths[0] > widths[3]);

  const gauge = page.renderChart(o.h, view(panel(ps, 'progress'), 'gauge'), 320).top;
  assert.match(marks(gauge)[0].attrs['aria-label'], /6 of 10 decided \(60%\)/);
  assert.equal(byClass(gauge, 'ch-v').length, 1);
  const none = page.renderChart(o.h, { type: 'gauge', label: 'decided', value: 0, max: 5 }, 320).top;
  assert.equal(byClass(none, 'ch-v').length, 0); // nothing decided draws only the track
});

test('every mark is focusable, named, and shows its tooltip on hover and on focus', () => {
  const o = host();
  for (const p of chartPanels(FIX)) for (const v of p.views) {
    const m = marks(page.renderChart(o.h, v.spec, 320).top);
    assert.ok(m.length > 0, v.key);
    for (const g of m) {
      assert.equal(g.attrs.tabindex, '0', v.key);
      assert.ok(['img', 'button'].includes(g.attrs.role));
      assert.ok(g.attrs['aria-label'].length > 3, v.key);
      const hit = g.kids[0];
      if (hit.tag === 'rect') assert.ok(num(hit, 'width') >= 24 && num(hit, 'height') >= 24, `${v.key} hit ${hit.attrs.width}x${hit.attrs.height}`);
    }
  }
  const g = marks(page.renderChart(o.h, view(panel(chartPanels(FIX), 'size'), 'stack'), 320).top)[0];
  o.shown.length = 0;
  g.onpointerenter();
  g.onfocus();
  assert.equal(o.shown.length, 2);
  assert.equal(o.shown[0].target, g);
  assert.deepEqual(o.shown[0].lines, ['test/c.test.js', '20 added', '0 removed']);
  g.onblur();
  g.onpointerleave();
  assert.equal(o.hidden, 2);
});

test('marks with an id are buttons: Enter, Space and click call pick(id); others ignore them', () => {
  const o = host();
  const stack = page.renderChart(o.h, view(panel(chartPanels(FIX), 'size'), 'stack'), 320).top, m = marks(stack);
  assert.equal(m[0].attrs.role, 'button');
  const e = key('Enter');
  m[0].onkeydown(e);
  m[1].onkeydown(key(' '));
  m[2].onclick();
  assert.deepEqual(o.picked, ['c', 'a', 'b']);
  assert.ok(e.prevented && e.stopped); // the page's own shortcuts must not also fire
  const tab = key('Tab');
  m[0].onkeydown(tab);
  assert.ok(!tab.stopped);

  const kind = marks(page.renderChart(o.h, view(panel(chartPanels(FIX), 'kind'), 'rank'), 320).top);
  assert.equal(kind[0].attrs.role, 'img');
  kind[0].onkeydown(key('Enter'));
  kind[0].onclick();
  assert.equal(o.picked.length, 3);

  const bare = host();
  delete bare.h.pick;
  const g = marks(page.renderChart(bare.h, view(panel(chartPanels(FIX), 'size'), 'stack'), 320).top)[0];
  assert.equal(g.attrs.role, 'img');
  g.onkeydown(key('Enter'));
  g.onclick(); // no pick callback: nothing to call, nothing thrown
});

test('beyond 12 marks one is in the tab order and the arrows rove', () => {
  const o = host();
  const files = Array.from({ length: 30 }, (_, i) => file(`f${i}`, `src/f${i}.js`, 30 - i, 1, 1, 1, undefined, []));
  const sc = view(panel(chartPanels({ total: 30, groups: [{ files }] }), 'size'), 'scatter');
  const m = marks(page.renderChart(o.h, sc, 320).top);
  assert.equal(m.length, 30);
  assert.deepEqual([m[0], m[1], m[29]].map(g => g.attrs.tabindex), ['0', '-1', '-1']);
  m[0].onkeydown(key('ArrowRight'));
  assert.equal(o.focused, m[1]);
  assert.deepEqual([m[0], m[1]].map(g => g.attrs.tabindex), ['-1', '0']);
  m[1].onkeydown(key('End'));
  assert.equal(o.focused, m[29]);
  m[29].onkeydown(key('ArrowRight')); // the end stays put
  assert.equal(o.focused, m[29]);
  m[29].onkeydown(key('Home'));
  assert.equal(o.focused, m[0]);
});

test('line and area: one inspector, arrow keys and pointer move the crosshair and fill the tooltip', () => {
  const o = host();
  const line = view(panel(chartPanels(FIX), 'pace'), 'line'), top = page.renderChart(o.h, line, 320).top;
  const [g] = marks(top), cross = byClass(top, 'ch-x')[0];
  assert.equal(marks(top).length, 1);
  assert.equal(cross.attrs.visibility, 'hidden');
  g.onfocus();
  assert.equal(cross.attrs.visibility, 'visible');
  assert.equal(o.shown.at(-1).lines.length, 3);
  assert.deepEqual(o.shown.at(-1).lines.slice(1), ['3 accepted so far', '1 rejected so far']);
  const x2 = Number(cross.attrs.x1);
  g.onkeydown(key('ArrowLeft'));
  assert.ok(Number(cross.attrs.x1) < x2);
  assert.deepEqual(o.shown.at(-1).lines.slice(1), ['2 accepted so far', '1 rejected so far']);
  g.onkeydown(key('Home'));
  assert.deepEqual(o.shown.at(-1).lines.slice(1), ['2 accepted so far', '0 rejected so far']);
  g.onpointermove({ clientX: 300 });
  assert.deepEqual(o.shown.at(-1).lines.slice(1), ['3 accepted so far', '1 rejected so far']);
  g.onblur();
  assert.equal(cross.attrs.visibility, 'hidden');
  assert.match(g.attrs['aria-label'], /accepted so far/);
});

test('hostile file names reach the page as text only', () => {
  const o = host(), evil = '<img src=x onerror=alert(1)>/"><script>alert(2)</script>.js';
  const files = [1, 2, 3].map(i => file(`id${i}`, `${evil}${i}`, 10 * i, 1, 1, 1, i === 1 ? 'critical' : undefined, [hunk(i === 1 ? 'critical' : null, false)]));
  const ps = chartPanels({ decided: 0, total: 3, stats: {}, groups: [{ files }] });
  const docs = [];
  for (const p of ps) {
    const sec = page.renderChartPanel(o.h, p, {}, () => {});
    docs.push(sec);
    for (const n of sec.all()) assert.ok(!['img', 'script', 'iframe'].includes(n.tag), n.tag);
  }
  const text = docs.map(d => d.textContent).join('\n');
  assert.ok(text.includes('<img src=x'), 'the name is shown, as text');
  const tip = marks(docs[2])[0].attrs['aria-label'];
  assert.ok(tip.includes(evil.slice(0, 30)));
  assert.ok(!chartShared.map(String).join('\n').includes('innerHTML ='));
});

test('panel: view switcher, legend toggles remove a series, the last series stays, the table is there', () => {
  const o = host(), changes = [], size = panel(chartPanels(FIX), 'size'), st = {};
  const sec = page.renderChartPanel(o.h, size, st, () => changes.push(JSON.stringify(st)));
  const k = s => sec.all().find(n => n.dataset.key === s);

  assert.equal(sec.all().find(n => n.tag === 'h3').textContent, size.title);
  assert.equal(st.view, 'stack');
  for (const v of ['stack', 'scatter', 'group']) assert.ok(k(`local|chart|size|${v}`), v);
  assert.equal(k('local|chart|size|stack').attrs['aria-pressed'], 'true');
  assert.equal(k('local|chart|size|scatter').attrs['aria-pressed'], 'false');
  const drawn = () => byClass(byClass(sec, 'ch-body')[0], 'ch-v');
  assert.ok(drawn().some(n => n.attrs['data-key'] === 'removed'));

  // legend: both series on, hiding one removes its segments
  const added = k('local|chart|size|legend|added'), removed = k('local|chart|size|legend|removed');
  assert.equal(added.attrs['aria-pressed'], 'true');
  removed.onclick();
  assert.deepEqual(st.off, ['removed']);
  assert.equal(removed.attrs['aria-pressed'], 'false');
  assert.ok(drawn().length > 0 && drawn().every(n => n.attrs['data-key'] === 'added'));
  added.onclick(); // the last one cannot go
  assert.deepEqual(st.off, ['removed']);
  assert.ok(drawn().length > 0);
  removed.onclick();
  assert.deepEqual(st.off, []);
  assert.ok(drawn().some(n => n.attrs['data-key'] === 'removed'));
  assert.equal(changes.length, 3);

  // switching view repaints in place and keeps a series choice
  removed.onclick();
  k('local|chart|size|scatter').onclick();
  assert.equal(st.view, 'scatter');
  assert.equal(k('local|chart|size|scatter').attrs['aria-pressed'], 'true');
  assert.equal(marks(sec).length, 3);
  assert.ok(k('local|chart|size|legend|high'), 'scatter legend lists risk');
  assert.equal(k('local|chart|size|legend|added'), undefined);
  k('local|chart|size|group').onclick();
  assert.equal(k('local|chart|size|legend|removed').attrs['aria-pressed'], 'false'); // same series, same state

  // table
  const det = sec.all().find(n => n.tag === 'details');
  assert.equal(det.dataset.key, 'chart|size');
  det.open = true; det.ontoggle();
  assert.equal(st.open, true);
  const trs = sec.all().filter(n => n.tag === 'tr');
  assert.equal(trs.length, size.table.rows.length + 1);
  assert.equal(trs[1].kids[0].textContent, 'test/c.test.js');
  assert.ok(trs[1].kids[1].className.includes('num'));
});

test('a panel with one view has no switcher; one series has no legend; a redraw reuses state', () => {
  const o = host(), st = { view: 'nope' };
  const kind = panel(chartPanels({ total: 1, overview: { functionsModified: { count: 2 }, conditions: { count: 1 } } }), 'kind');
  const sec = page.renderChartPanel(o.h, kind, st, () => {});
  assert.equal(st.view, 'rank');
  assert.equal(sec.all().filter(n => n.dataset.key && n.dataset.key.startsWith('local|chart|kind')).length, 0);
  assert.equal(sec.all().some(n => n.tag === 'button'), false);
  assert.ok(hasClass(byClass(sec, 'ch-body')[0], 'ch-new'));
  const again = page.renderChartPanel(o.h, kind, st, () => {});
  assert.ok(!hasClass(byClass(again, 'ch-body')[0], 'ch-new'), 'the entry animation plays once');
  assert.equal(again.all().find(n => n.tag === 'details').open, false);
});

test('spark is 64x16 with an aria-label', () => {
  const o = host(), s = page.spark(o.h, [1, 3, 2, 5], 'Decisions per day, rising');
  assert.equal(s.attrs.width, '64');
  assert.equal(s.attrs.height, '16');
  assert.equal(s.attrs.role, 'img');
  assert.equal(s.attrs['aria-label'], 'Decisions per day, rising');
  assert.equal(s.all().filter(n => n.tag === 'polyline').length, 1);
});

test('pace reads the history Review.state() sends: undoStack batches only, so undone decisions are never in it', () => {
  // buildHistory() merges tracker.undoStack batches as { id, action, time, label, count }; undo moves a batch to redoStack,
  // so there is no "undone" flag to check. Two decisions at two moments are enough for the panel.
  const two = [{ id: 'b', action: 'reject', time: 1700000060000, label: 'Rejected x.js', count: 1 }, { id: 'a', action: 'accept', time: 1700000000000, label: 'Accepted y.js', count: 3 }];
  const p = panel(chartPanels({ decided: 4, total: 6, history: two }), 'pace');
  assert.equal(p.summary, '4 changes decided over 60 seconds, earlier reviews included: 3 accepted, 1 rejected.');
  assert.equal(panel(chartPanels({ decided: 3, total: 6, history: two.slice(1) }), 'pace'), undefined); // one decision: nothing to plot yet
  assert.equal(panel(chartPanels({ decided: 4, total: 6, history: [{ id: 'l', action: 'unknown', time: 0, label: '2 files', count: 2 }, ...two.slice(1)] }), 'pace'), undefined);
});

test('chartsCSS uses tokens only and honours reduced motion and forced colours', () => {
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(chartsCSS), 'no hex colours');
  assert.ok(!/\b(?:rgba?|hsla?)\(/.test(chartsCSS));
  assert.match(chartsCSS, /prefers-reduced-motion:reduce/);
  assert.match(chartsCSS, /forced-colors:active/);
  assert.match(chartsCSS, /CanvasText/);
  assert.match(chartsCSS, /\.ch-sum\{[^}]*var\(--prose\)/);
  assert.match(chartsCSS, /white-space:nowrap/);
  assert.match(chartsCSS, /outline:2px solid var\(--focus\)/);
  assert.match(chartsCSS, /animation:ch-in var\(--dur\) var\(--ease\)/);
  assert.ok(!/animation:[^;}]*(width|height|top|left)/.test(chartsCSS));
});

test('a finished review still shows how it was decided', () => {
  const p = chartPanels({ total: 0, decided: 0, stats: { accepted: 12, rejected: 3 }, groups: [], history: [] }).find(x => x.key === 'progress');
  assert.match(p.summary, /All 15 changes decided: 12 accepted, 3 rejected/);
});
