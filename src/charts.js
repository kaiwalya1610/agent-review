'use strict';
// Small SVG charts for the sidebar, drawn from review data. No dependencies, no innerHTML: text goes in with textContent.
// chartShared is the list sidebar.js stringifies into the page (like SHARED/pageScript). Every function in it uses only
// its arguments, browser globals and the other functions in that list: no module-level constants.
//
// h = { el(tag, cls, text), svg(tag, attrs), tip: { show(target, lines), hide() }, pick(id)?, width? }
// Colour is a verdict: ok = accepted, no = high risk / rejected, warn = medium risk, ink = added, ink3 = removed / pending / low.
// A series is { key, name, tone, pat }. pat (0, 1, 2) is its second channel: solid, hatched 45deg, hatched 135deg, and a
// circle / square / triangle where a mark is a dot. A series keeps its pat when others are hidden.

// ---------- data: state -> panels ----------

function chPlural(n, w) { return `${n} ${w}${n === 1 ? '' : 's'}`; }
function chSpan(ms) {
  if (ms < 90000) return chPlural(Math.round(ms / 1000), 'second');
  if (ms < 5400000) return chPlural(Math.round(ms / 60000), 'minute');
  if (ms < 172800000) return chPlural(Math.round(ms / 3600000), 'hour');
  return chPlural(Math.round(ms / 86400000), 'day');
}
function chStamp(t) { return new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }
function chTime(t, span) {
  const d = new Date(t);
  return span < 172800000 ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(span < 300000 && { second: '2-digit' }) }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
// Rows are sorted already; the tail folds into one "N more" row that cannot be picked.
function chTop(rows, n, noun, keys) {
  if (rows.length <= n + 1) return rows;
  const rest = rows.slice(n), name = `${rest.length} more ${noun}`, more = { name, full: name, vals: {} };
  for (const k of keys) more.vals[k] = rest.reduce((a, r) => a + (r.vals[k] || 0), 0);
  return [...rows.slice(0, n), more];
}

function chProgress(st) {
  // Once the last change is decided the panel's own totals go back to zero; the finished review is in stats.
  const s = st.stats || {}, done = (s.accepted || 0) + (s.rejected || 0), total = st.total || done, decided = st.total ? st.decided || 0 : done;
  if (!total) return null;
  const files = (st.groups || []).flatMap(g => g.files), pend = total - decided;
  const acc = Math.min(s.accepted || 0, decided), rej = Math.min(s.rejected || 0, decided - acc);
  const seen = files.reduce((n, f) => n + (f.hunks || []).filter(x => x.state && x.state.seen).length, 0);
  const looked = decided + Math.min(seen, pend), pct = Math.floor(decided / total * 100);
  const views = [{ key: 'gauge', label: 'Gauge', spec: { type: 'gauge', label: 'decided', value: decided, max: total } }];
  if (total >= 2) {
    views.push({ key: 'donut', label: 'Split', spec: { type: 'donut', label: 'Accepted, rejected and pending changes', unit: 'changes', slices: [
      { key: 'accepted', name: 'Accepted', tone: 'ok', pat: 0, value: acc },
      { key: 'rejected', name: 'Rejected', tone: 'no', pat: 1, value: rej },
      { key: 'pending', name: 'Pending', tone: 'ink3', pat: 2, value: pend }] } });
    views.push({ key: 'funnel', label: 'Funnel', spec: { type: 'funnel', label: 'From found to accepted', steps: [
      { name: 'Found', value: total, tone: 'ink3' }, { name: 'Opened or decided', value: looked, tone: 'ink3' },
      { name: 'Decided', value: decided, tone: 'ink3' }, { name: 'Accepted', value: acc, tone: 'ok' }] } });
  }
  return {
    key: 'progress', title: 'How far along is the review?',
    summary: decided >= total
      ? `All ${chPlural(total, 'change')} decided: ${acc} accepted, ${rej} rejected.`
      : `${decided} of ${chPlural(total, 'change')} decided (${pct}%): ${acc} accepted, ${rej} rejected, ${pend} still to review.`,
    views,
    table: { head: ['Stage', 'Changes'], rows: [['Found', total], ['Opened or decided', looked], ['Decided', decided], ['Accepted', acc], ['Rejected', rej], ['Still to review', pend]] },
  };
}

function chRisk(files) {
  const by = new Map();
  for (const f of files) {
    const dir = f.dir || '(root)';
    if (!by.has(dir)) by.set(dir, { name: dir, full: dir, vals: { high: 0, medium: 0, low: 0 } });
    const v = by.get(dir).vals;
    const levels = f.hunks && f.hunks.length ? f.hunks.map(x => x.level ? [x.level] : (x.risks || []).map(r => r.level)) : Array.from({ length: f.changes || 0 }, () => [f.riskLevel]);
    for (const l of levels) v[l.includes('critical') ? 'high' : l.includes('caution') ? 'medium' : 'low']++;
  }
  const all = [...by.values()].sort((a, b) => b.vals.high - a.vals.high || b.vals.medium - a.vals.medium || (b.vals.high + b.vals.medium + b.vals.low) - (a.vals.high + a.vals.medium + a.vals.low) || a.name.localeCompare(b.name));
  const sum = k => all.reduce((n, r) => n + r.vals[k], 0), high = sum('high'), medium = sum('medium'), total = high + medium + sum('low');
  if (!total) return null;
  const keys = ['high', 'medium', 'low'], rows = chTop(all, 8, 'folders', keys);
  const series = [{ key: 'high', name: 'High risk', tone: 'no', pat: 0 }, { key: 'medium', name: 'Medium risk', tone: 'warn', pat: 1 }, { key: 'low', name: 'Low or none', tone: 'ink3', pat: 2 }];
  const cols = [{ key: 'high', name: 'High risk', short: 'High', tone: 'no' }, { key: 'medium', name: 'Medium risk', short: 'Medium', tone: 'warn' }, { key: 'low', name: 'Low or none', short: 'Low/none', tone: 'ink3' }];
  const views = [];
  if (all.length >= 2) views.push({ key: 'heat', label: 'Heatmap', spec: { type: 'heat', label: 'Pending changes by folder and risk', rows, cols } });
  views.push({ key: 'stack', label: 'Stacked', spec: { type: 'stack', label: 'Pending changes per folder, split by risk', rows, series } });
  const top = all[0];
  return {
    key: 'risk', title: 'Where is the risk?',
    summary: high + medium === 0
      ? `No risky changes flagged among ${chPlural(total, 'pending change')}.`
      : `${chPlural(high, 'change')} high risk and ${medium} medium risk among ${total} pending; the most is in ${top.name}.`,
    views,
    table: { head: ['Folder', 'High risk', 'Medium risk', 'Low or none'], rows: chTop(all, 20, 'folders', keys).map(r => [r.name, r.vals.high, r.vals.medium, r.vals.low]) },
  };
}

function chSize(files) {
  const list = files.map(f => ({ f, lines: (f.added || 0) + (f.removed || 0) })).filter(x => x.lines > 0).sort((a, b) => b.lines - a.lines || a.f.path.localeCompare(b.f.path));
  if (list.length < 2) return null;
  const keys = ['added', 'removed'], series = [{ key: 'added', name: 'Added', tone: 'ink', pat: 0 }, { key: 'removed', name: 'Removed', tone: 'ink3', pat: 1 }];
  const rows = list.map(x => ({ name: x.f.path, full: x.f.path, id: x.f.id, vals: { added: x.f.added || 0, removed: x.f.removed || 0 } }));
  const totalLines = list.reduce((n, x) => n + x.lines, 0), first = list[0];
  const views = [{ key: 'stack', label: 'Files', spec: { type: 'stack', label: 'Lines added and removed per file', rows: chTop(rows, 8, 'files', keys), series } }];
  if (list.length >= 3) {
    const once = list.every(x => (x.f.edits || 1) === 1), tone = x => x.f.riskLevel === 'critical' ? 'high' : x.f.riskLevel === 'caution' ? 'medium' : 'low';
    const all = [{ key: 'high', name: 'High risk', tone: 'no', pat: 0 }, { key: 'medium', name: 'Medium risk', tone: 'warn', pat: 1 }, { key: 'low', name: 'Low or none', tone: 'ink3', pat: 2 }];
    const points = list.map(x => ({ id: x.f.id, name: x.f.name, full: x.f.path, x: x.lines, y: once ? x.f.changes || 1 : x.f.edits || 1, s: tone(x) }));
    views.push({ key: 'scatter', label: 'Scatter', spec: { type: 'scatter', label: 'Files by lines changed and activity', xLabel: 'lines changed', yLabel: once ? 'changes' : 'times edited', points, series: all.filter(s => points.some(p => p.s === s.key)) } });
  }
  const dirs = new Map();
  for (const x of list) {
    const d = x.f.dir || '(root)';
    if (!dirs.has(d)) dirs.set(d, { name: d, full: d, vals: { added: 0, removed: 0 } });
    dirs.get(d).vals.added += x.f.added || 0; dirs.get(d).vals.removed += x.f.removed || 0;
  }
  if (dirs.size >= 2) {
    const sorted = [...dirs.values()].sort((a, b) => (b.vals.added + b.vals.removed) - (a.vals.added + a.vals.removed) || a.name.localeCompare(b.name));
    views.push({ key: 'group', label: 'Folders', spec: { type: 'group', label: 'Lines added next to lines removed per folder', rows: chTop(sorted, 8, 'folders', keys), series } });
  }
  const tail = list.length > 21 ? list.slice(20).reduce((a, x) => [a[0] + (x.f.added || 0), a[1] + (x.f.removed || 0), a[2] + (x.f.changes || 0), a[3] + (x.f.edits || 1)], [0, 0, 0, 0]) : null;
  const tableRows = list.slice(0, tail ? 20 : 21).map(x => [x.f.path, x.f.added || 0, x.f.removed || 0, x.f.changes || 0, x.f.edits || 1]);
  if (tail) tableRows.push([`${list.length - 20} more files`, ...tail]);
  return {
    key: 'size', title: 'Which files changed most?',
    summary: `${first.f.path} changed most: ${first.f.added || 0} lines added, ${first.f.removed || 0} removed (${Math.round(first.lines / totalLines * 100)}% of ${totalLines} changed lines in ${chPlural(list.length, 'file')}).`,
    views,
    table: { head: ['File', 'Added', 'Removed', 'Changes', 'Edits'], rows: tableRows },
  };
}

function chKind(ov) {
  if (!ov) return null;
  const kinds = [['functionsModified', 'Fns edited', 'Functions edited'], ['functionsAdded', 'Fns added', 'Functions added'], ['functionsRemoved', 'Fns removed', 'Functions removed'],
    ['conditions', 'Conditions', 'Conditions changed'], ['configChanges', 'Config', 'Config changes'], ['dependencyChanges', 'Deps', 'Dependency changes'],
    ['testFiles', 'Tests', 'Test files touched'], ['deletedCode', 'Deletions', 'Deleted code']];
  const list = kinds.map(([k, short, full]) => ({ short, full, n: (ov[k] && ov[k].count) || 0 }));
  const live = list.filter(x => x.n > 0).sort((a, b) => b.n - a.n);
  if (live.length < 2) return null;
  const views = [{ key: 'rank', label: 'Ranked', spec: { type: 'rank', label: 'Kinds of change, most common first', unit: 'found', series: [{ key: 'v', name: 'Count', tone: 'ink', pat: 0 }], rows: live.map(x => ({ name: x.full, full: x.full, vals: { v: x.n } })) } }];
  if (live.length >= 3) views.push({ key: 'radar', label: 'Radar', spec: { type: 'radar', label: 'Kinds of change', axes: list.map(x => ({ name: x.short, full: x.full, value: x.n })) } });
  return {
    key: 'kind', title: 'What kind of change is this?',
    summary: `Most common: ${live.filter(x => x.n === live[0].n).map(x => x.full.toLowerCase()).join(', ')} (${live[0].n}${live[1].n === live[0].n ? ' each' : ''}); ${live.length} of ${list.length} kinds of change are present.`,
    views,
    table: { head: ['Kind', 'Count'], rows: list.map(x => [x.full, x.n]) },
  };
}

function chPace(history) {
  const evs = (history || []).filter(e => e.time > 0 && (e.action === 'accept' || e.action === 'reject')).map(e => ({ t: e.time, a: e.action, n: e.count || 1 })).sort((a, b) => a.t - b.t);
  const xs = [...new Set(evs.map(e => e.t))];
  if (xs.length < 2) return null;
  let acc = 0, rej = 0;
  const ca = [], cr = [], per = [];
  for (const t of xs) {
    let n = 0;
    for (const e of evs) if (e.t === t) { n += e.n; if (e.a === 'accept') acc += e.n; else rej += e.n; }
    per.push(n); ca.push(acc); cr.push(rej);
  }
  const span = xs[xs.length - 1] - xs[0], nb = Math.min(12, xs.length), bin = new Array(nb).fill(0);
  xs.forEach((t, i) => { bin[Math.min(nb - 1, Math.floor((t - xs[0]) / span * nb))] += per[i]; });
  const series = [];
  if (acc) series.push({ key: 'accepted', name: 'Accepted', tone: 'ok', pat: 0, values: ca });
  if (rej) series.push({ key: 'rejected', name: 'Rejected', tone: 'no', pat: 1, values: cr });
  const rows = evs.slice().reverse().slice(0, 20).map(e => [chStamp(e.t), e.a === 'accept' ? 'Accepted' : 'Rejected', e.n, ca[xs.indexOf(e.t)] + cr[xs.indexOf(e.t)]]);
  return {
    key: 'pace', title: 'How fast are decisions landing?',
    summary: `${chPlural(acc + rej, 'change')} decided over ${chSpan(span)}, earlier reviews included: ${acc} accepted, ${rej} rejected.`,
    views: [
      { key: 'line', label: 'Running total', spec: { type: 'line', label: 'Changes decided so far over time', suffix: ' so far', xs, series } },
      { key: 'area', label: 'Per period', spec: { type: 'area', label: 'Changes decided per period', suffix: '', xs: bin.map((_, i) => xs[0] + (i + 0.5) * span / nb), series: [{ key: 'decisions', name: 'Decisions', tone: 'ink', pat: 0, values: bin }] } },
    ],
    table: { head: ['Time', 'Decision', 'Changes', 'Total so far'], rows },
  };
}

function chartPanels(st) {
  const files = (st.groups || []).flatMap(g => g.files);
  return [chProgress(st), chRisk(files), chSize(files), chKind(st.overview), chPace(st.history)].filter(Boolean);
}

// ---------- drawing helpers ----------

function chN(v) { return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0; }
function chTone(t) { return `var(--${t === 'ink3' ? 'ink-3' : t})`; }
function chFmt(v) {
  const a = Math.abs(v);
  if (a < 10000) return String(Math.round(v * 10) / 10);
  return a < 1e6 ? `${Math.round(v / 100) / 10}K` : `${Math.round(v / 1e5) / 10}M`;
}
// Fira Code is monospace, so a character count is an exact width. Long names lose their middle.
function chTrunc(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  if (n < 2) return n < 1 ? '' : '…';
  const tail = Math.floor((n - 1) / 2);
  return s.slice(0, n - 1 - tail) + '…' + s.slice(s.length - tail);
}
// Tick values 0..top in whole steps, three or four of them; top is the first tick at or above max.
function chTicks(max) {
  const m = Math.max(1, max), raw = m / 3, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  const step = Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p), out = [];
  for (let v = 0; v < m + step; v += step) out.push(v);
  return out;
}
function chLab(rows, w) {
  const labW = Math.min(Math.round(w * 0.46), Math.max(48, Math.round(6.6 * Math.max(0, ...rows.map(r => r.name.length)) + 8)));
  return { labW, chars: Math.floor((labW - 8) / 6.6) };
}
function chText(cx, parent, s, x, y, anchor, cls) {
  const t = cx.h.svg('text', { x: chN(x), y: chN(y), 'text-anchor': anchor || 'start', class: cls || 'ch-t' });
  t.textContent = s;
  parent.append(t);
  return t;
}
function chLine(cx, parent, x1, y1, x2, y2, cls) {
  const l = cx.h.svg('line', { x1: chN(x1), y1: chN(y1), x2: chN(x2), y2: chN(y2), class: cls });
  parent.append(l);
  return l;
}
function chRoot(cx, w, hgt, label) {
  const s = cx.h.svg('svg', { viewBox: `0 0 ${chN(w)} ${chN(hgt)}`, width: chN(w), height: chN(hgt), class: 'ch-svg', role: 'group', 'aria-label': label });
  cx.defs = cx.h.svg('defs', {});
  s.append(cx.defs);
  cx.root = s;
  return s;
}
// Solid for pat 0, otherwise a tone-on-paper hatch, so identity never rests on colour alone.
function chFill(cx, s) {
  if (!s.pat) return `fill:${chTone(s.tone)}`;
  const id = `chp-${cx.uid}-${s.tone}-${s.pat}`;
  if (!cx.pats[id]) {
    cx.pats[id] = 1;
    const p = cx.h.svg('pattern', { id, width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: `rotate(${s.pat === 1 ? 45 : 135})` });
    p.append(cx.h.svg('rect', { width: 6, height: 6, class: 'ch-pb', style: `fill:${chTone(s.tone)}` }), cx.h.svg('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'ch-pl' }));
    cx.defs.append(p);
  }
  return `fill:url(#${id})`;
}
// A dot-like mark whose shape is the series' second channel: circle, square, triangle.
function chDot(h, pat, x, y, r, style, cls) {
  const a = { class: cls, style };
  if (pat === 1) return h.svg('rect', { ...a, x: chN(x - r), y: chN(y - r), width: chN(2 * r), height: chN(2 * r), rx: 1 });
  if (pat === 2) return h.svg('polygon', { ...a, points: `${chN(x)},${chN(y - r - 1)} ${chN(x + r + 1)},${chN(y + r)} ${chN(x - r - 1)},${chN(y + r)}` });
  return h.svg('circle', { ...a, cx: chN(x), cy: chN(y), r: chN(r) });
}
// Clockwise from twelve o'clock.
function chSector(x, y, r0, r1, a0, a1) {
  const P = (a, r) => `${chN(x + r * Math.sin(a))},${chN(y - r * Math.cos(a))}`, big = a1 - a0 > Math.PI ? 1 : 0;
  return `M${P(a0, r1)}A${chN(r1)},${chN(r1)} 0 ${big} 1 ${P(a1, r1)}L${P(a1, r0)}A${chN(r0)},${chN(r0)} 0 ${big} 0 ${P(a0, r0)}Z`;
}
// A bar segment, its right end rounded when r > 0 (the data end; the baseline end stays square).
function chSeg(cx, s, x, y, w, hgt, r, v) {
  const a = { class: s.pat ? 'ch-v ch-vp' : 'ch-v', style: chFill(cx, s), 'data-key': s.key, 'data-v': v, 'data-w': chN(w) };
  if (!r || w < 1) return cx.h.svg('rect', { ...a, x: chN(x), y: chN(y), width: chN(w), height: chN(hgt) });
  const q = Math.min(r, w, hgt / 2), e = x + w, b = y + hgt;
  return cx.h.svg('path', { ...a, d: `M${chN(x)},${chN(y)}H${chN(e - q)}A${chN(q)},${chN(q)} 0 0 1 ${chN(e)},${chN(y + q)}V${chN(b - q)}A${chN(q)},${chN(q)} 0 0 1 ${chN(e - q)},${chN(b)}H${chN(x)}Z` });
}

// One focusable mark: a group with a role, a name, a tooltip on hover and focus, and a hit area of at least 24px.
// m = { label, lines, id?, hit: [x, y, w, h] | hitNode }. Marks with an id are buttons: click, Enter and Space call h.pick(id).
// Beyond 12 marks only one is in the tab order and the arrow keys move between them.
function chMark(cx, parent, m) {
  const h = cx.h, button = !!(m.id && h.pick);
  const g = h.svg('g', { class: 'ch-m', tabindex: 0, role: button ? 'button' : 'img', 'aria-label': m.label });
  if (m.hit) {
    const w = Math.max(24, m.hit[2]), hh = Math.max(24, m.hit[3]);
    g.append(h.svg('rect', { x: chN(m.hit[0] - (w - m.hit[2]) / 2), y: chN(m.hit[1] - (hh - m.hit[3]) / 2), width: chN(w), height: chN(hh), class: 'ch-hit' }));
  } else g.append(m.hitNode);
  const go = () => { if (button) h.pick(m.id); };
  g.onpointerenter = g.onfocus = () => h.tip.show(g, m.lines);
  g.onpointerleave = g.onblur = () => h.tip.hide();
  g.onclick = go;
  g.onkeydown = e => {
    if (e.key === 'Escape') return h.tip.hide();
    if (e.key === 'Tab') return;
    e.stopPropagation(); // the page's own shortcuts must not fire while a chart has focus
    if (e.key === 'Enter' || e.key === ' ') { if (button) { e.preventDefault(); go(); } return; }
    const all = cx.marks, i = all.indexOf(g), k = e.key;
    if (all.length <= 12) return;
    const to = k === 'ArrowRight' || k === 'ArrowDown' ? i + 1 : k === 'ArrowLeft' || k === 'ArrowUp' ? i - 1 : k === 'Home' ? 0 : k === 'End' ? all.length - 1 : -1;
    if (to < 0 || to >= all.length) return;
    e.preventDefault();
    g.setAttribute('tabindex', -1);
    all[to].setAttribute('tabindex', 0);
    all[to].focus();
  };
  cx.marks.push(g);
  parent.append(g);
  return g;
}
function chFinish(cx) {
  if (cx.marks.length > 12) cx.marks.forEach((g, i) => g.setAttribute('tabindex', i ? -1 : 0));
}
function chTitleLabel(lines) { return `${lines[0]}: ${lines.slice(1).join(', ')}`; }

// ---------- charts ----------

function chGauge(cx, spec, w) {
  const h = cx.h, R = Math.min(96, Math.floor(w / 2) - 16), t = 14, mx = w / 2, my = R + 6, H = my + 36;
  const p = Math.max(0, Math.min(1, spec.value / Math.max(1, spec.max))), pct = Math.floor(p * 100);
  const svg = chRoot(cx, w, H, spec.label);
  const lines = [`${spec.value} of ${spec.max} ${spec.label}`, `${pct}%`];
  const g = chMark(cx, svg, { label: `${lines[0]} (${pct}%)`, lines, hit: [mx - R, my - R, 2 * R, R + 10] });
  g.append(h.svg('path', { d: chSector(mx, my, R - t, R, -Math.PI / 2, Math.PI / 2), class: 'ch-track' }));
  if (p > 0) g.append(h.svg('path', { d: chSector(mx, my, R - t, R, -Math.PI / 2, -Math.PI / 2 + p * Math.PI), class: 'ch-v', style: 'fill:var(--ink)', 'data-v': spec.value, 'data-max': spec.max }));
  chText(cx, g, `${pct}%`, mx, my - 8, 'middle', 'ch-t ch-big');
  chText(cx, g, `${spec.value} of ${spec.max} ${spec.label}`, mx, my + 12, 'middle', 'ch-t');
  chText(cx, g, '0', mx - R + t / 2, my + 28, 'middle', 'ch-t ch-dim');
  chText(cx, g, chFmt(spec.max), mx + R - t / 2, my + 28, 'middle', 'ch-t ch-dim');
}

function chDonut(cx, spec, w) {
  const h = cx.h, R = 62, t = 16, mid = R + 8, H = 2 * mid;
  const svg = chRoot(cx, w, H, spec.label);
  const vis = spec.slices.filter(s => s.value > 0), sum = vis.reduce((n, s) => n + s.value, 0), max = Math.max(1, sum);
  const gap = vis.length > 1 ? 2 / (R - t / 2) : 0;
  let a = 0;
  for (const s of vis) {
    const sweep = s.value / max * 2 * Math.PI, a0 = a + gap / 2, a1 = Math.min(Math.max(a0 + 0.002, a + sweep - gap / 2), a0 + 2 * Math.PI - 0.002);
    const d = chSector(mid, mid, R - t, R, a0, a1), pct = Math.round(s.value / max * 100);
    const lines = [s.name, `${s.value} ${spec.unit} (${pct}%)`];
    const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, hitNode: h.svg('path', { d, class: 'ch-hit', style: 'fill:transparent;stroke:transparent;stroke-width:8px' }) });
    g.append(h.svg('path', { d, class: s.pat ? 'ch-v ch-vp' : 'ch-v', style: chFill(cx, s), 'data-key': s.key, 'data-v': s.value, 'data-deg': chN(s.value / max * 360) }));
    a += sweep;
  }
  if (!vis.length) svg.append(h.svg('path', { d: chSector(mid, mid, R - t, R, 0, 2 * Math.PI - 0.002), class: 'ch-track' }));
  chText(cx, svg, chFmt(sum), mid, mid + 4, 'middle', 'ch-t ch-big');
  chText(cx, svg, spec.unit, mid, mid + 20, 'middle', 'ch-t ch-dim');
  // The numbers sit next to the ring, so nothing needs a hover to be read.
  const x0 = 2 * mid + 16, y0 = mid - (spec.slices.length * 20) / 2 + 14;
  spec.slices.forEach((s, i) => {
    const v = chFmt(s.value);
    chText(cx, svg, v, x0, y0 + i * 20, 'start', 'ch-t ch-tv');
    chText(cx, svg, s.name.toLowerCase(), x0 + 6.6 * v.length + 8, y0 + i * 20, 'start', 'ch-t');
  });
}

function chFunnel(cx, spec, w) {
  const h = cx.h, steps = spec.steps, max = Math.max(1, steps[0].value), rowH = 40, pad = 4, bw = w - 2 * pad, H = steps.length * rowH + 4;
  const svg = chRoot(cx, w, H, spec.label);
  steps.forEach((s, i) => {
    const y = 2 + i * rowH, pct = Math.round(s.value / max * 100), lines = [s.name, chPlural(s.value, 'change'), `${pct}% of found`];
    const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, hit: [0, y, w, rowH] });
    chText(cx, g, s.name, pad, y + 14, 'start', 'ch-t');
    chText(cx, g, `${chFmt(s.value)} · ${pct}%`, w - pad, y + 14, 'end', 'ch-t ch-tv');
    const sw = s.value > 0 ? Math.max(2, bw * s.value / max) : 0;
    if (sw) g.append(h.svg('rect', { x: chN((w - sw) / 2), y: chN(y + 20), width: chN(sw), height: 14, rx: 4, class: 'ch-v', style: `fill:${chTone(s.tone)}`, 'data-v': s.value, 'data-w': chN(sw) }));
  });
}

// Horizontal bars: stack (segments in one bar), group (a bar per series) and rank (one series).
function chBars(cx, spec, w) {
  const h = cx.h, rows = spec.rows, ser = spec.series, type = spec.type, per = type === 'group' ? ser.length : 1;
  const bar = type === 'group' ? 8 : type === 'rank' ? 12 : 14, gap = 2, pitch = type === 'group' ? Math.max(24, per * (bar + 3) + 8) : 24;
  const val = (r, s) => r.vals[s.key] || 0;
  const tot = r => type === 'stack' ? ser.reduce((n, s) => n + val(r, s), 0) : Math.max(0, ...ser.map(s => val(r, s)));
  const ticks = chTicks(Math.max(0, ...rows.map(tot))), top = ticks[ticks.length - 1];
  const { labW, chars } = chLab(rows, w), px = labW, pw = Math.max(40, w - labW - 40), sc = pw / top, H = 4 + rows.length * pitch + 22;
  const svg = chRoot(cx, w, H, spec.label);
  for (const t of ticks) {
    chLine(cx, svg, px + t * sc, 2, px + t * sc, H - 18, t ? 'ch-g' : 'ch-ax');
    chText(cx, svg, chFmt(t), px + t * sc, H - 4, 'middle', 'ch-t ch-dim');
  }
  rows.forEach((r, i) => {
    const y0 = 4 + i * pitch, cy = y0 + pitch / 2;
    const lines = [r.full || r.name, ...ser.map(s => `${val(r, s)} ${(type === 'rank' ? spec.unit : s.name).toLowerCase()}`)];
    const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, id: r.id, hit: [0, y0, w, pitch] });
    chText(cx, g, chTrunc(r.name, chars), 0, cy + 4, 'start', 'ch-t ch-tv');
    if (type === 'stack') {
      const vis = ser.filter(s => val(r, s) > 0);
      let x = px;
      vis.forEach((s, k) => {
        const full = val(r, s) * sc, last = k === vis.length - 1;
        g.append(chSeg(cx, s, x, cy - bar / 2, last ? full : Math.max(1, full - gap), bar, last ? 4 : 0, val(r, s)));
        x += full;
      });
      chText(cx, g, chFmt(tot(r)), x + 5, cy + 4, 'start', 'ch-t ch-tv');
    } else {
      const y1 = cy - (per * (bar + 3) - 3) / 2;
      ser.forEach((s, k) => {
        const v = val(r, s), y = y1 + k * (bar + 3), wv = v * sc;
        if (v > 0) g.append(chSeg(cx, s, px, y, wv, bar, 4, v));
        chText(cx, g, chFmt(v), px + wv + 5, y + bar - 0.5, 'start', 'ch-t');
      });
    }
  });
}

function chHeat(cx, spec, w) {
  const h = cx.h, rows = spec.rows, cols = spec.cols, { labW, chars } = chLab(rows, w), cw = (w - labW - 4) / cols.length, ch = 24, y1 = 22, H = y1 + rows.length * ch + 4;
  const max = Math.max(1, ...rows.flatMap(r => cols.map(c => r.vals[c.key] || 0)));
  const svg = chRoot(cx, w, H, spec.label);
  cols.forEach((c, j) => chText(cx, svg, c.short || c.name, labW + j * cw + cw / 2, 12, 'middle', 'ch-t ch-dim'));
  rows.forEach((r, i) => {
    const y = y1 + i * ch;
    chText(cx, svg, chTrunc(r.name, chars), 0, y + 16, 'start', 'ch-t ch-tv');
    cols.forEach((c, j) => {
      const v = r.vals[c.key] || 0, x = labW + j * cw, lines = [r.full || r.name, `${v} ${c.name.toLowerCase()}`];
      const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, hit: [x, y, cw, ch] });
      g.append(h.svg('rect', { x: chN(x + 1), y: chN(y + 1), width: chN(cw - 2), height: ch - 2, rx: 4, class: 'ch-v', style: v ? `fill:${chTone(c.tone)};fill-opacity:${chN(0.2 + 0.7 * v / max)}` : 'fill:var(--rule);fill-opacity:0.35', 'data-key': c.key, 'data-v': v }));
      chText(cx, g, chFmt(v), x + cw / 2, y + 16, 'middle', v ? 'ch-t ch-tv ch-halo' : 'ch-t ch-dim');
    });
  });
}

function chScatter(cx, spec, w) {
  const h = cx.h, L = 32, R = 14, T = 24, B = 36, ph = 150, H = T + ph + B, pw = w - L - R, pts = spec.points;
  const xt = chTicks(Math.max(1, ...pts.map(p => p.x))), yt = chTicks(Math.max(1, ...pts.map(p => p.y))), xm = xt[xt.length - 1], ym = yt[yt.length - 1];
  const svg = chRoot(cx, w, H, spec.label), X = v => L + v / xm * pw, Y = v => T + ph - v / ym * ph;
  for (const t of yt) {
    chLine(cx, svg, L, Y(t), L + pw, Y(t), t ? 'ch-g' : 'ch-ax');
    chText(cx, svg, chFmt(t), L - 6, Y(t) + 4, 'end', 'ch-t ch-dim');
  }
  for (const t of xt) chText(cx, svg, chFmt(t), X(t), T + ph + 16, t ? 'middle' : 'start', 'ch-t ch-dim');
  chText(cx, svg, spec.yLabel, 0, 10, 'start', 'ch-t ch-dim');
  chText(cx, svg, spec.xLabel, w - R, H - 4, 'end', 'ch-t ch-dim');
  const ser = k => (spec.series.find(s => s.key === k) || { tone: 'ink3', pat: 0 });
  let far = null;
  for (const p of pts) {
    const s = ser(p.s), x = X(p.x), y = Y(p.y), lines = [p.full, `${p.x} ${spec.xLabel}`, `${p.y} ${spec.yLabel}`];
    const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, id: p.id, hit: [x - 12, y - 12, 24, 24] });
    g.append(chDot(h, s.pat, x, y, 4, `fill:${chTone(s.tone)}`, 'ch-v ch-ring'));
    g.setAttribute('data-x', p.x); g.setAttribute('data-y', p.y);
    if (!far || p.x > far.p.x) far = { p, x, y };
  }
  if (far && pts.length > 1) {
    const left = far.x > L + pw * 0.55;
    chText(cx, svg, chTrunc(far.p.name, 16), far.x + (left ? -8 : 8), Math.max(T + 8, far.y - 8), left ? 'end' : 'start', 'ch-t ch-tv ch-halo');
  }
}

// Line and area share axes and one inspector: a crosshair that snaps to the nearest x, driven by pointer or arrow keys.
function chTrend(cx, spec, w) {
  const h = cx.h, area = spec.type === 'area', L = 32, R = 14, T = 10, B = 26, ph = 140, H = T + ph + B, pw = w - L - R;
  const xs = spec.xs, x0 = xs[0], span = Math.max(1, xs[xs.length - 1] - x0), n = xs.length;
  const yt = chTicks(Math.max(1, ...spec.series.flatMap(s => s.values))), ym = yt[yt.length - 1];
  const X = t => L + (t - x0) / span * pw, Y = v => T + ph - v / ym * ph;
  const svg = chRoot(cx, w, H, spec.label);
  for (const t of yt) {
    chLine(cx, svg, L, Y(t), L + pw, Y(t), t ? 'ch-g' : 'ch-ax');
    chText(cx, svg, chFmt(t), L - 6, Y(t) + 4, 'end', 'ch-t ch-dim');
  }
  [0, 0.5, 1].forEach(f => chText(cx, svg, chTime(x0 + f * span, span), L + f * pw, T + ph + 18, f === 0 ? 'start' : f === 1 ? 'end' : 'middle', 'ch-t ch-dim'));
  for (const s of spec.series) {
    const pts = xs.map((t, i) => `${chN(X(t))},${chN(Y(s.values[i]))}`);
    if (area) svg.append(h.svg('path', { d: `M${chN(X(xs[0]))},${chN(Y(0))}L${pts.join('L')}L${chN(X(xs[n - 1]))},${chN(Y(0))}Z`, class: 'ch-v', style: `fill:${chTone(s.tone)};fill-opacity:0.12` }));
    svg.append(h.svg('path', { d: `M${pts.join('L')}`, class: 'ch-ln', style: `stroke:${chTone(s.tone)}`, 'data-pat': s.pat, 'data-key': s.key }));
    svg.append(chDot(h, s.pat, X(xs[n - 1]), Y(s.values[n - 1]), 4, `fill:${chTone(s.tone)}`, 'ch-ring'));
  }
  const cross = chLine(cx, svg, L, T, L, T + ph, 'ch-x'), dots = spec.series.map(s => chDot(h, s.pat, L, T, 4, `fill:${chTone(s.tone)}`, 'ch-ring'));
  cross.setAttribute('visibility', 'hidden');
  dots.forEach(d => { d.setAttribute('visibility', 'hidden'); svg.append(d); });
  const g = chMark(cx, svg, { label: `${spec.label}. Use the left and right arrow keys to read each point.`, lines: [], hit: [L, T, pw, ph] });
  let cur = n - 1;
  const at = i => {
    cur = Math.max(0, Math.min(n - 1, i));
    const x = X(xs[cur]), lines = [chStamp(xs[cur]), ...spec.series.map(s => `${s.values[cur]} ${s.name.toLowerCase()}${spec.suffix || ''}`)];
    cross.setAttribute('x1', chN(x)); cross.setAttribute('x2', chN(x)); cross.setAttribute('visibility', 'visible');
    dots.forEach((d, k) => {
      const y = Y(spec.series[k].values[cur]), pat = spec.series[k].pat;
      d.setAttribute('visibility', 'visible');
      if (pat === 1) { d.setAttribute('x', chN(x - 4)); d.setAttribute('y', chN(y - 4)); }
      else if (pat === 2) d.setAttribute('points', `${chN(x)},${chN(y - 5)} ${chN(x + 5)},${chN(y + 4)} ${chN(x - 5)},${chN(y + 4)}`);
      else { d.setAttribute('cx', chN(x)); d.setAttribute('cy', chN(y)); }
    });
    g.setAttribute('aria-label', lines.join(', '));
    h.tip.show(cross, lines);
  };
  const off = () => { cross.setAttribute('visibility', 'hidden'); dots.forEach(d => d.setAttribute('visibility', 'hidden')); h.tip.hide(); };
  const keys = g.onkeydown;
  g.onpointerenter = null;
  g.onpointermove = e => {
    const r = g.getBoundingClientRect(), px = r.width ? (e.clientX - r.left) * (pw / r.width) : 0, t = x0 + px / pw * span;
    let best = 0;
    xs.forEach((v, i) => { if (Math.abs(v - t) < Math.abs(xs[best] - t)) best = i; });
    at(best);
  };
  g.onfocus = () => at(cur);
  g.onpointerleave = g.onblur = off;
  g.onkeydown = e => {
    const to = e.key === 'ArrowRight' ? cur + 1 : e.key === 'ArrowLeft' ? cur - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
    if (to === null) return keys(e);
    e.stopPropagation(); e.preventDefault();
    at(to);
  };
}

function chRadar(cx, spec, w) {
  const h = cx.h, ax = spec.axes, n = ax.length, R = Math.min(60, (w - 176) / 2), mx = w / 2, my = R + 36, H = 2 * R + 72;
  const max = Math.max(1, ...ax.map(a => a.value)), svg = chRoot(cx, w, H, spec.label);
  const ang = i => -Math.PI / 2 + i * 2 * Math.PI / n, pt = (i, r) => [mx + r * Math.cos(ang(i)), my + r * Math.sin(ang(i))];
  for (const f of [1 / 3, 2 / 3, 1]) svg.append(h.svg('polygon', { points: ax.map((_, i) => pt(i, R * f).map(chN).join(',')).join(' '), class: 'ch-ring-g' }));
  ax.forEach((_, i) => chLine(cx, svg, mx, my, pt(i, R)[0], pt(i, R)[1], 'ch-g'));
  svg.append(h.svg('polygon', { points: ax.map((a, i) => pt(i, R * a.value / max).map(chN).join(',')).join(' '), class: 'ch-ln', style: 'stroke:var(--ink);fill:var(--ink);fill-opacity:0.12' }));
  ax.forEach((a, i) => {
    const [x, y] = pt(i, R * a.value / max), c = Math.cos(ang(i)), s = Math.sin(ang(i)), lines = [a.full, `${a.value} found`];
    const g = chMark(cx, svg, { label: chTitleLabel(lines), lines, hit: [x - 12, y - 12, 24, 24] });
    g.append(h.svg('circle', { cx: chN(x), cy: chN(y), r: 4, class: 'ch-v ch-ring', style: 'fill:var(--ink)', 'data-v': a.value }));
    const [lx, ly] = pt(i, R + 10), anchor = c > 0.3 ? 'start' : c < -0.3 ? 'end' : 'middle';
    const dy = s < -0.3 ? [-15, -3] : s > 0.3 ? [11, 23] : [-1, 11];
    chText(cx, svg, a.name, lx, ly + dy[0], anchor, 'ch-t');
    chText(cx, svg, String(a.value), lx, ly + dy[1], anchor, 'ch-t ch-tv');
  });
}

function renderChart(h, spec, width) {
  const cx = { h, marks: [], pats: {}, uid: Math.random().toString(36).slice(2, 8) }, w = Math.round(width || 320);
  switch (spec.type) {
    case 'gauge': chGauge(cx, spec, w); break;
    case 'donut': chDonut(cx, spec, w); break;
    case 'funnel': chFunnel(cx, spec, w); break;
    case 'stack': case 'group': case 'rank': chBars(cx, spec, w); break;
    case 'heat': chHeat(cx, spec, w); break;
    case 'scatter': chScatter(cx, spec, w); break;
    case 'radar': chRadar(cx, spec, w); break;
    case 'line': case 'area': chTrend(cx, spec, w); break;
  }
  chFinish(cx);
  return { top: cx.root };
}

function spark(h, values, label) {
  const w = 64, hg = 16, n = values.length, lo = Math.min(...values), hi = Math.max(...values);
  const svg = h.svg('svg', { viewBox: `0 0 ${w} ${hg}`, width: w, height: hg, class: 'ch-svg ch-spark', role: 'img', 'aria-label': label });
  const pts = values.map((v, i) => [2 + i * (w - 4) / Math.max(1, n - 1), hi === lo ? hg / 2 : hg - 2 - (v - lo) / (hi - lo) * (hg - 4)].map(chN));
  if (n > 1) svg.append(h.svg('polyline', { points: pts.map(p => p.join(',')).join(' '), class: 'ch-ln ch-sp' }));
  if (n) svg.append(h.svg('circle', { cx: pts[n - 1][0], cy: pts[n - 1][1], r: 2, class: 'ch-dot' }));
  return svg;
}

// ---------- panel ----------

function chSeries(spec) {
  if (spec.type === 'donut') return spec.slices;
  return spec.type === 'rank' || !spec.series ? [] : spec.series;
}
function chHide(spec, off) {
  if (!off.length) return spec;
  const keep = s => !off.includes(s.key), o = { ...spec };
  if (spec.series) o.series = spec.series.filter(keep);
  if (spec.slices) o.slices = spec.slices.filter(keep);
  if (spec.points) o.points = spec.points.filter(p => !off.includes(p.s));
  return o;
}
function chSwatch(h, s, type) {
  const cx = { h, pats: {}, uid: Math.random().toString(36).slice(2, 8) }, svg = h.svg('svg', { width: 16, height: 12, viewBox: '0 0 16 12', class: 'ch-sw', 'aria-hidden': 'true' });
  cx.defs = h.svg('defs', {});
  svg.append(cx.defs);
  if (type === 'line' || type === 'area') svg.append(h.svg('line', { x1: 0, y1: 6, x2: 16, y2: 6, class: 'ch-ln', style: `stroke:${chTone(s.tone)}`, 'data-pat': s.pat }), chDot(h, s.pat, 8, 6, 3.5, `fill:${chTone(s.tone)}`, 'ch-ring'));
  else if (type === 'scatter') svg.append(chDot(h, s.pat, 8, 6, 4, `fill:${chTone(s.tone)}`, 'ch-ring'));
  else svg.append(h.svg('rect', { x: 1, y: 1, width: 14, height: 10, rx: 2, class: s.pat ? 'ch-v ch-vp' : 'ch-v', style: chFill(cx, s) }));
  return svg;
}

// st = { view, off: [], open }, kept by the page between redraws. Switching view and toggling a series repaint in place
// (focus stays on the button); onChange tells the page the state moved.
function renderChartPanel(h, panel, st, onChange) {
  const el = h.el, key = panel.key, views = panel.views, on = k => !(st.off || []).includes(k);
  st.off = st.off || [];
  if (!views.some(v => v.key === st.view)) st.view = views[0].key;
  const sec = el('section', 'ch'), body = el('div', 'ch-body'), leg = el('div', 'ch-leg');
  sec.dataset.panel = key;
  leg.setAttribute('role', 'group'); leg.setAttribute('aria-label', 'Series shown');
  const cur = () => views.find(v => v.key === st.view);
  const paint = () => {
    const v = cur(), fresh = st.drawn !== `${key}|${v.key}`;
    st.drawn = `${key}|${v.key}`;
    body.className = fresh ? 'ch-body ch-new' : 'ch-body';
    body.replaceChildren(renderChart(h, chHide(v.spec, st.off), h.width || 320).top);
  };
  const legend = () => {
    const v = cur(), list = chSeries(v.spec);
    leg.replaceChildren();
    if (list.length < 2) return;
    for (const s of list) {
      const b = el('button', 'ch-lg');
      b.type = 'button';
      b.dataset.key = `local|chart|${key}|legend|${s.key}`;
      b.setAttribute('aria-pressed', String(on(s.key)));
      b.append(chSwatch(h, s, v.spec.type), el('span', '', s.name));
      b.onclick = () => {
        const i = st.off.indexOf(s.key);
        if (i >= 0) st.off.splice(i, 1);
        else if (list.length - st.off.filter(k => list.some(x => x.key === k)).length > 1) st.off.push(s.key); // one series always stays
        b.setAttribute('aria-pressed', String(on(s.key)));
        paint();
        onChange();
      };
      leg.append(b);
    }
  };
  sec.append(el('h3', 'ch-h', panel.title), el('p', 'ch-sum', panel.summary));
  if (views.length > 1) {
    const seg = el('div', 'ch-seg'), btns = [];
    seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Chart type');
    for (const v of views) {
      const b = el('button', 'ch-sg', v.label);
      b.type = 'button';
      b.dataset.key = `local|chart|${key}|${v.key}`;
      b.setAttribute('aria-pressed', String(v.key === st.view));
      b.onclick = () => {
        st.view = v.key;
        btns.forEach((x, i) => x.setAttribute('aria-pressed', String(views[i].key === v.key)));
        paint(); legend();
        onChange();
      };
      btns.push(b);
      seg.append(b);
    }
    sec.append(seg);
  }
  paint(); legend();
  sec.append(body, leg);
  const det = el('details', 'ch-tb'), table = el('table', 'ch-tab'), head = el('tr'), wrap = el('div', 'ch-tw');
  det.dataset.key = `chart|${key}`;
  det.open = !!st.open;
  det.ontoggle = () => { st.open = det.open; };
  panel.table.head.forEach((t, i) => head.append(el('th', i ? 'num' : '', t)));
  table.append(head);
  for (const r of panel.table.rows) {
    const tr = el('tr');
    r.forEach((c, i) => tr.append(el('td', i ? 'num' : '', String(c))));
    table.append(tr);
  }
  wrap.setAttribute('tabindex', '0'); wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', `${panel.title} as a table`);
  wrap.append(table);
  det.append(el('summary', '', 'As a table'), wrap);
  sec.append(det);
  return sec;
}

const chartsCSS = `
.ch{margin:var(--s5) 0 0;color:var(--ink);font-family:var(--code)}
.ch-h{margin:0 0 var(--s1);font:600 var(--t3)/1.3 var(--code);color:var(--ink)}
.ch-sum{margin:0 0 var(--s3);font:var(--t2)/1.5 var(--prose);color:var(--ink-2)}
.ch-seg{display:inline-flex;margin:0 0 var(--s3);border:1px solid var(--rule);border-radius:var(--r2);overflow:hidden}
.ch-sg,.ch-lg{white-space:nowrap;font:var(--t1)/1 var(--code);color:var(--ink-2);background:none;border:0;cursor:pointer;transition:background var(--dur) var(--ease),color var(--dur) var(--ease)}
.ch-sg{min-height:28px;padding:var(--s1) var(--s2)}
.ch-sg+.ch-sg{border-left:1px solid var(--rule)}
.ch-sg:hover,.ch-lg:hover{color:var(--ink)}
.ch-sg[aria-pressed=true]{background:var(--raise);color:var(--ink);font-weight:600}
.ch-lg{display:inline-flex;align-items:center;gap:var(--s1);min-height:24px;padding:0 var(--s2) 0 0;border-radius:var(--r1)}
.ch-lg[aria-pressed=false]{opacity:.5}
.ch-lg[aria-pressed=false] span{text-decoration:line-through}
.ch-sg:focus-visible,.ch-lg:focus-visible,.ch-m:focus-visible,.ch-tb summary:focus-visible,.ch-tw:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.ch-body{overflow:hidden}
.ch-svg{display:block;max-width:100%;height:auto;overflow:visible;color:var(--ink)}
.ch-spark{display:inline-block;vertical-align:middle}
.ch-leg{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s3);margin:var(--s2) 0 0}
.ch-sw{flex:none}
.ch-t{fill:var(--ink-2);font:var(--t1) var(--code)}
.ch-tv{fill:var(--ink)}
.ch-dim{fill:var(--ink-2)}
.ch-big{font-size:calc(var(--t4) * 1.5);font-weight:600;fill:var(--ink)}
.ch-halo{paint-order:stroke;stroke:var(--paper);stroke-width:3px;stroke-linejoin:round}
.ch-g{stroke:var(--rule);stroke-width:1}
.ch-ax{stroke:var(--ink-3);stroke-width:1}
.ch-x{stroke:var(--ink-3);stroke-width:1}
.ch-ring-g{fill:none;stroke:var(--rule);stroke-width:1}
.ch-track{fill:var(--rule)}
.ch-ln{fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.ch-sp{stroke:var(--ink-3);stroke-width:1.5}
.ch-dot{fill:var(--ink)}
.ch-ring{stroke:var(--paper);stroke-width:2}
.ch-pl{stroke:var(--paper);stroke-width:2;stroke-opacity:.4}
.ch-m{outline:none;cursor:default}
.ch-m[role=button]{cursor:pointer}
.ch-hit{fill:transparent}
.ch-m:hover .ch-hit,.ch-m:focus .ch-hit{fill:var(--rule);fill-opacity:.4}
.ch-m:hover .ch-v,.ch-m:focus .ch-v{stroke:var(--ink);stroke-width:1.5}
.ch-m:hover .ch-ring,.ch-m:focus .ch-ring{stroke:var(--ink)}
.ch-tb{margin:var(--s3) 0 0}
.ch-tb summary{cursor:pointer;font:var(--t1) var(--code);color:var(--ink-2);padding:var(--s1) 0;border-radius:var(--r1)}
.ch-tw{overflow-x:auto;margin:var(--s1) 0 0}
.ch-tab{width:100%;border-collapse:collapse;font:var(--t1) var(--code);font-variant-numeric:tabular-nums}
.ch-tab th{text-align:left;font-weight:600;color:var(--ink-2);padding:var(--s1) var(--s2) var(--s1) 0;border-bottom:1px solid var(--rule)}
.ch-tab td{padding:var(--s1) var(--s2) var(--s1) 0;border-bottom:1px solid var(--rule);color:var(--ink);overflow-wrap:anywhere}
.ch-tab .num{text-align:right;padding-right:0;padding-left:var(--s2);white-space:nowrap}
.ch-new .ch-v,.ch-new .ch-ln{animation:ch-in var(--dur) var(--ease) both}
@keyframes ch-in{from{opacity:0;transform:translateY(2px)}}
@media (prefers-reduced-motion:reduce){.ch-new .ch-v,.ch-new .ch-ln,.ch-sg,.ch-lg{animation:none;transition:none}}
@media (forced-colors:active){
  .ch-svg{forced-color-adjust:none;color:CanvasText}
  .ch-v:not(.ch-vp),.ch-pb,.ch-dot,.ch-ring,.ch-tv,.ch-big,.ch-t{fill:CanvasText!important}
  .ch-ln{stroke:CanvasText!important}
  .ch-g,.ch-ax,.ch-x,.ch-ring-g{stroke:GrayText!important}
  .ch-track{fill:GrayText!important}
  .ch-ring,.ch-halo,.ch-pl{stroke:Canvas!important;stroke-opacity:1}
  .ch-ln[data-pat="1"]{stroke-dasharray:6 3}
  .ch-ln[data-pat="2"]{stroke-dasharray:2 3}
  .ch-m:hover .ch-v,.ch-m:focus .ch-v{stroke:Highlight!important}
}`;

const chartShared = [chartPanels, chProgress, chRisk, chSize, chKind, chPace, chPlural, chSpan, chStamp, chTime, chTop,
  chN, chTone, chFmt, chTrunc, chTicks, chLab, chText, chLine, chRoot, chFill, chDot, chSector, chSeg, chMark, chFinish, chTitleLabel,
  chGauge, chDonut, chFunnel, chBars, chHeat, chScatter, chTrend, chRadar, renderChart, spark, chSeries, chHide, chSwatch, renderChartPanel];

module.exports = { chartPanels, renderChart, renderChartPanel, spark, chartsCSS, chartShared };
