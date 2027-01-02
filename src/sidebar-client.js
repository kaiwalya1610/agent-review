'use strict';
// The browser half of the sidebar. It runs as serialized text: every helper it does not define is a page global listed in SHARED (sidebar.js).

function client() {
  const api = acquireVsCodeApi(), root = document.getElementById('root');
  const kept = (api.getState && api.getState()) || {};
  const ui = { query: '', filter: 'all', view: kept.view || 'timeline', expanded: new Set(), collapsedSecs: new Set(), showKeys: false, kbdIndex: -1, resume: 0, last: null, overviewOpen: kept.overviewOpen === true, showAll: kept.showAll === true, dry: null, rematch: null, idFilter: null, showCard: false, announced: '', step: '', acted: '', holdUntil: 0, exp: new Map(), reveal: false, redrawing: false, amount: null, revealNode: null, open: new Set(), pane: 'inbox', mounted: false, wt: null, wtSessionId: '', wtRevision: -1, viewInstanceId: null, draftSeq: 0, askDraft: '', numDraft: '', askHint: '', sending: null, wtRows: [], scope: kept.scope === 'project' ? 'project' : 'files', format: kept.format === 'tour' ? 'tour' : 'story', research: kept.research === true, aiAsked: false, lastSel: null, scrollByPane: { inbox: 0, explore: 0, insights: 0, ai: 0 },
    sort: kept.sort || { key: 'risk', dir: -1 }, cols: new Set(kept.cols || ['lines', 'risk']), colsPinned: new Set(), narrowTable: false, picked: new Set(), page: 0, charts: {}, map: null, entered: '', unfolded: new Set(), briefPlay: null, ai: null, aiDrafts: {}, fontSize: 14 };
  const applyFontSize = value => {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    const px = Math.min(20, Math.max(11, Math.round(num)));
    ui.fontSize = px;
    if (document.body?.style?.setProperty) document.body.style.setProperty('--fs', `${px}px`);
  };
  // The page is thrown away whenever the sidebar is hidden; how the reader likes the list is not.
  const keep = () => { if (api.setState) api.setState({ view: ui.view, overviewOpen: ui.overviewOpen, showAll: ui.showAll, sort: ui.sort, cols: [...ui.cols], scope: ui.scope, format: ui.format, research: ui.research }); };
  let shellEl = null, inboxEl = null, exploreEl = null, insightsEl = null, aiEl = null, tabInbox = null, tabExplore = null, tabInsights = null, tabAi = null, tipEl = null;
  let askInput = null, numInput = null;
  const saveScroll = () => { if (typeof window.scrollY === 'number') ui.scrollByPane[ui.pane] = window.scrollY; };
  const postWt = (action, extra) => {
    if (action === 'cancel' || action === 'end' || (action === 'resumeReview' && extra?.end)) ui.sending = null;
    api.postMessage({ type: 'walkthrough', action, sessionId: ui.wtSessionId || undefined, revision: ui.wtRevision >= 0 ? ui.wtRevision : undefined, viewInstanceId: ui.viewInstanceId || undefined, ...(extra || {}) });
  };
  // A story may be researched first by a coding agent. Not when only other providers are switched on; with none on yet, one will be offered.
  const agentLabel = () => ui.ai?.providers?.find(p => p.kind === 'cli' && ui.ai.chain?.includes(p.id))?.label || '';
  const noAgent = () => !!ui.ai?.chain?.length && !agentLabel();
  const researching = () => ui.format === 'story' && ui.research && !noAgent();
  // Every question asked in the Ask pane names its scope and form; the page only ever sends the values the host accepts.
  const postAsk = extra => {
    const msg = { ...extra, ...(ui.format === 'story' ? { format: 'story' } : {}), ...(researching() ? { research: true } : {}), ...(ui.scope === 'project' ? { scope: 'project' } : {}) };
    const key = JSON.stringify([String(msg.question || '').trim(), msg.format || '', msg.research || '', msg.scope || '', msg.mode || '', msg.cid || '']);
    if (ui.sending === key) return;
    ui.sending = key;
    ui.askHint = '';
    postWt('explore', msg);
  };
  const postAi = (action, extra) => api.postMessage({ type: 'ai', action, ...(extra || {}) });
  const sendPresentation = (extra) => {
    const scrollAnchor = typeof window.scrollY === 'number' ? window.scrollY : 0;
    ui.draftSeq += 1;
    postWt('savePresentation', { draftSeq: ui.draftSeq, questionDraft: ui.askDraft, numericDraft: ui.numDraft, stopId: ui.wt && ui.wt.view && ui.wt.view.currentStopId || undefined, scrollAnchor, ...(extra || {}) });
  };
  const inboxCount = s => {
    if (!s) return 0;
    if (s.totals && typeof s.totals.changes === 'number') return s.totals.changes;
    let n = 0;
    for (const g of s.groups || []) for (const f of g.files || []) n += f.changes || (f.hunks ? f.hunks.length : 1);
    return n;
  };
  const syncTabs = () => {
    if (!shellEl) return;
    const cnt = inboxCount(ui.last);
    tabInbox.textContent = cnt ? `Inbox ${cnt}` : 'Inbox';
    for (const [name, tab, pane] of [['inbox', tabInbox, inboxEl], ['explore', tabExplore, exploreEl], ['insights', tabInsights, insightsEl], ['ai', tabAi, aiEl]]) {
      const on = ui.pane === name;
      tab.className = on ? 'on' : '';
      tab.setAttribute('aria-selected', String(on));
      tab.setAttribute('tabindex', on ? '0' : '-1');
      pane.hidden = !on;
      pane.style.display = on ? '' : 'none';
    }
  };
  const switchPane = next => {
    if (ui.pane === next) return;
    saveScroll();
    const was = ui.pane;
    ui.pane = next;
    ensureMount();
    syncTabs();
    if (next === 'explore') {
      renderExplore(ui.wt);
      if (askInput) askInput.focus({ preventScroll: true });
      postWt('setMode', { mode: 'explore' });
    } else if (next === 'ai') {
      if (was === 'explore') postWt('setMode', { mode: 'inbox' });
      renderAi();
      postAi('refresh');
    } else {
      if (was === 'explore') postWt('setMode', { mode: 'inbox' });
      if (next === 'insights') { api.postMessage({ type: 'map' }); renderInsights(); } else requestExplanation();
    }
    if (typeof window.scrollTo === 'function') window.scrollTo(0, ui.scrollByPane[next] || 0);
  };
  function ensureMount() {
    if (ui.mounted) return;
    ui.mounted = true;
    shellEl = el('div', 'shell');
    shellEl.id = 'ar-shell';
    const hd = el('div', 'row'), brand = el('span', 'brand grow', 'VETTED');
    brand.append(mark('pre'));
    hd.append(
      brand,
      iconBtn('store', 'icon', 'manageStorage', '', 'Manage review storage'),
      iconBtn('dots', 'icon', 'moreActions', '', 'More actions'),
    );
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Vetted');
    const tab = (text, key, label, name) => {
      const t = localBtn(text, '', key, label, () => switchPane(name));
      t.setAttribute('role', 'tab');
      t.setAttribute('aria-controls', `ar-${name}`);
      t.onkeydown = e => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault(); e.stopPropagation();
        const all = ['inbox', 'explore', 'insights', 'ai'], to = all[(all.indexOf(name) + (e.key === 'ArrowRight' ? 1 : 3)) % 4];
        switchPane(to);
        ({ inbox: tabInbox, explore: tabExplore, insights: tabInsights, ai: tabAi })[to].focus({ preventScroll: true });
      };
      return t;
    };
    tabInbox = tab('Inbox', 'local|tabInbox', 'Review inbox (1)', 'inbox');
    tabExplore = tab('Ask', 'local|tabExplore', 'Ask about the code (2)', 'explore');
    tabExplore.append(el('span', 'wide', ' walkthrough'));
    tabInsights = tab('Insights', 'local|tabInsights', 'Charts of this review (3)', 'insights');
    tabAi = tab('AI', 'local|tabAi', 'AI providers and fallback (4)', 'ai');
    tabs.append(tabInbox, tabExplore, tabInsights, tabAi);
    shellEl.append(hd, tabs);
    const pane = name => {
      const p = el('div', 'pane');
      p.id = `ar-${name}`;
      p.setAttribute('role', 'tabpanel');
      return p;
    };
    inboxEl = pane('inbox'); exploreEl = pane('explore'); insightsEl = pane('insights'); aiEl = pane('ai');
    root.append(shellEl, inboxEl, exploreEl, insightsEl, aiEl);
    syncTabs();
  }
  const ex = () => inboxEl || root;
  // A double click or double press on one card must not also decide the next one, which nobody has read yet.
  const post = msg => {
    if (/^change(Accept|Reject|Note|Defer)$/.test(msg.type)) {
      if (Date.now() < ui.holdUntil) return;
      ui.acted = `${msg.cid}|${msg.at}`;
    }
    api.postMessage(msg);
  };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const msgBtn = (text, cls, key, label, msg) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.dataset.key = key;
    if (label) { b.title = label; b.setAttribute('aria-label', label); }
    b.onclick = () => post(msg);
    return b;
  };
  const btn = (text, cls, type, id, label, extra) => msgBtn(text, cls, `${type}|${id || ''}`, label, { type, id, ...(extra || {}) });
  const cbtn = (text, cls, type, cid, label, extra) => msgBtn(text, cls, `${type}|${cid}`, label, { type, cid, ...(extra || {}) });
  const localBtn = (text, cls, key, label, fn, pressed) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.dataset.key = key;
    if (label) { b.title = label; b.setAttribute('aria-label', label); }
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(!!pressed));
    b.onclick = fn;
    return b;
  };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const svg = (tag, attrs) => {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  };
  const ICON = {
    check: 'M3 8.5l3.2 3.2L13 4.8', x: 'M4 4l8 8M12 4l-8 8', turn: 'M6 3.5L10.5 8 6 12.5', next: 'M3 8h10M9 4l4 4-4 4', back: 'M13 8H3M7 4L3 8l4 4',
    note: 'M2.5 3h11v7.5H8L5 13.5v-3H2.5z', later: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11zM8 5v3.2l2.2 1.3', mute: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM3 13.2L13 2.8',
    find: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.4 10.4l3.1 3.1', undo: 'M5.5 3L2.5 6l3 3M2.5 6H10a3.5 3.5 0 0 1 0 7H6', redo: 'M10.5 3l3 3-3 3M13.5 6H6a3.5 3.5 0 0 0 0 7h4',
    timeline: 'M4 3v10M4 4.5h9M4 8h6M4 11.5h8', tree: 'M2 4.2h4l1.4 1.6H14v7H2z', table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M6.5 6.5v6', play: 'M5 3.5l7 4.5-7 4.5z',
    ask: 'M3 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM13 6a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM4.5 11.5H9a2.3 2.3 0 0 0 0-4.6H7a2.2 2.2 0 0 1 0-4.4h4.5',
    store: 'M3 4.2C3 3 5.2 2.2 8 2.2s5 .8 5 2-2.2 2-5 2-5-.8-5-2zM3 4.2v7.6c0 1.2 2.2 2 5 2s5-.8 5-2V4.2M3 8c0 1.2 2.2 2 5 2s5-.8 5-2', dots: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  };
  const icon = (name, cls) => {
    const s = svg('svg', { class: `i ${cls || ''}`, viewBox: '0 0 16 16', 'aria-hidden': 'true' });
    s.append(svg('path', name === 'dots' ? { d: ICON.dots, 'stroke-width': 2 } : { d: ICON[name] }));
    return s;
  };
  const lead = (b, name) => { b.append(icon(name, 'pre')); return b; }; // icon before the words
  const trail = (b, name) => { b.append(icon(name)); return b; };
  // The product's own mark: three lines of a diff and the tick that settles them.
  const mark = cls => {
    const s = svg('svg', { class: cls || '', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    s.append(svg('path', { class: 'l', d: 'M3 6h11M3 11h6M3 16h3' }), svg('path', { class: 't', d: 'M8.5 15.5l4.2 4.3L21 8.5' }));
    return s;
  };
  const iconBtn = (name, cls, type, id, label, extra) => { const b = btn('', cls, type, id, label, extra); b.append(icon(name)); return b; };
  // `code` in a sentence becomes code; everything stays text.
  const rich = (tag, cls, text) => {
    const e = el(tag, cls);
    String(text).split('`').forEach((part, i, all) => { if (part) e.append(i % 2 && i < all.length - 1 ? el('code', '', part) : part); });
    return e;
  };
  // One tooltip for the strip and the charts. Native titles stay on buttons, which already say what they do.
  const tip = {
    show(target, lines) {
      if (!tipEl) { tipEl = el('div', 'tip'); tipEl.setAttribute('aria-hidden', 'true'); root.append(tipEl); }
      tipEl.replaceChildren(...lines.map((t, i) => el(i ? 'div' : 'b', '', t)));
      tipEl.hidden = false;
      const r = target.getBoundingClientRect(), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
      tipEl.style.left = `${Math.max(12, Math.min(window.innerWidth - w - 12, r.left + r.width / 2 - w / 2))}px`;
      tipEl.style.top = `${r.top > h + 12 ? r.top - h - 6 : r.bottom + 6}px`;
    },
    hide() { if (tipEl) tipEl.hidden = true; },
  };
  window.addEventListener('scroll', tip.hide);
  const tableAvailW = () => (inboxEl && inboxEl.clientWidth ? inboxEl.clientWidth + 16 : 0) || (typeof window.innerWidth === 'number' ? window.innerWidth : 0);
  window.addEventListener('resize', () => {
    clearTimeout(ui.sizing);
    ui.sizing = setTimeout(() => {
      if (ui.pane === 'insights') renderInsights();
      else if (ui.pane === 'inbox' && ui.view === 'table' && ui.last) {
        const w = tableAvailW();
        if ((w > 0 && w < 340) !== ui.narrowTable) draw(ui.last);
      }
    }, 120);
  });


  const LEVEL = { critical: 'HIGH', caution: 'MED', hygiene: 'LOW' };
  const OVERVIEW = [
    ['functionsModified', 'function modified', 'functions modified'],
    ['functionsAdded', 'new function', 'new functions'],
    ['functionsRemoved', 'removed function', 'removed functions'],
    ['conditions', 'condition changed', 'conditions changed'],
    ['configChanges', 'configuration change', 'configuration changes'],
    ['dependencyChanges', 'dependency change', 'dependency changes'],
    ['testFiles', 'related test file', 'related test files'],
    ['deletedCode', 'deleted code block', 'deleted code blocks'],
  ];
  const RISK_ROWS = [['high', 'critical', 'High'], ['medium', 'caution', 'Medium'], ['low', 'hygiene', 'Low']];

  const fmtTime = ts => {
    if (!ts) return 'Earlier';
    const d = new Date(ts), now = Date.now(), diff = Math.max(0, now - ts);
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    const today = new Date().toDateString();
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === today ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
  };

  const makeMeter = (added, removed) => {
    const total = added + removed;
    const m = el('span', 'meter');
    m.setAttribute('aria-hidden', 'true');
    if (!total) return m;
    const slots = 5;
    const filled = Math.min(slots, Math.max(1, Math.round(Math.log2(total + 1))));
    const aSlots = Math.round((added / total) * filled);
    const dSlots = filled - aSlots;
    for (let i = 0; i < slots; i++) {
      m.append(el('i', i < aSlots ? 'a' : i < aSlots + dSlots ? 'd' : ''));
    }
    return m;
  };

  const shownCard = s => (s.card && ((s.guide && s.guide.active) || ui.showCard) ? s.card : null);

  const RANK = { critical: 3, caution: 2, hygiene: 1 };
  const RISK_WORD = { critical: 'High', caution: 'Medium', hygiene: 'Low' };
  const COLS = [['lines', 'Lines'], ['risk', 'Risk'], ['edits', 'Edits'], ['dir', 'Folder'], ['state', 'State']];
  const PAGE = 25;
  const unseenIn = f => !(f.hunks && f.hunks.length) || f.hunks.some(h => !h.state || !h.state.seen || h.state.updated);
  const stateOf = f => f.deferred ? 'Deferred' : unseenIn(f) ? 'New' : 'Seen';
  const cell = (f, key) => key === 'lines' ? (f.added || 0) + (f.removed || 0) : key === 'risk' ? RANK[f.riskLevel] || 0 : key === 'edits' ? f.edits || 1 : key === 'state' ? stateOf(f) : f[key] || '';

  // Every undecided change as one bar, in the order guided review takes them.
  function renderStrip(s, card) {
    const all = [];
    for (const g of s.groups || []) for (const f of g.files) {
      if (f.hunks && f.hunks.length) for (const h of f.hunks) all.push({ f, h, level: h.level || TOP_RISK.find(l => (h.risks || []).some(r => r.level === l)), later: f.deferred || (h.state && h.state.deferred), lines: h.added + h.removed });
      else all.push({ f, level: f.riskLevel, later: f.deferred, lines: (f.added || 0) + (f.removed || 0) });
    }
    all.sort((a, b) => !!a.later - !!b.later || (RANK[b.level] || 0) - (RANK[a.level] || 0));
    const strip = el('div', 'strip');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Changes waiting, riskiest first. Left and right arrows move between them.');
    const bars = all.slice(0, 80).map(({ f, h, level, later, lines }, i) => {
      const at = h && { index: h.index, cid: h.cid, at: h.at };
      const where = `${f.name}${h && h.symbol ? ` · ${h.symbol}` : ''}`, facts = [level ? `${RISK_WORD[level]} risk` : 'No risk found', plural(lines, 'line'), later ? 'deferred' : ''].filter(Boolean).join(', ');
      const b = msgBtn('', [level, h && h.state && h.state.seen ? 'seen' : '', card && h && card.cid === h.cid ? 'now' : ''].filter(Boolean).join(' '), `strip|${h ? h.cid : f.id}`, '', h ? { type: 'visualizeChange', id: f.id, ...at } : { type: 'open', id: f.id });
      b.setAttribute('aria-label', `${where}. ${facts}`);
      b.setAttribute('tabindex', i ? '-1' : '0');
      const bar = el('i');
      bar.style.height = `${Math.min(40, 8 + Math.round(Math.log2(lines + 1) * 5))}px`;
      b.append(bar);
      b.onmouseenter = b.onfocus = () => tip.show(b, [where, facts]);
      b.onmouseleave = b.onblur = tip.hide;
      b.onkeydown = e => {
        const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : -1;
        if (!/^Arrow(Left|Right)$/.test(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        if (bars[to]) bars[to].focus({ preventScroll: true });
      };
      return b;
    });
    strip.append(...bars);
    if (all.length > bars.length) strip.append(el('span', 'mono small dim', `+${all.length - bars.length}`));
    return strip;
  }

  const riskTag = (level, text) => el('span', `tag risk-${level}`, text);

  function renderTable(files, total) {
    const wrap = el('div'), max = Math.max(1, ...(ui.last.groups || []).flatMap(g => g.files).map(f => cell(f, 'lines')));
    const live = new Set();
    for (const g of ui.last.groups || []) for (const f of g.files) live.add(f.id);
    for (const id of ui.picked) if (!live.has(id)) ui.picked.delete(id);

    const availW = tableAvailW();
    const narrow = availW > 0 && availW < 340;
    ui.narrowTable = narrow;
    const autoHide = narrow ? new Set(['lines', 'risk'].filter(k => ui.cols.has(k) && !ui.colsPinned.has(k))) : new Set();

    const pick = el('details'); pick.dataset.key = 'cols'; pick.open = ui.open.has('cols');
    const opts = el('div', 'cols');
    const check = (key, label, on, fn) => {
      const c = el('input'); c.type = 'checkbox'; c.checked = on; c.dataset.key = key;
      if (label) c.setAttribute('aria-label', label);
      c.onchange = () => { fn(); draw(ui.last); };
      return c;
    };
    for (const [key, label] of COLS) {
      const l = el('label');
      l.append(check(`col|${key}`, '', ui.cols.has(key) && !autoHide.has(key), () => {
        if (autoHide.has(key)) { ui.colsPinned.add(key); ui.cols.add(key); }
        else if (!ui.cols.delete(key)) { ui.cols.add(key); ui.colsPinned.add(key); }
        else ui.colsPinned.delete(key);
        keep();
      }), label);
      opts.append(l);
    }
    pick.append(el('summary', '', autoHide.size ? `Columns (${autoHide.size} hidden)` : 'Columns'), opts);
    if (autoHide.size) pick.append(el('div', 'small dim', `${[...autoHide].map(k => COLS.find(([c]) => c === k)[1]).join(' and ')} hidden to fit this narrow panel. Check above to show and scroll sideways.`));

    const shown = COLS.filter(([k]) => ui.cols.has(k) && !autoHide.has(k)), table = el('table', 'grid');
    const width = { lines: 72, risk: 72, edits: 52, dir: 120, state: 72 };
    table.style.minWidth = `${32 + 104 + 60 + shown.reduce((n, [k]) => n + width[k], 0)}px`;
    const group = el('colgroup'), col = w => { const c = el('col'); if (w) c.style.width = `${w}px`; return c; };
    group.append(col(32), col(), ...shown.map(([k]) => col(width[k])), col(60));
    const hr = el('tr'), all = el('th'), picked = files.filter(f => ui.picked.has(f.id)).length;
    all.setAttribute('scope', 'col');
    const box = check('pickAll', 'Select every file on this page', picked > 0 && picked === files.length, () => { for (const f of files) if (picked === files.length) ui.picked.delete(f.id); else ui.picked.add(f.id); });
    box.indeterminate = picked > 0 && picked < files.length;
    all.append(box);
    hr.append(all);
    for (const [key, label] of [['name', 'File'], ...shown]) {
      const th = el('th', key === 'lines' || key === 'edits' ? 'num' : ''), on = ui.sort.key === key;
      th.setAttribute('scope', 'col');
      th.setAttribute('aria-sort', on ? (ui.sort.dir > 0 ? 'ascending' : 'descending') : 'none');
      th.append(trail(localBtn(label, '', `sort|${key}`, `Sort by ${label.toLowerCase()}`, () => {
        ui.sort = { key, dir: on ? -ui.sort.dir : key === 'name' || key === 'dir' || key === 'state' ? 1 : -1 };
        ui.page = 0; ui.kbdIndex = -1; keep(); draw(ui.last);
      }), 'turn'));
      hr.append(th);
    }
    const last = el('th'); last.append(el('span', 'sr-only', 'Decide')); hr.append(last);
    const head = el('thead'), body = el('tbody');
    head.append(hr);
    files.forEach((f, i) => {
      const tr = el('tr', [ui.picked.has(f.id) ? 'sel' : '', i === ui.kbdIndex ? 'kbd' : ''].filter(Boolean).join(' '));
      const td = (cls, ...kids) => { const d = el('td', cls); d.append(...kids); return d; };
      tr.append(td('', check(`pick|${f.id}`, `Select ${f.name}`, ui.picked.has(f.id), () => { if (!ui.picked.delete(f.id)) ui.picked.add(f.id); })));
      const b = btn('', 'name', 'open', f.id, `Review ${f.path || f.name}`);
      b.append(el('span', 'fname', f.name));
      tr.append(td('', b));
      for (const [key] of shown) {
        if (key === 'lines') {
          const track = el('span', 'track'), fill = el('i');
          fill.style.width = `${Math.max(4, cell(f, 'lines') / max * 100)}%`;
          track.append(fill);
          tr.append(td('num', el('span', 'add', `+${f.added || 0} `), el('span', 'del', `−${f.removed || 0}`), track));
        } else if (key === 'risk') tr.append(td('', f.riskLevel ? riskTag(f.riskLevel, RISK_WORD[f.riskLevel]) : el('span', 'dim', '–')));
        else tr.append(td(key === 'edits' ? 'num' : 'dim', String(cell(f, key) || '–')));
      }
      const acts = el('div', 'acts');
      acts.append(iconBtn('check', 'act yes', 'accept', f.id, `Accept ${f.name}`), iconBtn('x', 'act no', 'reject', f.id, `Reject ${f.name}`));
      tr.append(td('', acts));
      body.append(tr);
    });
    table.append(group, head, body);
    const scroll = el('div', 'tscroll');
    scroll.setAttribute('tabindex', '0'); scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Changed files');
    scroll.append(table);
    wrap.append(pick, scroll);

    if (total > PAGE) {
      const pager = el('div', 'row pager'), from = ui.page * PAGE;
      const go = (name, label, to, off) => { const b = localBtn('', 'icon', `page|${label}`, label, () => { ui.page = to; ui.kbdIndex = -1; draw(ui.last); }); b.append(icon(name)); b.disabled = off; return b; };
      const nav = el('div', 'row');
      nav.append(go('back', 'Previous page', ui.page - 1, !ui.page), go('next', 'Next page', ui.page + 1, from + PAGE >= total));
      pager.append(el('span', 'mono', `${from + 1}–${Math.min(total, from + PAGE)} of ${total}`), nav);
      wrap.append(pager);
    }
    // Picking files narrows what to read next. It never decides them together: every decision stays one the reader made.
    if (ui.picked.size) {
      const barEl = el('div', 'row selbar'), ids = [...ui.picked], send = type => () => { ui.picked.clear(); api.postMessage({ type, ids }); draw(ui.last); };
      barEl.append(
        el('span', 'grow', `${ids.length} selected`),
        localBtn('Review', '', 'local|reviewPicked', 'Start a guided review of the selected files', send('reviewSelected')),
        localBtn('Defer', '', 'local|deferPicked', 'Defer the selected files', send('deferSelected')),
        localBtn('Clear', '', 'local|clearPicked', 'Clear the selection', () => { ui.picked.clear(); draw(ui.last); }),
      );
      wrap.append(barEl);
    }
    return wrap;
  }

  // ---- The briefing: the whole batch as a flow drawn in pen ----
  const RING = 'M12 2.8C17.4 2.3 21.5 6.6 21.2 12.1 20.9 17.6 16.6 21.5 11.7 21.2 6.3 20.9 2.6 16.8 2.9 11.7 3.2 6.5 7.2 2.6 13.2 3.3';
  const SIGN = { new: 'M12 7.6v8.9M7.5 12.1l9-.2', changed: 'M7.2 13.4c1.5-3.4 3.2-3.4 4.8-1.4s3.2 2 4.8-1.4', gone: 'M8.6 8.4l6.9 7.1M15.6 8.5l-7.2 7', same: '', accepted: 'M7.4 12.4l3.2 3.3 6-7.2' };
  SIGN.rejected = SIGN.gone; SIGN['edited since'] = SIGN.changed;
  const STEP_MS = 420;
  const pen = (cls, box, ...ds) => {
    const s = svg('svg', { class: cls, viewBox: box, 'aria-hidden': 'true', ...(cls === 'bf-line' ? { preserveAspectRatio: 'none' } : {}) });
    s.append(...ds.filter(Boolean).map(d => svg('path', { d })));
    return s;
  };
  // The changes behind a step, a leftover or a peek: each opens in the editor.
  const placeRow = p => {
    const b = cbtn('', `bf-place${p.seen ? ' seen' : ''}`, 'openChange', p.cid, `Open ${p.where}`, { at: p.at });
    b.append(el('span', 'mono', p.where));
    if (p.symbol) b.append(el('span', 'dim', p.symbol));
    return b;
  };
  const unfold = (key, places, count) => {
    if (!ui.unfolded.has(key)) return null;
    const box = el('div', 'bf-places');
    box.append(...places.map(placeRow));
    if (count > places.length) box.append(el('span', 'small dim', `and ${count - places.length} more in the list below`));
    return box;
  };
  const unfolder = (cls, key) => {
    const b = localBtn('', cls, key, '', () => { if (!ui.unfolded.delete(key)) ui.unfolded.add(key); draw(ui.last); });
    b.setAttribute('aria-expanded', String(ui.unfolded.has(key)));
    return b;
  };

  function renderFlow(f, n, told, since) { // since: ms since it began to play
    const box = el('div', `bf-flow${told ? '' : ' parts'}`), head = el('div', 'row bf-name'), playing = since < (f.steps.length + 2) * STEP_MS;
    head.append(el('h4', 'grow', f.name), el('span', 'mono small dim', f.count ? plural(f.count, 'change') : 'nothing left'));
    if (told) {
      const again = localBtn('', 'icon', `local|briefPlay|${n}`, `Play ${f.name || 'this flow'} again`, () => { ui.briefPlay = { ...ui.briefPlay, flows: { ...ui.briefPlay.flows, [n]: Date.now() } }; draw(ui.last); });
      again.append(icon('play'));
      head.append(again);
    }
    const list = el('ol', playing ? 'playing' : '');
    f.steps.forEach((s, i) => {
      const li = el('li', `bf-step ${s.state}${s.done ? ` done ${s.done.split(' ')[0]}` : ''}`), rail = el('span', 'bf-rail'), key = `local|briefStep|${n}|${i}`;
      const after = e => { e.style.animationDelay = `${i * STEP_MS - since}ms`; return e; }; // a redraw halfway goes on from where it was
      rail.append(after(pen('bf-node', '0 0 24 24', RING, SIGN[s.done || s.state])));
      if (i < f.steps.length - 1) rail.append(pen('bf-line', '0 0 10 100', 'M5 0C2 22 8 44 5 66 3.8 78 5.6 90 5 100'), ...(told ? [pen('bf-tip', '0 0 12 8', 'M1.4 1.2L6 7 10.8 1')] : []));
      if (playing && told && i < f.steps.length - 1) rail.append(after(el('i', 'bf-ball')));
      const body = after(s.count ? unfolder('bf-body', key) : el('div', 'bf-body'));
      const words = el('span', 'bf-words');
      words.append(rich('span', 'bf-text grow', s.text));
      if (s.state !== 'same') {
        const n = plural(s.count, 'change'), state = s.done || s.state;
        if (s.done) words.append(el('span', 'bf-count', s.done));
        else if (s.count > 1) words.append(el('span', 'bf-count', String(s.count)));
        body.title = s.count ? `${state} · ${n}` : state;
        if (!s.done) words.append(el('span', 'sr-only', body.title)); // the sign in the margin says it to everyone else
      }
      body.append(words);
      if (s.now) {
        const pair = el('span', 'bf-swap'), to = el('span', 'bf-to');
        to.append(icon('next'), after(el('mark', '', s.now)));
        pair.append(el('del', '', s.was), to);
        body.append(pair);
      }
      const main = el('div', 'bf-main'), places = s.count && unfold(key, s.places, s.count);
      main.append(body);
      if (places) main.append(places);
      li.append(rail, main);
      list.append(li);
    });
    box.append(head, list);
    return box;
  }

  function renderTests(t) {
    const row = el('div', 'bf-tests'), line = el('div', 'row'), running = t.status === 'running';
    const words = { running: 'Tests are running', passed: 'Tests passed', failed: 'Tests failed', stopped: 'Tests did not finish' }[t.status];
    const run = lead(btn(running ? 'Running' : t.status ? 'Run again' : 'Run tests', 'line', 'runTests', '', `Run ${t.command} in a terminal`), 'play');
    run.disabled = running;
    if (words) {
      const said = el('span', `grow bf-said ${t.status}`, words + (t.old ? ', but the code changed since' : ''));
      said.setAttribute('role', 'status');
      line.append(said);
    }
    line.append(run);
    if (running || t.status === 'failed') line.append(btn('Output', 'line', 'showTests', '', 'Show the terminal'));
    const what = el('div', 'mono small dim bf-cmd', `${t.command}${t.runs ? ` → ${t.runs}` : ''}`);
    row.append(line, what);
    return row;
  }

  function renderBriefing(b, auto) {
    const id = `${b.told}|${b.told ? b.title : ''}`, box = el('section', 'bf');
    if (ui.briefPlay?.id !== id) { ui.briefPlay = { id, at: Date.now(), flows: {} }; ui.unfolded = new Set(); }
    box.setAttribute('aria-label', 'Briefing');
    const top = el('div', 'eyeline');
    top.append(el('span', 'small dim grow', 'In short'));
    if (b.fresh) top.append(btn(`${b.fresh} new since · Update`, 'link small', 'brief', '', 'Sum up the batch again, with the new changes'));
    else if (b.told) top.append(iconBtn('redo', 'icon', 'brief', '', 'Sum up the batch again'));
    box.append(top, rich('h3', 'bf-title', b.title));
    if (b.loading) {
      const wait = el('div', 'bf-wait small dim', b.told ? 'Reading the new changes' : 'Reading the whole batch. This is what changed where, for now.');
      wait.setAttribute('role', 'status');
      box.append(wait);
    }
    b.flows.forEach((f, n) => box.append(renderFlow(f, n, b.told, Date.now() - (ui.briefPlay.flows[n] || ui.briefPlay.at))));
    for (const [key, group, words] of [['local|briefRest', b.rest, `Also ${plural(b.rest.count, 'more change')}${b.rest.text ? `: ${b.rest.text}` : ''}`], ['local|briefUnseen', b.unseen, `${plural(b.unseen.count, 'change')} the AI did not see`]]) {
      if (!group.count) continue;
      const more = unfolder('link small bf-rest', key), places = unfold(key, group.places, group.count);
      more.textContent = words;
      box.append(more);
      if (places) box.append(places);
    }
    if (b.peek.length) {
      const list = el('div', 'bf-peek');
      list.append(el('h4', '', 'Worth a peek'));
      for (const p of b.peek) {
        const row = msgBtn('', p.seen ? 'seen' : '', `peek|${p.cid}`, '', { type: 'openChange', cid: p.cid, at: p.at }), words = el('span', 'grow');
        words.append(rich('span', 'bf-say', p.say), el('span', 'mono small dim', p.where));
        row.append(el('span', `tag risk-${p.level || 'none'}`), words, icon('turn'));
        list.append(row);
      }
      box.append(list);
    }
    if (b.offer && b.status === 'offer') box.append(offerBox(b.offer, undefined, b.available));
    else if (!b.told && !b.loading && (b.status || !auto)) {
      const ask = el('div', 'bar bf-ask');
      if (b.message) ask.append(el('span', 'small dim', b.message));
      ask.append(btn(b.status === 'error' ? 'Try again' : 'Sum it up with AI', 'line', 'brief', '', 'Send this batch, without known secrets, to your AI provider'), localBtn('AI settings', 'link small', 'local|briefAi', 'Open the AI tab', () => switchPane('ai')));
      box.append(ask);
    }
    const acts = el('div', 'bar bf-acts');
    acts.append(
      lead(btn(`Accept all ${b.total}`, 'main', 'acceptAll', '', `Accept all ${b.total} changes. You can undo this.`, { key: b.key }), 'check'),
      btn('One by one', 'line', 'guidedStart', '', 'Walk through every change one at a time, riskiest first'),
    );
    box.append(acts);
    if (b.tests) box.append(renderTests(b.tests));
    if (b.told) {
      const by = el('div', 'by');
      by.append(attribution('Written by', b));
      if (b.read < b.of) by.append(el('span', '', `read ${b.read} of ${b.of} closely`));
      by.title = 'An AI wrote this from the changes, and it can be wrong.';
      box.append(by);
    }
    return box;
  }

  function setIdFilter(key, label, ids) {
    if (ui.idFilter && ui.idFilter.key === key) ui.idFilter = null;
    else {
      ui.idFilter = { key, label, ids: new Set(ids) };
      for (const g of ui.last.groups || []) for (const f of g.files) if ((f.hunks || []).some(h => ui.idFilter.ids.has(h.cid))) ui.expanded.add(f.id);
    }
    ui.kbdIndex = -1;
    draw(ui.last);
  }

  function renderFileRow(f, flatIdx) {
    const wrap = el('div', 'file-wrap');
    const cls = ['file', f.active ? 'active' : '', f.deferred ? 'deferred' : '', flatIdx === ui.kbdIndex ? 'kbd' : ''].filter(Boolean).join(' ');
    const row = el('div', cls);
    const hasHunks = Array.isArray(f.hunks) && f.hunks.length > 0;
    const isExp = ui.expanded.has(f.id);

    if (hasHunks) {
      const tw = localBtn('', 'twisty turn', `expand|${f.id}`, isExp ? `Collapse ${f.name} hunks` : `Expand ${f.name} hunks`, () => {
        if (ui.expanded.has(f.id)) ui.expanded.delete(f.id); else ui.expanded.add(f.id);
        draw(ui.last);
      });
      tw.append(icon('turn'));
      tw.setAttribute('aria-expanded', String(isExp));
      row.append(tw);
    } else row.append(el('span', 'gap'));

    const b = btn('', 'name', 'open', f.id, `Review ${f.name}`);
    const line1 = el('span', 'line1');
    const unseen = unseenIn(f), dot = el('span', unseen ? 'dot' : 'dot seen');
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', unseen ? 'Has unseen or updated changes' : 'All changes seen');
    line1.append(dot, el('span', 'fname', f.name));
    const flagged = f.flags && f.flags.length, serious = f.riskLevel === 'critical' || f.riskLevel === 'caution';
    if (serious || flagged) {
      const lvl = f.riskLevel || 'caution', top = serious && topRisk((f.hunks || []).flatMap(h => h.risks || []));
      const w = riskTag(lvl, serious ? `${LEVEL[lvl]} · ${top ? top.label : 'check'}` : 'check');
      w.title = flagged ? `Added lines mention: ${f.flags.join(', ')}` : w.textContent;
      line1.append(w);
      b.setAttribute('aria-label', `Review ${f.name}, check: ${flagged ? f.flags.join(', ') : top ? top.label : RISK_WORD[lvl] + ' risk'}`);
    }
    if (f.deferred) line1.append(el('span', 'tag', 'DEFERRED'));

    const info = el('span', 'meta');
    info.append(
      el('span', 'add mono', `+${f.added} `), el('span', 'del mono', `−${f.removed}`),
      ` · ${f.kind === 'modified' ? plural(f.changes, 'change') : f.kind}${f.where ? ` · ${f.where}` : ''}${f.dir ? ` · ${f.dir}` : ''}${f.edits > 1 ? ` · ${f.edits}x` : ''}`,
    );
    if (f.committed) {
      const ct = el('span', '', ` · commit ${f.committed.hash}`);
      ct.title = `Committed by agent: ${f.committed.subject || f.committed.hash}`;
      info.append(ct);
    }
    info.append(makeMeter(f.added || 0, f.removed || 0));
    b.append(line1, info);

    const acts = el('div', 'acts'), more = el('div', 'more');
    more.append(
      iconBtn('note', 'act', 'rejectNote', f.id, `Reject ${f.name} with note for agent`),
      iconBtn('later', 'act', 'defer', f.id, f.deferred ? `Return ${f.name} to main queue` : `Defer ${f.name} for later`),
      iconBtn('mute', 'act', 'ignore', f.id, `Stop reviewing ${f.name}`),
    );
    acts.append(iconBtn('check', 'act yes', 'accept', f.id, `Accept ${f.name}`), iconBtn('x', 'act no', 'reject', f.id, `Reject ${f.name}`));
    row.append(b, more, acts);
    wrap.append(row);

    if (hasHunks && isExp) {
      const list = el('div', 'hunks');
      for (const h of ui.idFilter ? f.hunks.filter(x => ui.idFilter.ids.has(x.cid)) : f.hunks) {
        const hrow = el('div', 'hunk');
        const loc = h.lineEnd > h.lineStart ? `L${h.lineStart + 1}-${h.lineEnd + 1}` : `L${h.lineStart + 1}`;
        const symLabel = h.symbol ? `${h.symbol} · ${loc}` : loc;
        const at = { index: h.index, cid: h.cid, at: h.at }; // `at` lets the extension refuse when an identical change took this id over
        const hb = btn('', 'hbtn', 'openHunk', f.id, `Jump to ${symLabel} in ${f.name}`, at);
        const topLine = el('span', 'hsym');
        topLine.append(el('span', 'mono', symLabel), ' ', el('span', 'add mono', `+${h.added}`), ' ', el('span', 'del mono', `−${h.removed}`));
        const st = h.state || {};
        if (st.updated) topLine.append(' ', riskTag('caution', 'UPDATED'));
        else if (st.seen) topLine.append(' ', el('span', 'tag', 'SEEN'));
        if (st.deferred) topLine.append(' ', el('span', 'tag', 'DEFERRED'));
        if (h.risks && h.risks.length) topLine.append(' ', riskTag(h.risks[0].level, h.risks[0].label));
        hb.append(topLine);
        if (h.preview) hb.append(el('span', 'hprev mono', h.preview));
        hrow.append(
          hb,
          btn('Why', 'act small', 'visualizeChange', f.id, `Show what the change at ${loc} does`, at),
          iconBtn('note', 'act icon', 'rejectHunkNote', f.id, `Reject hunk at ${loc} with note`, at),
          iconBtn('check', 'act icon yes', 'acceptHunk', f.id, `Accept hunk at ${loc}`, at),
          iconBtn('x', 'act icon no', 'rejectHunk', f.id, `Reject hunk at ${loc}`, at),
        );
        list.append(hrow);
      }
      wrap.append(list);
    }
    return wrap;
  }

  const section = (title, ...kids) => {
    const d = el('div', 'csec');
    d.append(el('div', 'clabel', title), ...kids);
    return d;
  };
  const details = (key, title, ...kids) => {
    const d = el('details'); d.dataset.key = key; d.open = ui.open.has(key);
    d.append(el('summary', '', title), ...kids);
    return d;
  };

  const TOP_RISK = ['critical', 'caution', 'hygiene'];
  const topRisk = risks => TOP_RISK.map(level => risks.find(r => r.level === level)).find(Boolean);

  // Lines that start with a dash are a list.
  function prose(text) {
    const box = el('div', 'prose');
    let plain = [], list = null;
    const flush = () => { if (plain.join('').trim()) box.append(rich('p', '', plain.join('\n').trim())); plain = []; };
    for (const line of String(text).split('\n')) {
      const item = /^\s*[-*•]\s+(.+)$/.exec(line);
      if (!item) { list = null; plain.push(line); continue; }
      if (!list) { flush(); list = el('ul'); box.append(list); }
      list.append(rich('li', '', item[1]));
    }
    flush();
    return box;
  }
  function addSections(parent, sections) {
    for (const item of sections || []) parent.append(section(item.title, prose(item.text)));
  }

  // The first sentence says what changed. With a longer explanation under it, it is not said a second time.
  function addLead(box, c) {
    if (c.what) box.append(rich('p', c.what.length > 110 ? 'lead long' : 'lead', c.what));
    if (c.behavior && c.behavior !== c.what && !c.structural && !(c.local && c.local.sections.length)) box.append(rich('p', 'prose', c.behavior));
  }

  function askAbout(c) {
    return lead(localBtn('Ask walkthrough', 'line', 'local|askChange', 'Walk through this change with an example', () => {
      ui.askDraft = 'Walk me through this change with an example.';
      saveScroll();
      postAsk({ question: ui.askDraft, cid: c.cid });
    }), 'ask');
  }

  // Nothing is sent before this is answered, and it is asked once per machine.
  function offerBox(provider, cid, available) {
    const box = el('div', 'offer');
    const others = Array.isArray(available) && available.length > 1
      ? ` Also available: ${available.slice(1).map(p => p.label).join(', ')}.`
      : '';
    box.append(
      el('strong', '', `Let ${provider.label} review changes automatically?`),
      el('p', '', `Get a worked example and quiz for changes that need one. As you review, Vetted sends it the changed code of the whole batch, and the related code a question needs, with known secrets removed. This covers every project you trust here and uses your ${provider.label} plan. You can turn it off at any time.${others}`),
    );
    const acts = el('div', 'bar');
    acts.append(
      localBtn(`Use ${provider.label}`, 'main', 'local|approveAI', `Explain changes automatically with ${provider.label}`, () => postWt('approveAI', { cid, providerId: provider.id })),
      localBtn('Not now', 'line', 'local|declineAI', 'Keep explanations on this machine', () => postWt('declineAI', { cid })),
      localBtn('Choose provider…', 'link', 'local|chooseAI', 'Open AI provider and fallback settings', () => switchPane('ai')),
    );
    box.append(acts);
    return box;
  }
  const attribution = (prefix, answer) => {
    const base = `${prefix} ${answer.provider || 'your AI model'}`;
    if (!answer.fallbackFrom?.length) return el('span', 'grow', base);
    const prev = answer.fallbackFrom.map(f => f.label).join(', ');
    const span = el('span', 'grow', `${base} (fallback from ${prev})`);
    span.title = answer.fallbackFrom.map(f => `${f.label}: ${f.error}`).join(' · ');
    return span;
  };
  const skeleton = text => {
    const s = el('div', 'loading');
    s.setAttribute('role', 'status');
    s.append(el('span', 'sr-only', text));
    for (let i = 0; i < 3; i++) s.append(el('span', 'skel'));
    return s;
  };

  const stepItem = step => rich('li', step.includes('⚡') ? 'pivot' : '', step);
  // Ask shows the whole run; a card plays it one step at a time.
  function addDryRun(target, steps) {
    if (!steps?.length) return;
    const ol = el('ol', 'steps');
    ol.append(...steps.map(stepItem));
    target.append(section('Step through it', ol));
  }

  function addStepper(target, answer) {
    const steps = answer.steps;
    if (!steps?.length) return;
    const key = JSON.stringify([answer.cid, answer.at, steps]);
    if (ui.dry?.key !== key) ui.dry = { key, shown: 1 };
    const run = ui.dry, ol = el('ol', 'steps'), ask = el('p', 'predict');
    ol.setAttribute('aria-live', 'polite');
    let shown = 0;
    const reveal = (n, fresh) => {
      while (shown < n) {
        const li = stepItem(steps[shown++]);
        if (fresh) li.className += ' enter'; // only what was just asked for moves; a redraw stays still
        ol.append(li);
      }
    };
    reveal(ui.showAll ? steps.length : run.shown);
    target.append(section('Step through it', ol));
    if (steps.length < 2) return;
    const next = localBtn('', 'line', 'local|step', '', () => {
      if (shown === steps.length) {
        ui.showAll = false; keep();
        ol.replaceChildren(); shown = 0; reveal(1, true);
      } else reveal(shown + 1, true);
      run.shown = shown;
      label();
      if (next.scrollIntoView) next.scrollIntoView({ block: 'nearest' });
    });
    const all = localBtn('Show all', 'link small', 'local|showAll', '', () => {
      ui.showAll = true; keep();
      reveal(steps.length, true);
      label();
      next.focus({ preventScroll: true });
    });
    const row = el('div', 'bar stepbar');
    function label() {
      const done = shown === steps.length, pivot = !done && steps[shown].includes('⚡');
      next.textContent = done ? 'Run it again' : pivot ? 'Reveal what happens' : 'Next step';
      next.className = done ? 'link small' : 'line';
      ask.textContent = pivot ? 'Work out the next step, then check yourself.' : '';
      all.hidden = done; // hidden, not removed: detaching the row's buttons would drop the focus
    }
    row.append(next, all);
    label();
    target.append(ask, row);
  }

  // One question as buttons, then the verdict once it is answered. The quiz and the rematch both use it.
  function choices(panel, q, picked, keyOf, onPick, mark) {
    q.options.forEach((text, n) => {
      const b = localBtn('', 'line choice', keyOf(n), '', () => onPick(n));
      b.append(el('span', 'letter', String.fromCharCode(65 + n)), rich('span', '', text));
      if (picked !== undefined) {
        b.disabled = true;
        if (n === q.correct) b.className += ' correct';
        else if (n === picked) b.className += ' missed';
        if (n === picked) b.append(el('span', 'small', 'Your pick'));
      }
      mark(b); panel.append(b);
    });
  }
  const verdict = (q, picked, key) => {
    const box = el('div', 'feedback');
    box.tabIndex = -1; box.dataset.key = key;
    box.append(el('strong', '', picked === q.correct ? 'Correct' : `Not quite · ${String.fromCharCode(65 + q.correct)} is correct`), prose(q.explanation));
    return box;
  };

  // Keep separate attempts for the Inbox and Ask. Answers stay on this machine.
  function addQuiz(target, answer, slot = 'quiz') {
    const questions = answer.quiz;
    if (!questions?.length) {
      const row = el('div', 'by');
      row.append(el('span', 'grow', 'No quiz in this response.'), localBtn('Regenerate', 'link', 'local|regenerate', 'Request another explanation and quiz', () => {
        api.postMessage({ type: 'explanation', cid: answer.cid, at: answer.at, refresh: true });
      }));
      target.append(row);
      return;
    }
    const key = JSON.stringify([answer.cid, answer.at, questions]);
    if (ui[slot]?.key !== key) ui[slot] = { key, index: 0, picks: [] };
    const attempt = ui[slot];
    const mark = node => { node.id = slot + '-' + node.dataset.key; };
    const panel = el('section', 'quiz');
    panel.setAttribute('aria-label', 'Quiz on this change');
    target.append(panel);
    function show(moveFocus) {
      const i = attempt.index, q = questions[i], picked = attempt.picks[i];
      const head = el('div', 'eyeline');
      head.append(el('strong', 'grow', '🎯 Boss fight'), el('span', 'small dim mono', `${i + 1} / ${questions.length}`));
      const prompt = rich('p', 'question', q.question);
      prompt.tabIndex = -1; prompt.dataset.key = 'quiz|question'; mark(prompt);
      panel.replaceChildren();
      panel.append(head, prompt);
      choices(panel, q, picked, n => `quiz|${i}|${n}`, n => {
        attempt.picks[i] = n;
        if (slot === 'quiz') api.postMessage({ type: 'quiz', cid: answer.cid, at: answer.at, index: i, pick: n });
        show(true);
      }, mark);
      if (picked === undefined) {
        if (moveFocus) { prompt.focus({ preventScroll: true }); prompt.scrollIntoView({ block: 'nearest' }); }
        return;
      }
      const feedback = verdict(q, picked, 'quiz|feedback');
      mark(feedback);
      const footer = el('div', 'eyeline'), last = i + 1 === questions.length;
      const score = attempt.picks.filter((n, j) => n === questions[j].correct).length;
      const next = localBtn(last ? 'Try again' : 'Next question', 'line', 'quiz|next', '', () => {
        if (last) attempt.picks = [];
        attempt.index = last ? 0 : i + 1;
        show(true);
      });
      mark(next);
      footer.append(el('span', 'grow small mono', `${score} of ${i + 1} correct`), next);
      panel.append(feedback, footer);
      if (moveFocus) { feedback.focus({ preventScroll: true }); next.scrollIntoView({ block: 'nearest' }); }
    }
    show(false);
  }

  function pathHeading(c) {
    const h = el('h3', 'path', [c.label || c.title, c.symbol].filter(Boolean).join(' · '));
    h.setAttribute('tabindex', '-1'); h.dataset.key = 'local|title'; h.dataset.exp = `${c.cid}|${c.at}`;
    return h;
  }
  // The changed lines, literally, then why the agent made them. Both are there with or without AI.
  function addFacts(box, c, diffButton) {
    const code = c.code, foot = el('div', 'bar');
    foot.append(diffButton);
    if (code && (code.removed.length || code.added.length)) {
      const strip = el('div', 'code');
      for (const [cls, sign, word, lines] of [['was', '−', 'Removed: ', code.removed], ['now', '+', 'Added: ', code.added]]) {
        for (const text of lines) {
          const row = el('div', `ln ${cls}`), mark = el('span', 'sign', sign);
          mark.setAttribute('aria-hidden', 'true');
          row.append(mark, el('span', 'sr-only', word), el('span', 'src', text));
          strip.append(row);
        }
      }
      if (code.more) foot.append(el('span', 'small dim', `+${plural(code.more, 'more line')}`));
      strip.append(foot);
      box.append(strip);
    } else box.append(foot);
    if (c.why) {
      const why = el('div', 'why');
      why.append(el('div', 'clabel', 'Why, from your agent'), rich('p', 'prose', c.why));
      box.append(why);
    }
  }
  const readButton = c => msgBtn('Read in editor', 'line', 'local|readHere', 'Read this explanation beside the code', { type: 'readHere', cid: c.cid, at: c.at });

  function explain(box, c, read) {
    const target = el('div', 'explanation');
    box.append(target);
    ui.display = { c, target, read };
    paintExplanation();
    requestExplanation();
  }

  function requestExplanation() {
    if (!ui.display || ui.pane !== 'inbox' || !ui.last.autoExplain || ui.last.writing) return;
    const { cid, at } = ui.display.c;
    const key = JSON.stringify([cid, at]);
    if (ui.requested !== key) {
      ui.requested = key;
      api.postMessage({ type: 'explanation', cid, at });
    }
  }

  // The local reading is there at once and stays until something fuller replaces it.
  function paintExplanation() {
    const { c, target, read } = ui.display;
    const answer = ui.answer?.cid === c.cid && ui.answer.at === c.at ? ui.answer : null;
    const status = answer && answer.status, ready = status === 'ready';
    target.replaceChildren();
    read.hidden = !ready || answer.requiresExplanation === false;
    if (ready && answer.requiresExplanation === false) { // a minor edit: nothing to teach, so nothing here
      ui.quiz = null;
      ui.dry = null;
      return;
    }
    const local = (c.local?.sections || []).filter(s => !/^(What is different|Who notices|Worth checking)$/.test(s.title) && s.text !== c.what)
      .map(s => ({ ...s, text: s.text.startsWith(`${c.what} `) ? s.text.slice(c.what.length + 1) : s.text })); // the headline already says it
    const by = el('div', 'by'), settings = label => localBtn(label, 'link', 'local|enableAI', 'Open AI providers and fallback settings', () => switchPane('ai'));
    if (!ready && (answer || c.local) && status !== 'offer') { // before an answer this row carries the action, so it leads
      if (status === 'loading') by.append(el('span', 'grow', 'Checking this change…'));
      else if (status === 'error') by.append(el('span', 'grow', answer.message), localBtn('Try again', 'link', 'local|retryAI', 'Ask for the explanation again', () => { ui.requested = null; requestExplanation(); }), settings('AI settings'));
      else if (ui.last.autoExplain === false) by.append(el('span', 'grow', 'Automatic explanations are off. Enable agentReview.explain.automatic for a walkthrough and quiz.'), settings('AI settings'));
      else by.append(el('span', 'grow', answer?.message || 'Read from the code, without AI'), settings('Enable AI quiz'));
      target.append(by);
      if (status === 'loading') target.append(skeleton('Checking this change'));
    }
    if (status === 'offer') target.append(offerBox(answer.provider, c.cid, answer.available));
    if (!ready && (c.visual?.type !== 'threshold' || !shownCard(ui.last))) {
      if (!local.length || !/^(New file with|File deleted)/.test(c.what)) addLead(target, c);
      if (c.structural && !local.length) target.append(el('p', 'dim', 'Structural change — open the diff in the editor; no behavior is inferred.'));
    }
    const [first, ...rest] = ready ? answer.sections : local;
    if (first && ready) target.append(rich('p', 'lead', first.title), prose(first.text));
    else if (first) addSections(target, [first]);
    const graph = el('div', 'graph');
    target.append(graph);
    if (ready) { if (answer.diagram) renderDiagram(graph, null, { diagram: answer.diagram }); }
    else if (c.local?.diagram && !/^(What the file declares|What is removed)$/.test(c.local.diagram.title)) renderDiagram(graph, c, null);
    if (ready) addStepper(target, answer);
    addSections(target, rest);
    if (!ready) return;
    addQuiz(target, answer);
    if (answer.followUps?.length) {
      const more = section('Go deeper');
      answer.followUps.forEach((question, i) => {
        const b = localBtn('', 'idea', `local|deeper|${i}`, '', () => postAsk({ question, cid: c.cid }));
        b.append(rich('span', '', question));
        more.append(trail(b, 'next'));
      });
      target.append(more);
    }
    if (answer.excerpt) target.append(el('div', 'small dim mono excerpt', answer.excerpt));
    by.append(attribution('Explained by', answer), settings('AI settings'));
    target.append(by);
  }

  // An answer can land while the card is being read: the page stays put, and so does focus.
  function repaint() {
    const at = document.activeElement, had = at && ui.display.target.contains(at), y = window.scrollY;
    paintExplanation();
    if (had) {
      const again = at.id?.startsWith('quiz-') ? document.getElementById(at.id)
        : [...document.querySelectorAll('button')].find(b => b.dataset.key === at.dataset.key);
      (again || ui.revealNode)?.focus({ preventScroll: true });
    }
    if (ui.pane === 'inbox' && typeof y === 'number' && window.scrollTo) window.scrollTo(0, y);
  }

  const riskLine = c => {
    const r = topRisk(c.risks || []);
    return r && riskTag(r.level, `${LEVEL[r.level]} · ${r.label}`);
  };

  function renderPreview(c) {
    const box = el('section', `feature${ui.entered === c.cid ? '' : ' enter'}`);
    ui.entered = c.cid;
    box.setAttribute('aria-label', 'Start here');
    const heading = el('div', 'eyeline');
    heading.append(el('span', 'small dim grow', 'Start here'),
      localBtn('Hide', 'link small', 'local|hidePreview', 'Hide preview and browse files', () => { ui.hidePreview = true; draw(ui.last); }));
    const title = pathHeading(c);
    ui.revealNode = title;
    box.append(heading, title);
    const meta = el('div', 'eyeline'), risk = riskLine(c);
    meta.append(el('span', 'small dim mono', c.lines || ''));
    if (risk) meta.append(risk);
    box.append(meta);
    addFacts(box, c, cbtn('Review change', 'line', 'visualizeChange', c.cid, 'Show full change and review controls', { at: c.at }));
    const read = readButton(c), actions = el('div', 'bar after');
    explain(box, c, read);
    actions.append(askAbout(c), read);
    box.append(actions);
    return box;
  }

  function renderCard(c, guided) {
    const box = el('section', `insight${ui.entered === `card|${c.cid}` ? '' : ' enter'}`);
    ui.entered = `card|${c.cid}`;
    box.setAttribute('aria-label', 'Change insight');
    const head = el('div', 'eyeline');
    if (guided) {
      head.append(btn('← Guided review', 'link', 'guidedExit', '', 'Exit guided review (Esc)'), el('span', 'grow'));
      if (c.position && c.position.total) head.append(el('span', 'dim small mono', `${c.position.index + 1} of ${c.position.total}`));
    } else {
      const hide = localBtn('', 'icon', 'local|hideCard', 'Hide change card', () => { ui.showCard = false; ui.hidePreview = true; draw(ui.last); });
      hide.append(icon('x'));
      head.append(el('span', 'grow dim small', 'Selected change'), hide);
    }
    box.append(head);

    const title = pathHeading(c);
    ui.revealNode = title;
    box.append(title);
    const meta = el('div', 'eyeline');
    meta.append(el('span', 'dim mono small', c.lines || ''));
    if (c.change) meta.append(el('span', 'tag', c.change.toUpperCase()));
    if (c.state && c.state.deferred) meta.append(el('span', 'tag', 'DEFERRED'));
    if (c.state && c.state.updated) meta.append(riskTag('caution', 'UPDATED SINCE VIEWED'));
    const risk = riskLine(c);
    if (risk) meta.append(risk);
    box.append(meta);

    // The picture comes first and works with no request: everything it needs is on the card.
    const v = c.visual, thr = v && v.type === 'threshold';
    let table = null;
    if (thr) {
      const key = `${c.cid}|${c.at}`;
      if (!ui.exp.has(key)) {
        if (ui.exp.size > 40) ui.exp.delete(ui.exp.keys().next().value);
        ui.exp.set(key, { draft: String(v.input), value: v.input, committed: v.input, touched: false });
      }
      const r = renderThreshold({ el, btn: localBtn, busy: () => ui.redrawing }, v, ui.exp.get(key), key);
      ui.amount = r.input; ui.revealNode = r.caption; table = r.table;
      box.append(r.top);
      if (c.what && !(c.code?.removed.length || c.code?.added.length)) box.append(section('What changed', rich('div', '', c.what)));
      box.append(details(`table|${c.cid}`, 'As a table', table));
    }

    addFacts(box, c, cbtn('Show exact diff', 'line', 'openChange', c.cid, 'Open this change in the diff editor'));
    const read = readButton(c), after = el('div', 'bar after');
    explain(box, c, read);
    after.append(askAbout(c), read);
    box.append(after);

    const rel = c.related;
    if (rel && ((rel.items && rel.items.length) || !rel.testsInDiff)) {
      const sec = details(`related|${c.cid}`, 'Related changes');
      for (const it of rel.items || []) {
        const row = el('div', 'rel');
        row.append(
          msgBtn(it.label, 'link', `openRelated|${it.cid}`, `Open related ${it.relation}: ${it.label}`, { type: 'openRelated', cid: it.cid, from: c.cid }),
          el('span', 'small dim', `${it.relation}${it.symbol ? ` · ${it.symbol}` : ''}${it.exact === false ? (it.relation === 'filename' ? ' · possible (filename match)' : ' · possible') : ''}`),
        );
        sec.append(row);
      }
      if (!rel.testsInDiff) sec.append(el('div', 'small dim', 'No related tests appear in the pending changes.'));
      box.append(sec);
    }

    // Looking at the code or asking elsewhere: all of these leave the review alone.
    const tools = el('div', 'cact tools');
    const lines = (v && v.lines) || {};
    if (lines.before != null) tools.append(msgBtn('Show source · Accepted', '', `showSource|${c.cid}|old`, `Show the accepted source, line ${lines.before}`, { type: 'showSource', cid: c.cid, at: c.at, side: 'old' }));
    if (lines.after != null) tools.append(msgBtn('Show source · Current', '', `showSource|${c.cid}|new`, `Show the current source, line ${lines.after}`, { type: 'showSource', cid: c.cid, at: c.at, side: 'new' }));
    tools.append(
      cbtn('Ask in chat', '', 'changeExplain', c.cid, 'Open your chat with a prompt about this change; nothing is sent until you press Enter'),
      localBtn('Preview AI request', '', `explainInDepth|${c.cid}`, 'See exactly what would be sent before asking', () => postWt('explainInDepth', { cid: c.cid })),
    );
    box.append(tools);

    const acts = el('div', 'cact');
    acts.append(
      lead(cbtn('Accept', 'line yes', 'changeAccept', c.cid, 'Accept this change (a)', { at: c.at }), 'check'),
      lead(cbtn('Reject', 'line no', 'changeReject', c.cid, 'Reject this change (x)', { at: c.at }), 'x'),
    );
    const nav = el('div', 'cact nav');
    if (c.canBack) nav.append(btn('Back', '', 'back', '', 'Back to the previous change (b)'));
    if (guided) nav.append(btn('Previous', '', 'guidedPrev', '', 'Previous change (k)'));
    nav.append(
      cbtn('Note', '', 'changeNote', c.cid, 'Reject this change with a note (n)', { at: c.at }),
      cbtn('Defer', '', 'changeDefer', c.cid, 'Defer this change (d)', { at: c.at }),
    );
    if (guided) nav.append(btn('Next', '', 'guidedNext', '', 'Next change (j)'));
    const foot = el('div', 'cfoot'); // stays in view however long the card is, except where it would cover the example
    foot.append(acts, nav);
    box.append(foot);
    return box;
  }

  function renderOverview(s) {
    const ov = s.overview;
    const rows = ov ? OVERVIEW.filter(([k]) => ov[k] && ov[k].count > 0) : [];
    const risks = ov && ov.risks ? RISK_ROWS.filter(([k]) => ov.risks[k] && ov.risks[k].count > 0) : [];
    if (!rows.length && !risks.length) return;
    if (rows.length) {
      const h = localBtn('REVIEW OVERVIEW', 'ovh turn', 'local|overview', 'Show or hide the change counts', () => { ui.overviewOpen = !ui.overviewOpen; keep(); draw(ui.last); });
      h.append(icon('turn'));
      h.setAttribute('aria-expanded', String(ui.overviewOpen));
      ex().append(h);
    }
    const list = el('div', 'ov');
    for (const [k, level, name] of risks) {
      const text = `${ov.risks[k].count} ${name}`, key = `risk-${k}`, on = !!ui.idFilter && ui.idFilter.key === key;
      const b = localBtn('', `chip${on ? ' on' : ''}`, `local|ov|${key}`, `Show only ${name.toLowerCase()} risk changes`, () => setIdFilter(key, `${name} risk`, ov.risks[k].ids || []), on);
      b.append(riskTag(level, text));
      list.append(b);
    }
    for (const [k, one, many] of ui.overviewOpen ? rows : []) {
      const text = `${ov[k].count} ${ov[k].count === 1 ? one : many}`, on = !!ui.idFilter && ui.idFilter.key === k;
      list.append(localBtn(text, `chip${on ? ' on' : ''}`, `local|ov|${k}`, `Show only: ${text}`, () => setIdFilter(k, text, ov[k].ids || []), on));
    }
    ex().append(list);
  }

  const questionsIn = entries => entries.reduce((n, e) => n + e.quiz.length, 0);
  const fileName = path => path.split('/').pop();
  const ago = time => {
    const days = Math.floor((Date.now() - time) / 86400000);
    return days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
  };
  const rematchButton = fuzzy => localBtn(`Rematch · ${plural(questionsIn(fuzzy), 'question')}`, 'main', 'local|rematch', 'Answer the questions you have not got yet', () => {
    // A snapshot: a right answer removes its entry from the host's list while it is still being read.
    ui.rematch = { queue: fuzzy.flatMap(e => e.quiz.map(q => ({ ...e, q }))), i: 0, picks: [] };
    draw(ui.last);
    focusKey('quiz|r0|question');
  });
  const focusKey = key => {
    const node = document.getElementById('rematch-' + key);
    if (!node) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest' });
  };
  const closeRematch = () => {
    ui.rematch = null;
    draw(ui.last);
    const buttons = [...document.querySelectorAll('button')];
    for (const key of ['local|rematch', 'copySummary|', 'local|emptyAsk']) {
      const b = buttons.find(n => n.dataset.key === key);
      if (b) return b.focus({ preventScroll: true });
    }
  };

  function renderRematch() {
    const run = ui.rematch, panel = el('section', 'quiz rematch');
    panel.setAttribute('aria-label', 'Rematch');
    ex().append(panel);
    const name = node => { node.id = 'rematch-' + node.dataset.key; };
    const entry = run.queue[run.i], head = el('div', 'eyeline');
    head.append(el('strong', 'grow', '🎯 Boss fight'));
    if (!entry) {
      const left = run.queue.filter((e, j) => run.picks[j] !== e.q.correct).length;
      const done = localBtn('Done', 'line', 'local|rematchDone', 'Close the rematch', closeRematch);
      name(done);
      panel.className += ' over';
      if (!left) panel.append(mark('mark done'), el('h3', '', "You're on par."));
      else panel.append(el('h3', '', `${left} still fuzzy`), el('p', 'dim', 'They will be here next time.'));
      panel.append(done);
      return;
    }
    const i = run.i, q = entry.q, picked = run.picks[i], key = name => `quiz|r${i}|${name}`;
    head.append(el('span', 'small dim mono', `${i + 1} / ${run.queue.length}`));
    const from = el('div', 'eyeline');
    from.append(el('span', 'small dim grow', `From ${fileName(entry.path)}, ${ago(entry.time)}`),
      msgBtn('Open file', 'link small', 'local|openLearned', `Open ${entry.path}`, { type: 'openLearned', id: entry.id }));
    const prompt = rich('p', 'question', q.question);
    prompt.tabIndex = -1; prompt.dataset.key = key('question'); name(prompt);
    panel.append(head, from, prompt);
    choices(panel, q, picked, key, n => {
      run.picks[i] = n;
      api.postMessage({ type: 'rematch', id: entry.id, pick: n });
      draw(ui.last);
      focusKey(key('feedback'));
    }, name);
    const foot = el('div', 'eyeline');
    foot.append(el('span', 'grow'));
    if (picked !== undefined) {
      const feedback = verdict(q, picked, key('feedback'));
      name(feedback);
      panel.append(feedback);
      const next = localBtn(i + 1 === run.queue.length ? 'Finish' : 'Next question', 'line', key('next'), '', () => {
        run.i++;
        draw(ui.last);
        if (run.i < run.queue.length) focusKey(`quiz|r${run.i}|question`);
        else focusKey('local|rematchDone');
      });
      name(next);
      foot.append(next);
    }
    foot.append(localBtn('Close', 'link small', 'local|rematchClose', 'Leave the rematch', closeRematch));
    panel.append(foot);
  }
  function renderRecap(s) {
    const r = s.recap, card = el('div', 'card recap');
    const counts = [
      [r.filesReviewed, n => `${plural(n, 'file')} reviewed`],
      [r.accepted, n => `${plural(n, 'change')} accepted`],
      [r.rejected, n => `${plural(n, 'change')} rejected`],
      [r.notesCount, n => plural(n, 'feedback note')],
      [r.flaggedInspected, n => `${plural(n, 'flagged change')} inspected`],
      [r.openChecks, n => `${plural(n, 'suggested check')} still open`],
      [r.testFilesChanged, n => `${plural(n, 'test file')} changed`],
      [r.addedKept, n => `+${plural(n, 'line')} kept`],
      [r.addedReverted, n => `−${n} reverted`],
      [r.risksCaught, n => `${plural(n, 'risk')} caught`],
    ].filter(([n]) => n).map(([n, text]) => text(n));
    card.append(mark('mark done'), el('h3', '', 'Review complete'), el('p', 'small dim', counts.join(' · ')));
    const learned = r.learned || [];
    if (learned.length) {
      card.append(el('p', 'par', `You're on par with ${learned.filter(x => x.got).length} of ${plural(learned.length, 'change')}`));
      for (const [got, title] of [[true, 'Got it'], [false, 'Still fuzzy']]) {
        const items = learned.filter(x => x.got === got);
        if (!items.length) continue;
        const list = el('ul', got ? 'got' : 'fuzzy');
        for (const x of items) {
          const li = el('li');
          li.append(rich('span', '', x.title), el('div', 'small dim mono', fileName(x.path)));
          list.append(li);
        }
        card.append(section(title, list));
      }
    }
    if (r.unread) card.append(el('p', 'small dim', `${r.unread} accepted unread`));
    const fuzzy = s.learning?.fuzzy || [], rbar = el('div', 'bar'), main = fuzzy.length ? 'line' : 'main';
    if (fuzzy.length) rbar.append(rematchButton(fuzzy));
    if (r.openChecks > 0) rbar.append(btn('Review outstanding checks', main, 'reviewChecks'));
    rbar.append(
      btn('Copy review summary', r.openChecks > 0 ? 'line' : main, 'copySummary'),
      btn('Dismiss', 'line', 'dismissRecap'),
      btn('Manage review storage', 'link', 'manageStorage', 'recap'),
    );
    card.append(rbar);
    ex().append(card);
  }

  function renderInsights() {
    const ae = document.activeElement, key = ae && ae.dataset && ae.dataset.key;
    const scroll = window.scrollY;
    insightsEl.replaceChildren();
    tip.hide();
    const panels = ui.last ? chartPanels(ui.last) : [];
    const h = { el, svg, tip, pick: id => api.postMessage({ type: 'open', id }), width: Math.max(240, Math.min(560, insightsEl.clientWidth || 320)) };
    for (const p of panels) insightsEl.append(renderChartPanel(h, p, ui.charts[p.key] ||= {}, () => {})); // a panel repaints itself
    if (ui.map && ui.map.edges.length) {
      const sec = el('section', 'ch');
      sec.append(el('h3', 'ch-h', 'How do the changes connect?'), el('p', 'ch-sum', 'An arrow goes from the file that uses something to the file that has it. Dashed means likely, from an import, a setting or a file name.'));
      renderDiagram(sec, null, { map: ui.map }, 'changes');
      insightsEl.append(sec);
    }
    if (!panels.length) {
      const e = el('div', 'empty');
      e.append(mark('mark'), el('strong', '', 'Nothing to chart yet'), el('div', 'dim', 'Progress, risk and size appear here once an agent changes some code.'));
      insightsEl.append(e);
    }
    const again = key && [...document.querySelectorAll('button')].find(b => b.dataset.key === key);
    if (again) again.focus({ preventScroll: true });
    if (ui.pane === 'insights' && typeof window.scrollTo === 'function') window.scrollTo(0, scroll);
  }

  function renderExplore(w) {
    ensureMount();
    const ae = document.activeElement, prevKey = ae && ae.dataset && ae.dataset.key;
    const inExplore = !!(ae && exploreEl.contains(ae));
    const prevRow = inExplore && prevKey && ui.wtRows.find(r => r.keys.includes(prevKey));
    const prevIdx = prevRow ? prevRow.keys.indexOf(prevKey) : -1;
    const sel = (prevKey === 'wt|ask' || prevKey === 'wt|numeric') ? [ae.selectionStart, ae.selectionEnd] : null;
    ui.open = new Set([...document.querySelectorAll('details[open]')].map(d => d.dataset.key));
    exploreEl.replaceChildren();
    askInput = null; numInput = null;
    const rows = [];
    const track = (id, bar, ...btns) => { bar.append(...btns); rows.push({ id, keys: btns.map(b => b.dataset.key), btns }); return bar; };
    let cardBox = null;

    const box = el('div', 'ex-box');
    const status = w?.status && !['local', 'ready', 'waiting'].includes(w.status) ? w.status : '';
    if (w?.hasOrigin || status) {
      const navRow = el('div', 'row');
      if (w.hasOrigin) navRow.append(lead(localBtn('Return to Inbox', 'link', 'wt|return', 'Return to where you were in Inbox', () => postWt('resumeReview')), 'back'));
      navRow.append(el('span', 'grow'));
      if (status) navRow.append(el('span', 'tag', status));
      box.append(navRow);
    }

    if (w && w.staleReason) {
      const sb = el('div', 'ex-status stale');
      sb.append(el('div', '', w.staleReason));
      sb.append(track('stale', el('div', 'bar'),
        localBtn('Ask again', 'line', 'wt|refresh', 'Ask again against current code', () => postWt('retry')),
        localBtn('Close', 'line', 'wt|end', 'Close walkthrough', () => postWt('end')),
      ));
      box.append(sb);
    }

    if (w && w.resume && w.resume.reminder && !(w.staleReason)) {
      const rb = el('div', 'ex-status');
      rb.append(el('div', 'small', w.resume.reminder));
      if (w.resume.question) rb.append(el('div', 'small dim', w.resume.question));
      box.append(rb);
    }

    const heading = el('h3', '', w?.view ? 'Ask a question' : 'What would you like to understand?');
    heading.setAttribute('tabindex', '-1');
    heading.dataset.key = 'wt|heading';
    box.append(heading);

    const askWrap = el('div', 'ex-ask');
    const askFor = ui.scope !== 'project' && w?.view?.cid ? 'Ask about this change' : 'Ask about a feature or symbol';
    const askLbl = el('label', 'sr-only', askFor);
    askLbl.setAttribute('for', 'ar-ask');
    const inp = el('input', '');
    inp.id = 'ar-ask'; inp.type = 'text'; inp.placeholder = askFor;
    inp.value = ui.askDraft;
    inp.dataset.key = 'wt|ask';
    let hintEl = null;
    inp.oninput = () => {
      ui.askDraft = inp.value;
      if (ui.askHint) { ui.askHint = ''; if (hintEl) { hintEl.textContent = ''; hintEl.hidden = true; } }
      sendPresentation({ selectionStart: inp.selectionStart, selectionEnd: inp.selectionEnd, controlId: 'wt|ask' });
    };
    const submit = () => {
      const question = ui.askDraft.trim();
      if (!question) return inp.focus({ preventScroll: true });
      postAsk({ question, cid: ui.wt?.view?.cid });
    };
    inp.onkeydown = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); ui.askDraft = ''; inp.value = ''; sendPresentation({ selectionStart: 0, selectionEnd: 0, controlId: 'wt|ask' }); }
      else if (e.key === 'Enter' && !e.repeat && !e.isComposing) { e.preventDefault(); e.stopPropagation(); submit(); }
    };
    askInput = inp;
    const goBtn = localBtn('Ask', 'main', 'wt|go', 'Ask for a walkthrough', submit);
    askWrap.append(askLbl, inp, goBtn);
    box.append(askWrap);
    if (ui.askHint) {
      hintEl = el('div', 'small dim', ui.askHint);
      hintEl.setAttribute('role', 'status');
      box.append(hintEl);
    }

    // The provider's name is only known after the AI state has been posted once.
    if ((ui.scope === 'project' || ui.format === 'story') && !ui.ai && !ui.aiAsked) { ui.aiAsked = true; postAi('refresh'); }
    const scope = el('div', 'ex-scope'), segs = el('div', 'row');
    const choose = (name, label, options) => {
      const seg = el('div', 'seg');
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-label', label);
      for (const [value, text, hint] of options) {
        seg.append(localBtn(text, '', `wt|${name}|${value}`, hint, () => { ui[name] = value; keep(); renderExplore(ui.wt); }, ui[name] === value));
      }
      segs.append(seg);
    };
    choose('format', 'How to explain it', [['story', 'Story', 'A drawn, spoken story in its own tab: pictures first, code when it matters'], ['tour', 'Code tour', 'Step through the code in the editor']]);
    choose('scope', 'What to ask about', [['files', 'This code', 'Ask about the selected code or the change'], ['project', 'Whole project', 'Ask about any file of the project, including code that has not changed']]);
    scope.append(segs);
    if (ui.format === 'story') {
      const files = el('div', 'ex-results');
      (w?.attachments || []).forEach((name, i) => {
        const chip = el('span', 'chip mono small', name);
        chip.append(localBtn('Remove', 'link', `wt|unattach|${i}`, `Remove ${name}`, () => postWt('removeResult', { index: i })));
        files.append(chip);
      });
      files.append(localBtn('Add results', 'link', 'wt|attach', 'Add result files or run folders, such as two backtests, to explain what changed between them', () => postWt('addResults')));
      scope.append(files);
      if (w?.attachments?.length) scope.append(el('div', 'small dim', 'Runs are measured and compared on this computer. A summary with a few sample rows is sent.'));
    }
    if (ui.format === 'story') {
      const none = noAgent();
      const toggle = localBtn('Research first', 'line', 'wt|research', none ? 'Needs Antigravity, Codex or Claude Code. Switch one on in the AI tab.' : 'Let your coding agent explore the project and search the web before the story is written. The question can be about anything.', () => { ui.research = !ui.research; keep(); renderExplore(ui.wt); }, researching());
      toggle.disabled = none;
      scope.append(toggle);
      if (none) scope.append(el('div', 'small dim', 'Research needs Antigravity, Codex or Claude Code. Switch one on in the AI tab.'));
      else if (ui.research) scope.append(el('div', 'small dim', `${agentLabel() || 'Your coding agent'} reads this project and searches the web, then the story is told from what it found. Ask about anything, also what is not in the code. It cannot change files or open secret files. Takes several minutes and uses more of your plan.`));
    }
    if (ui.scope === 'project' && !researching()) {
      const to = ui.ai?.defaultLabel ? ` to ${ui.ai.defaultLabel}` : '';
      scope.append(el('div', 'small dim', `Sends your question, a list of file names and the code it picks${to}. Secret and git-ignored files are left out.`));
    }
    box.append(scope);

    const entry = el('div', 'bar sources');
    entry.append(
      localBtn('Use selection', '', 'wt|selection', 'Explain the active editor selection', () => postWt('exploreSelection')),
      localBtn('Find symbol', '', 'wt|symbol', 'Find a symbol to follow', () => {
        const question = ui.askDraft.trim();
        if (!question) { ui.askHint = 'Name a function or class'; renderExplore(ui.wt); if (askInput) askInput.focus({ preventScroll: true }); return; }
        postAsk({ mode: 'symbol', question });
      }),
      localBtn('Project map', '', 'wt|map', 'Show a scoped project map', () => postWt('mapFocus', {})),
    );
    box.append(entry);

    if (w && w.target) {
      const tg = el('div', 'ex-status');
      tg.append(el('div', 'mono small', w.target.label || w.target.rel || w.target.kind));
      if (w.target.statusLabel) tg.append(el('div', 'small dim', w.target.statusLabel));
      if (w.target.kind === 'selection' && !w.view) {
        tg.append(localBtn('Walk through selection', 'main', 'wt|startSelection', 'Explain the selected code step by step', () => {
          inp.value = ui.askDraft = 'Walk me through the selected code with an example.';
          submit();
        }));
      }
      box.append(tg);
    }

    if (w && w.importPreview) {
      const imp = el('div', 'card');
      imp.append(
        el('div', 'clabel', 'Import preview'),
        el('div', 'small', `${w.importPreview.type} · ${w.importPreview.label}`),
        el('div', 'small dim', `${w.importPreview.frameCount} frames · ${w.importPreview.hasBindings ? 'Source-bound' : 'Detached example (no source bindings)'}`),
      );
      imp.append(track('import', el('div', 'bar'),
        localBtn('Load example', 'main', 'wt|confirmImport', 'Load previewed example', () => postWt('confirmImport', { previewId: w.importPreview.id })),
        localBtn('Discard', 'line', 'wt|discardImport', 'Discard import preview', () => postWt('discardImport', { previewId: w.importPreview.id })),
      ));
      box.append(imp);
    }

    if (w && w.view) {
      const v = w.view;
      cardBox = el('section', `answer${ui.entered === `wt|${v.title}` ? '' : ' enter'}`);
      ui.entered = `wt|${v.title}`;
      if (v.title) cardBox.append(el('h3', '', v.title));
      if (v.provider) {
        const by = el('div', 'by');
        by.append(attribution('Answered by', v));
        cardBox.append(by);
      }
      if (v.excerpt) cardBox.append(el('div', 'small dim mono', v.excerpt));
      if (v.offer) cardBox.append(offerBox(v.offer, ui.last?.card?.cid, v.available));
      if (v.stopTitle) cardBox.append(el('div', 'small dim mono', `${v.stopTitle}${v.stopTotal > 1 ? ` · Stop ${v.stopIndex + 1} of ${v.stopTotal}` : ''}`));
      if (v.location) cardBox.append(localBtn(v.location, 'link mono', 'wt|showStop', 'Show this code in the editor', () => postWt('showStop')));
      if (v.from) cardBox.append(el('div', 'small dim', v.from));
      if (v.story) cardBox.append(el('div', 'small', v.explanation));
      else if (v.explanation && !v.offer) cardBox.append(w.status === 'waiting' ? el('div', 'by', v.explanation) : prose(v.explanation));
      if (w.status === 'waiting' && !v.sections) cardBox.append(skeleton('Waiting for the explanation'));
      if (v.what && v.what.text) cardBox.append(el('div', 'small', `What: ${v.what.text}`));
      if (v.need && v.need.text) cardBox.append(el('div', 'small dim', `Why needed (${v.need.basis}): ${v.need.text}`));
      if (v.choice && v.choice.text) cardBox.append(el('div', 'small dim', `Why this way (${v.choice.basis}): ${v.choice.text}`));
      if (v.recap) cardBox.append(el('div', 'ex-status small', `Recap: ${v.recap}`));
      if (v.story) {
        cardBox.append(track('story', el('div', 'bar'),
          localBtn('Open the story', 'main', 'wt|showStory', 'Go to the story where you left it', () => postWt('showStory')),
          localBtn('Finish', 'line', 'wt|finish', 'Close the story and return to review', () => postWt('resumeReview', { end: true })),
        ));
      }
      if (v.pins?.length) {
        const list = el('div', 'ex-reads');
        v.pins.forEach((label, i) => list.append(localBtn(label, 'link mono', `wt|pin|${i}`, 'Read this code in the file, with what the story said about it', () => postWt('openPin', { index: i }))));
        cardBox.append(details('wt|pins', `Pinned code (${v.pins.length})`, list));
      }
      if (v.sources?.length) {
        const list = el('div', 'ex-reads');
        v.sources.forEach((s, i) => list.append(localBtn(`${s.title} (${s.site})`, 'link', `wt|source|${i}`, 'Open this page in your browser', () => postWt('openWebSource', { index: i }))));
        cardBox.append(details('wt|sources', `Web sources (${v.sources.length})`, list));
      }
      if (v.unresearched) cardBox.append(el('div', 'small dim', `Told without research. ${v.unresearched}`));
      if (v.resultsRead?.length) cardBox.append(details('wt|resultsRead', `Results read (${v.resultsRead.length})`, ...v.resultsRead.map(name => el('div', 'small mono', name))));
      if (v.resultsNotRead?.length) cardBox.append(details('wt|resultsNotRead', `Not read (${v.resultsNotRead.length})`, ...v.resultsNotRead.map(line => el('div', 'small', line))));
      if (v.location) {
        const stopBtns = [];
        if (v.stopIndex > 0) stopBtns.push(localBtn('Previous stop', 'line', 'wt|prevStop', 'Previous explanation stop', () => postWt('answerStep', { delta: -1 })));
        if (v.stopIndex + 1 < v.stopTotal) stopBtns.push(localBtn('Next stop', 'main', 'wt|nextStop', 'Next explanation stop', () => postWt('answerStep', { delta: 1 })));
        stopBtns.push(localBtn(v.stopIndex + 1 === v.stopTotal ? 'Finish' : 'End tour', 'line', 'wt|finish', 'End walkthrough and return to review', () => postWt('resumeReview', { end: true })));
        cardBox.append(track('stops', el('div', 'bar'), ...stopBtns));
      }
      if (v.filesRead?.length) {
        const list = el('div', 'ex-reads');
        v.filesRead.forEach((label, i) => list.append(localBtn(label, 'link mono', `wt|read|${i}`, 'Open this file at these lines', () => postWt('openRead', { index: i }))));
        cardBox.append(details('wt|filesRead', `Files read (${v.filesRead.length})`, list));
      }
      const overview = v.location && v.sections?.length ? details('wt|overview', 'Full explanation and example') : cardBox;
      if (overview !== cardBox) cardBox.append(overview);
      addSections(overview, (v.sections || []).slice(0, 1));
      renderDiagram(overview, null, { ...v, steps: null }); // the steps are listed below, not drawn twice
      addDryRun(overview, v.steps);
      addSections(overview, (v.sections || []).slice(1));
      if (v.quiz?.length) addQuiz(overview, v, 'askQuiz');
      if (v.scopePreview) {
        const sp = v.scopePreview;
        const pbox = el('div', 'ex-status');
        pbox.append(
          el('div', 'small', `Destination: ${sp.destination}${sp.model ? ` (${sp.model})` : ''}`),
          el('div', 'small dim', `${sp.fileCount} files · ${sp.evidenceCount} excerpts · ${sp.bytes} bytes${sp.redactions ? ` · ${sp.redactions} redacted` : ''}`),
        );
        pbox.append(track('scope', el('div', 'bar'),
          localBtn('AI providers', 'line', 'wt|authorize', 'Configure default AI provider and fallback chain', () => switchPane('ai')),
          localBtn(v.configured ? 'Send once' : 'Set up endpoint', 'main', 'wt|generate', 'Send this approved packet to your configured OpenAI-compatible endpoint', () => v.configured ? postWt('generate') : switchPane('ai')),
          localBtn('Copy request', 'line', 'wt|copyRequest', 'Copy request JSON for manual paste', () => postWt('copyRequest')),
        ));
        cardBox.append(v.offer ? details('wt|otherWays', 'Other ways to answer this', pbox) : pbox);
      }
      if ((v.canRetry || w.status === 'error') && w.status !== 'waiting') {
        cardBox.append(track('retry', el('div', 'bar'), localBtn('Ask again', v.scopePreview ? 'line' : 'main', 'wt|retry', 'Ask this question again', () => postWt('retry'))));
      }
      if (v.followUps && v.followUps.length) {
        const more = section('Ask next');
        for (const q of v.followUps) {
          const b = localBtn('', 'idea', `wt|next|${q}`, '', () => { inp.value = ui.askDraft = q; postAsk({ question: q, cid: v.cid }); });
          b.append(rich('span', '', q));
          more.append(trail(b, 'next'));
        }
        cardBox.append(more);
      }
      if (v.trace) {
        const tr = renderTrace({ el, btn: localBtn, busy: () => ui.redrawing }, v.trace, (act, extra) => postWt(act === 'next' || act === 'prev' || act === 'play' || act === 'pause' || act === 'reset' || act === 'reveal' ? act : 'frame', { ...extra, ...(act === 'viewMode' ? { viewMode: extra.mode } : {}) }));
        cardBox.append(tr.top);
        cardBox.append(track('trace', el('div', 'bar'),
          localBtn(w.questionsEnabled === false ? 'Show questions again' : 'Skip questions', 'line', 'wt|questions', 'Toggle prediction questions for this session', () => postWt('setQuestions', { enabled: w.questionsEnabled === false })),
          localBtn('Copy example JSON', 'line', 'wt|copyExample', 'Copy standalone example JSON', () => postWt('copyExample', { blockId: v.trace.blockId })),
        ));
      }
      for (const blk of v.blocks || []) {
        if (blk.type === 'route') cardBox.append(renderRoute({ el, btn: localBtn }, blk, n => postWt('mapFocus', { nodeId: n.id })).top);
        else if (blk.type === 'record') cardBox.append(renderRecord({ el, btn: localBtn }, blk).top);
        else if (blk.type === 'cases') cardBox.append(renderCases({ el, btn: localBtn }, blk).top);
        else if (blk.type === 'threshold') {
          const tkey = `wt|${blk.id || 'thr'}`;
          if (!ui.exp.has(tkey)) ui.exp.set(tkey, { draft: String(blk.input), value: blk.input, committed: blk.input, touched: false });
          cardBox.append(renderThreshold({ el, btn: localBtn, busy: () => ui.redrawing }, blk, ui.exp.get(tkey), tkey).top);
        }
      }
      if (v.numericInput !== undefined || ui.numDraft) {
        const nLbl = el('label', 'small', 'Value'); nLbl.setAttribute('for', 'ar-wt-num');
        const nInp = el('input', 'amt'); nInp.id = 'ar-wt-num'; nInp.type = 'text';
        nInp.value = ui.numDraft || String(v.numericInput ?? '');
        nInp.dataset.key = 'wt|numeric';
        nInp.oninput = () => {
          ui.numDraft = nInp.value;
          sendPresentation({ selectionStart: nInp.selectionStart, selectionEnd: nInp.selectionEnd, controlId: 'wt|numeric' });
        };
        numInput = nInp;
        cardBox.append(nLbl, nInp);
      }
      if (w.status === 'waiting') cardBox.append(localBtn('Cancel', 'line', 'wt|cancel', 'Cancel pending request', () => postWt('cancel')));
      box.append(cardBox);
    } else if (w && w.status === 'waiting') {
      cardBox = el('section', 'answer');
      cardBox.append(el('div', 'by', 'Reading the code…'), skeleton('Waiting for the explanation'), localBtn('Cancel', 'line', 'wt|cancel', 'Cancel pending request', () => postWt('cancel')));
      box.append(cardBox);
    } else {
      const ideas = el('section', 'ideas');
      ideas.append(el('div', 'clabel', 'Start with'));
      const current = ui.last?.card || ui.last?.preview;
      const idea = (text, key, fn) => ideas.append(trail(localBtn(text, 'idea', `wt|${key}`, '', fn), 'next'));
      if (current) idea(`Explain ${current.symbol || current.label}`, 'current', () => postAsk({ cid: current.cid, question: 'Walk me through this change with an example.' }));
      if (ui.format === 'story' && w?.attachments?.length > 1) idea('What changed between these runs, and why?', 'runs', () => { inp.value = ui.askDraft = 'What changed between these runs, and why?'; submit(); });
      for (const question of [current ? 'What else do these changes affect?' : '', 'Where does the application start?', 'How are errors handled?'].filter(Boolean)) {
        idea(question, question, () => { inp.value = ui.askDraft = question; submit(); });
      }
      box.append(ideas);
    }

    if (w?.saved?.length) {
      const list = el('div', 'ex-saved');
      for (const s of w.saved) {
        const row = el('div', 'ex-story');
        row.append(
          localBtn(s.title, 'link', `wt|saved|${s.id}`, `Open this story again. You asked: ${s.question}`, () => postWt('openSaved', { id: s.id })),
          el('span', 'small dim', fmtTime(s.made)),
          localBtn('Delete', 'link small', `wt|unsave|${s.id}`, `Delete the story ${s.title}`, () => postWt('deleteSaved', { id: s.id })),
        );
        list.append(row);
      }
      box.append(details('wt|saved', `Saved stories (${w.saved.length})`, list));
    }

    const settings = el('div', 'bar');
    settings.append(
      localBtn('AI providers', 'line', 'wt|enableAI', 'Manage AI providers, OpenAI-compatible API, and fallback order', () => switchPane('ai')),
      localBtn('Import example', 'line', 'wt|importExample', 'Import a data-only example JSON', () => postWt('importExample')),
    );
    box.append(details('wt|settings', 'AI providers and examples', settings));

    ui.wtRows = rows;
    exploreEl.append(box);
    if (prevKey?.startsWith('quiz|')) document.getElementById(ae.id)?.focus({ preventScroll: true });
    else if (prevKey === 'wt|ask' && askInput) {
      askInput.focus({ preventScroll: true });
      if (sel && sel[0] !== null && askInput.setSelectionRange) askInput.setSelectionRange(sel[0], sel[1]);
    } else if (prevKey === 'wt|numeric' && numInput) {
      numInput.focus({ preventScroll: true });
      if (sel && sel[0] !== null && numInput.setSelectionRange) numInput.setSelectionRange(sel[0], sel[1]);
    } else if (inExplore && prevKey) {
      const exBtns = [...document.querySelectorAll('button')].filter(b => exploreEl.contains(b));
      const row = prevRow && rows.find(r => r.id === prevRow.id);
      const cardBtns = cardBox ? exBtns.filter(b => cardBox.contains(b)) : [];
      const again = exBtns.find(b => b.dataset.key === prevKey)
        || (row && row.btns[Math.min(prevIdx, row.btns.length - 1)])
        || cardBtns.find(b => /\bmain\b/.test(b.className))
        || cardBtns[0];
      if (again) again.focus({ preventScroll: true });
    }
  }

  function pick(label, key, value, options, onPick) {
    const wrap = el('label', 'ai-field'), box = el('select', '');
    wrap.append(el('span', 'small dim', label), box);
    box.dataset.key = key;
    for (const [id, text] of options) { const o = el('option', '', text); o.value = id; o.selected = id === value; box.append(o); }
    box.value = value;
    box.onchange = () => onPick(box.value);
    return wrap;
  }

  function voiceCard(v, checkRow, field) {
    const d = ui.aiDrafts.voice || (ui.aiDrafts.voice = { apiKey: '' });
    if (!d.touched) Object.assign(d, { engine: v.engine, localVoice: v.localVoice, model: v.model, voice: v.voice });
    const set = (k, value) => { d.touched = true; d[k] = value; };
    const card = el('section', `ai-card ai-voice${v.enabled ? ' on' : ''}`);
    card.setAttribute('aria-label', 'Walkthrough voice');
    const form = el('div', 'ai-form');
    form.append(
      checkRow('ai|voice|enabled', 'Read walkthroughs aloud', v.enabled, on => postAi('setVoice', { name: 'enabled', on })),
      checkRow('ai|voice|autoplay', 'Go to the next stop when one has been read', v.autoplay, on => postAi('setVoice', { name: 'autoplay', on }), !v.enabled),
      pick('Speed', 'ai|voice|speed', String(v.speed), [...new Set([...v.speeds, v.speed])].sort((a, b) => a - b).map(x => [String(x), `${x}x`]), x => postAi('setVoiceSpeed', { speed: Number(x) })),
      pick('Voice from', 'ai|voice|engine', d.engine, [['local', 'This computer (private)'], ['openrouter', 'OpenRouter (online)']], x => { set('engine', x); d.error = ''; renderAi(); }),
    );
    if (d.engine === 'openrouter') {
      form.append(
        el('p', 'small dim', 'Each stop\u2019s explanation is sent to OpenRouter, with known secrets removed.'),
        field(v.hasKey ? 'OpenRouter API key (saved in SecretStorage)' : 'OpenRouter API key (stored in SecretStorage)', 'ai|voice|key', d.apiKey, v.hasKey ? 'Leave blank to keep saved key' : 'sk-or-\u2026', x => { set('apiKey', x); }, 'password'),
      );
      if (!v.models && !ui.voiceModelsAsked) { ui.voiceModelsAsked = true; postAi('loadVoiceModels'); }
      const model = (v.models || []).find(m => m.id === d.model);
      if (v.models?.length) {
        const ids = v.models.map(m => [m.id, m.id]);
        if (!model) ids.unshift([d.model, d.model ? `${d.model} (not listed)` : 'Choose a model']);
        // Each model has voices of its own, so a new model starts with its first one.
        form.append(pick('Model', 'ai|voice|model', d.model, ids, x => { set('model', x); set('voice', v.models.find(m => m.id === x)?.voices[0] || ''); renderAi(); }));
      } else form.append(field('Model', 'ai|voice|model', d.model, 'Blank uses the default', x => set('model', x)));
      if (model?.voices.length) {
        const names = model.voices.map(x => [x, x]);
        if (!model.voices.includes(d.voice)) names.unshift([d.voice, d.voice ? `${d.voice} (not a voice of this model)` : 'Choose a voice']);
        form.append(pick('Voice', 'ai|voice|voice', d.voice, names, x => set('voice', x)));
      } else form.append(field('Voice name (some models need none)', 'ai|voice|voice', d.voice, '', x => set('voice', x)));
    } else if (v.localVoices?.length) {
      const names = v.localVoices.map(x => [x.name, `${x.name} \u00b7 ${x.lang}`]);
      if (d.localVoice && !v.localVoices.some(x => x.name === d.localVoice)) names.unshift([d.localVoice, `${d.localVoice} (not installed)`]);
      form.append(pick('Voice', 'ai|voice|local', d.localVoice, [['', 'System default'], ...names], x => set('localVoice', x)));
    } else form.append(field('Voice name (optional)', 'ai|voice|local', d.localVoice, 'System default', x => set('localVoice', x)));

    if (d.error) { const e = el('div', 'small ai-test no', d.error); e.setAttribute('role', 'alert'); form.append(e); }
    const send = action => () => {
      if (d.engine === 'openrouter' && !v.hasKey && !d.apiKey.trim()) { d.error = 'Enter an OpenRouter API key first.'; renderAi(); return; }
      const payload = { engine: d.engine, localVoice: d.localVoice, model: d.model, voice: d.voice, apiKey: d.apiKey };
      Object.assign(d, { apiKey: '', touched: false, error: '' });
      postAi(action, payload);
    };
    const bar = el('div', 'bar');
    bar.append(
      localBtn('Save', 'main small', 'ai|voice|save', 'Save voice settings', send('saveVoice')),
      v.playing
        ? localBtn('Stop', 'line small', 'ai|voice|play', 'Stop the sample', () => postAi('stopVoice'))
        : localBtn('Save and play sample', 'line small', 'ai|voice|play', 'Save these settings and hear one sentence', send('playVoice')),
    );
    if (v.hasKey && d.engine === 'openrouter') bar.append(localBtn('Clear key', 'line small', 'ai|voice|clearKey', 'Remove the saved OpenRouter key and use this computer\u2019s voice', () => { d.touched = false; postAi('clearVoiceKey'); }));
    form.append(bar);
    card.append(el('strong', '', 'Walkthrough voice'), form);
    return card;
  }

  function picturesCard(v, checkRow, field) {
    const d = ui.aiDrafts.images || (ui.aiDrafts.images = { apiKey: '' });
    if (!d.touched) Object.assign(d, { enabled: v.enabled, model: v.model, style: v.style, perStory: v.perStory });
    const set = (k, value) => { d.touched = true; d[k] = value; };

    const card = el('section', `ai-card ai-voice${v.enabled ? ' on' : ''}`);
    card.setAttribute('aria-label', 'Story pictures');
    const form = el('div', 'ai-form');
    form.append(checkRow('ai|images|enabled', 'Let stories paint diagrams and find pictures', d.enabled, on => { set('enabled', on); d.error = ''; renderAi(); }));
    if (d.enabled) {
      form.append(
        el('p', 'small dim', 'OpenRouter paints diagrams of your project and chooses pictures of everyday things from Openverse. It gets names from your code and the pictures to choose from; Openverse gets a few search words. Known secrets are removed. This costs credits, about 50 cents at most for one story.'),
        field(v.hasKey ? 'OpenRouter API key (saved in SecretStorage, shared with the voice)' : 'OpenRouter API key (stored in SecretStorage, shared with the voice)', 'ai|images|key', d.apiKey, v.hasKey ? 'Leave blank to keep saved key' : 'sk-or-\u2026', x => { set('apiKey', x); }, 'password'),
      );
      if (!v.models && !ui.imageModelsAsked) { ui.imageModelsAsked = true; postAi('loadImageModels'); }
      const models = (v.models || []).filter(m => !m.id.endsWith(':batch'));
      const model = models.find(m => m.id === d.model);
      if (models.length) {
        const ids = models.map(m => [m.id, m.id]);
        if (!model) ids.unshift([d.model, d.model ? `${d.model} (not listed)` : 'Choose a model']);
        form.append(pick('Model', 'ai|images|model', d.model, ids, x => { set('model', x); renderAi(); }));
      } else form.append(field('Model', 'ai|images|model', d.model, 'Blank uses the default', x => set('model', x)));
      form.append(
        pick('Style', 'ai|images|style', d.style, v.styles.map(x => [x.id, x.label]), x => set('style', x)),
        pick('Most diagrams in one story', 'ai|images|perStory', String(d.perStory), [1, 2, 3, 4, 5, 6, 7, 8].map(n => [String(n), String(n)]), x => set('perStory', Number(x))),
      );
    }

    if (d.error) { const e = el('div', 'small ai-test no', d.error); e.setAttribute('role', 'alert'); form.append(e); }
    const bar = el('div', 'bar');
    bar.append(localBtn('Save', 'main small', 'ai|images|save', 'Save picture settings', () => {
      if (d.enabled && !v.hasKey && !d.apiKey.trim()) { d.error = 'Enter an OpenRouter API key first.'; renderAi(); return; }
      const payload = { enabled: d.enabled, model: d.model, style: d.style, perStory: d.perStory, apiKey: d.enabled ? d.apiKey : '' };
      Object.assign(d, { apiKey: '', touched: false, error: '' });
      postAi('saveImages', payload);
    }));
    if (v.hasKey) bar.append(localBtn('Clear key', 'line small', 'ai|images|clearKey', 'Remove the saved OpenRouter key, which the voice uses too', () => { d.touched = false; postAi('clearVoiceKey'); }));
    form.append(bar);

    // A draft of its own, so typing an email does not count as editing the settings above.
    const more = ui.aiDrafts.searches || (ui.aiDrafts.searches = { email: '', error: '' });
    if (v.hasSearchKey) {
      more.email = more.error = '';
      form.append(
        el('p', 'small dim', 'Registered with Openverse for more searches. If you have not yet, click the link in the email they sent.'),
        localBtn('Remove Openverse key', 'line small', 'ai|images|removeSearches', 'Remove the saved Openverse key from this computer', () => postAi('removeSearchKey')),
      );
    } else if (v.enabled) {
      form.append(
        el('p', 'small dim', 'Your email goes to Openverse, and they send you a link to click. Until you click it, the daily limit is small.'),
        field('Email for more searches', 'ai|images|email', more.email, 'you@example.com', x => { more.email = x; }),
        localBtn('Get more searches', 'line small', 'ai|images|getSearches', 'Register with Openverse for more searches each day', () => {
          const email = more.email.trim();
          more.error = email ? '' : 'Enter an email address.';
          if (email) postAi('getSearches', { email }); else renderAi();
        }),
      );
      const text = more.error || v.searchError;
      if (text) { const e = el('div', 'small ai-test no', text); e.setAttribute('role', 'alert'); form.append(e); }
    }
    form.append(checkRow('ai|images|sounds', 'Play short sounds while a story is read aloud', v.sounds, on => postAi('setSounds', { on })));
    card.append(el('strong', '', 'Story pictures'), form);
    return card;
  }

  function renderAi() {
    ensureMount();
    const ae = document.activeElement, prevKey = ae && ae.dataset && ae.dataset.key;
    const sel = (ae && ae.tagName === 'INPUT' && ae.type !== 'checkbox' && ae.selectionStart != null) ? [ae.selectionStart, ae.selectionEnd] : null;
    ui.open = new Set([...document.querySelectorAll('details[open]')].map(d => d.dataset.key));
    aiEl.replaceChildren();

    const s = ui.ai;
    const box = el('div', 'ai-box');
    const head = el('div', 'row');
    head.append(
      el('h3', 'grow', 'AI providers'),
      localBtn('Refresh', 'line small', 'ai|refresh', 'Re-detect installed CLIs and editor models', () => postAi('refresh')),
    );
    box.append(head);

    if (!s) {
      box.append(el('p', 'small dim', 'Checking installed tools and saved connections…'));
      aiEl.append(box);
      return;
    }

    const enabledLabels = (s.providers || []).filter(p => (s.chain || []).includes(p.id)).map(p => p.label);
    const chainText = enabledLabels.length
      ? (s.fallback ? `Order: ${enabledLabels.join(' → ')}` : `Default: ${enabledLabels[0]} (fallback off)`)
      : 'No provider enabled — local explanations only.';
    box.append(el('p', 'small dim ai-summary', chainText));

    if (!s.trusted) {
      box.append(el('div', 'ex-status stale ai-warn', 'Trust this workspace to enable or test AI providers.'));
    }
    if (s.notice) {
      const nt = el('div', 'ex-status ai-notice', s.notice);
      nt.setAttribute('role', 'status');
      box.append(nt);
    }

    const toggles = el('div', 'ai-toggles');
    const checkRow = (key, label, checked, onChange, disabled) => {
      const lbl = el('label', 'ai-check');
      const inp = el('input', '');
      inp.type = 'checkbox';
      inp.checked = !!checked;
      inp.disabled = !!disabled;
      inp.dataset.key = key;
      inp.onchange = () => onChange(!!inp.checked);
      lbl.append(inp, el('span', '', label));
      return lbl;
    };
    const curSize = Math.min(20, Math.max(11, Math.round(Number(s.fontSize ?? ui.fontSize) || 14)));
    const sizeRow = el('div', 'ai-size');
    const dec = localBtn('−', 'line icon', 'ai|fontDec', 'Decrease text size', () => postAi('setFontSize', { fontSize: Math.max(11, curSize - 1) }));
    dec.disabled = curSize <= 11;
    const inc = localBtn('+', 'line icon', 'ai|fontInc', 'Increase text size', () => postAi('setFontSize', { fontSize: Math.min(20, curSize + 1) }));
    inc.disabled = curSize >= 20;
    sizeRow.append(
      el('span', 'small grow', 'Text size'),
      dec,
      el('span', 'mono ai-size-val', `${curSize} px`),
      inc,
    );
    if (curSize !== 14) sizeRow.append(localBtn('Reset', 'link small', 'ai|fontReset', 'Reset text size to 14 px', () => postAi('setFontSize', { fontSize: 14 })));
    toggles.append(
      checkRow('ai|autoExplain', 'Automatic explanations', s.autoExplain !== false, on => postAi('setAutoExplain', { enabled: on })),
      checkRow('ai|fallback', 'Fall back to next enabled provider on error', s.fallback !== false, on => postAi('setFallback', { enabled: on })),
      sizeRow,
    );
    box.append(toggles);

    const why = el('section', 'ai-why');
    why.append(
      el('div', 'clabel', 'Why, from your agent'),
      el('p', 'small dim', 'Your agent can note why it made each edit, and the card shows it. The note stays on this machine.'),
      localBtn('Copy instructions for your agent', 'line', 'ai|copyWhy', '', () => api.postMessage({ type: 'copyWhyInstructions' })),
    );
    box.append(why);

    const field = (label, key, value, placeholder, onInput, type = 'text') => {
      const wrap = el('label', 'ai-field');
      wrap.append(el('span', 'small dim', label));
      const inp = el('input', '');
      inp.type = type;
      inp.value = value;
      inp.placeholder = placeholder || '';
      inp.dataset.key = key;
      inp.oninput = () => onInput(inp.value);
      wrap.append(inp);
      return wrap;
    };

    if (s.voice) box.append(voiceCard(s.voice, checkRow, field));
    if (s.images) box.append(picturesCard(s.images, checkRow, field));

    const list = el('div', 'ai-list');
    const providers = s.providers || [];
    providers.forEach((p, idx) => {
      const card = el('section', `ai-card${p.enabled ? ' on' : ''}`);
      card.setAttribute('aria-label', p.label);

      const top = el('div', 'ai-head');
      const rank = el('span', 'ai-rank mono', idx === 0 ? '#1 Default' : `#${idx + 1} Fallback`);
      const name = el('strong', 'grow', p.label);
      const dotCls = p.available && p.enabled ? 'ok' : (p.available || p.installed ? 'warn' : 'off');
      const badge = el('span', `tag ai-status ${dotCls}`, p.statusText || (p.enabled ? 'Enabled' : 'Off'));
      top.append(rank, name, badge);
      card.append(top);

      card.append(el('div', 'small dim ai-iso', p.isolation || ''));
      if (p.detectedPath) card.append(el('div', 'small dim mono ai-path', p.detectedPath));
      if (p.kind === 'http' && p.endpoint) card.append(el('div', 'small dim mono ai-path', `${p.model || 'No model'} · ${p.endpoint}`));

      const acts = el('div', 'bar ai-acts');
      acts.append(
        checkRow(`ai|enable|${p.id}`, 'Enabled', p.enabled, on => postAi('setEnabled', { id: p.id, enabled: on })),
      );
      if (idx > 0) acts.append(localBtn('Make default', 'line small', `ai|default|${p.id}`, `Make ${p.label} the default provider`, () => postAi('setDefault', { id: p.id })));
      const up = localBtn('↑', 'icon', `ai|up|${p.id}`, `Move ${p.label} earlier in fallback order`, () => postAi('move', { id: p.id, delta: -1 }));
      up.disabled = idx === 0;
      const down = localBtn('↓', 'icon', `ai|down|${p.id}`, `Move ${p.label} later in fallback order`, () => postAi('move', { id: p.id, delta: 1 }));
      down.disabled = idx === providers.length - 1;
      const testBtn = localBtn(p.test?.status === 'testing' ? 'Testing…' : 'Test', 'line small', `ai|test|${p.id}`, `Run a small synthetic connection check for ${p.label}`, () => postAi('testProvider', { id: p.id }));
      testBtn.disabled = !s.trusted || p.test?.status === 'testing';
      acts.append(up, down, testBtn);
      card.append(acts);

      if (p.test) {
        const cls = p.test.status === 'ok' ? 'ok' : (p.test.status === 'error' ? 'no' : 'dim');
        const msg = p.test.status === 'testing'
          ? 'Checking connection (no project code sent)…'
          : (p.test.status === 'ok'
            ? `Connected${p.test.detail ? ` · ${p.test.detail}` : ''}${p.test.latencyMs != null ? ` · ${(p.test.latencyMs / 1000).toFixed(1)}s` : ''}`
            : `Failed: ${p.test.error || 'unknown error'}`);
        const tr = el('div', `small ai-test ${cls}`, msg);
        tr.setAttribute('role', 'status');
        card.append(tr);
      }

      const form = el('div', 'ai-form');
      if (p.kind === 'http') {
        const d = ui.aiDrafts.openai || (ui.aiDrafts.openai = { endpoint: p.endpoint || '', model: p.model || '', apiKey: '', authorizeWorkspace: !!p.authorized });
        if (!d.touched) { d.endpoint = p.endpoint || ''; d.model = p.model || ''; d.authorizeWorkspace = !!p.authorized; }
        const presets = el('div', 'bar ai-presets');
        for (const pr of p.presets || []) {
          presets.append(localBtn(pr.label, 'chip', `ai|preset|${pr.id}`, `Fill ${pr.label} URL and default model`, () => {
            d.touched = true;
            d.endpoint = pr.endpoint;
            d.model = pr.model;
            renderAi();
          }));
        }
        form.append(presets);
        form.append(
          field('Endpoint URL', 'ai|openai|endpoint', d.endpoint, 'HTTPS or loopback chat completions URL', v => { d.touched = true; d.endpoint = v; }),
          field('Model ID', 'ai|openai|model', d.model, 'gpt-4o-mini', v => { d.touched = true; d.model = v; }),
          field(p.hasKey ? 'API key (saved in SecretStorage)' : 'API key (optional, stored in SecretStorage)', 'ai|openai|key', d.apiKey, p.hasKey ? 'Leave blank to keep saved key' : 'sk-…', v => { d.apiKey = v; }, 'password'),
          checkRow('ai|openai|auth', `Authorize for ${s.workspaceName || 'this workspace'}`, d.authorizeWorkspace, on => { d.touched = true; d.authorizeWorkspace = on; }),
        );
        const fbar = el('div', 'bar');
        fbar.append(
          localBtn('Save connection', 'main small', 'ai|saveOpenAi', 'Save OpenAI-compatible endpoint settings', () => {
            const payload = { endpoint: d.endpoint, model: d.model, apiKey: d.apiKey, authorizeWorkspace: d.authorizeWorkspace };
            d.apiKey = '';
            d.touched = false;
            postAi('saveOpenAi', payload);
          }),
        );
        if (p.hasKey) fbar.append(localBtn('Clear key', 'line small', 'ai|clearOpenAiKey', 'Remove saved API key from SecretStorage', () => postAi('clearOpenAiKey')));
        if (p.configured) fbar.append(localBtn(p.authorized ? 'Revoke workspace' : 'Authorize workspace', 'line small', 'ai|authOpenAi', 'Toggle workspace permission for this endpoint', () => postAi('authorizeOpenAi')));
        form.append(fbar);
      } else if (p.kind === 'cli') {
        const d = ui.aiDrafts[p.id] || (ui.aiDrafts[p.id] = { model: p.model || '', binaryPath: p.binaryPath || '' });
        if (!d.touched) { d.model = p.model || ''; d.binaryPath = p.binaryPath || ''; }
        const modelPh = p.defaultModel ? `${p.defaultModel} / ${p.deepModel || p.defaultModel} (default)` : 'CLI default model';
        form.append(
          field('Model override (optional)', `ai|${p.id}|model`, d.model, modelPh, v => { d.touched = true; d.model = v; }),
          field('Binary path override (optional)', `ai|${p.id}|binary`, d.binaryPath, p.detectedPath || 'Auto-detect on PATH', v => { d.touched = true; d.binaryPath = v; }),
          localBtn('Save', 'main small', `ai|save|${p.id}`, `Save ${p.label} settings`, () => {
            const payload = { id: p.id, model: d.model, binaryPath: d.binaryPath };
            d.touched = false;
            postAi('saveProvider', payload);
          }),
        );
      } else {
        const d = ui.aiDrafts.editor || (ui.aiDrafts.editor = { model: p.model || '' });
        if (!d.touched) d.model = p.model || '';
        if (p.editorModels?.length) {
          form.append(el('div', 'small dim mono', `Models: ${p.editorModels.map(m => `${m.name || m.id}${m.allowed ? '' : ' (prompt)'}`).join(', ')}`));
        }
        form.append(
          field('Preferred model filter (optional)', 'ai|editor|model', d.model, 'First permitted model', v => { d.touched = true; d.model = v; }),
          localBtn('Save', 'main small', 'ai|save|editor', 'Save editor model filter', () => {
            const payload = { id: 'editor', model: d.model };
            d.touched = false;
            postAi('saveProvider', payload);
          }),
        );
      }
      card.append(details(`ai|cfg|${p.id}`, p.kind === 'http' && !p.configured ? 'Configure endpoint' : 'Configure', form));
      list.append(card);
    });
    box.append(list);

    aiEl.append(box);
    if (prevKey) {
      const again = [...document.querySelectorAll('button'), ...document.querySelectorAll('input'), ...document.querySelectorAll('select')].find(n => n.dataset && n.dataset.key === prevKey);
      if (again) {
        again.focus({ preventScroll: true });
        if (sel && again.setSelectionRange) again.setSelectionRange(sel[0], sel[1]);
      }
    }
  }

  function applyWalkthrough(d) {
    if (!d) return;
    if (d.viewInstanceId) ui.viewInstanceId = d.viewInstanceId;
    const sameSession = d.sessionId && d.sessionId === ui.wtSessionId;
    if (sameSession && typeof d.revision === 'number' && d.revision < ui.wtRevision) return;
    const restored = !sameSession && d.presentation;
    ui.wtSessionId = d.sessionId || '';
    ui.wtRevision = typeof d.revision === 'number' ? d.revision : 0;
    ui.wt = d;
    if (d.status !== 'waiting') ui.sending = null;
    ensureMount();
    if (restored) {
      if (typeof d.presentation.questionDraft === 'string') ui.askDraft = d.presentation.questionDraft;
      if (typeof d.presentation.numericDraft === 'string') ui.numDraft = d.presentation.numericDraft;
      if (typeof d.presentation.draftSeq === 'number') ui.draftSeq = Math.max(ui.draftSeq, d.presentation.draftSeq);
    }
    const wantExplore = d.mode === 'explore' || d.mode === 'tour' || d.mode === 'change';
    if (wantExplore || ui.pane === 'explore') ui.pane = wantExplore ? 'explore' : 'inbox'; // a late message must not pull the reader out of Insights or AI
    syncTabs();
    if (wantExplore) {
      ui.requested = null;
      renderExplore(d);
      if (restored && d.presentation) {
        if (d.presentation.controlId === 'wt|numeric' && numInput && numInput.setSelectionRange && d.presentation.selectionStart != null) {
          numInput.focus({ preventScroll: true });
          numInput.setSelectionRange(d.presentation.selectionStart, d.presentation.selectionEnd ?? d.presentation.selectionStart);
        } else if (askInput && askInput.setSelectionRange && d.presentation.selectionStart != null) {
          askInput.setSelectionRange(d.presentation.selectionStart, d.presentation.selectionEnd ?? d.presentation.selectionStart);
        }
        if (typeof window.scrollTo === 'function' && d.presentation.scrollAnchor > 0) window.scrollTo(0, d.presentation.scrollAnchor);
      }
    } else {
      requestExplanation();
      exploreEl.replaceChildren();
      if (d.ended) ui.askDraft = ui.numDraft = ui.askHint = ''; // clear drafts only when the walkthrough actually ended
    }
  }
  function draw(s) {
    if (!s) return;
    ui.last = s;
    ensureMount();
    syncTabs();
    if (ui.idFilter) { // ids of changes that are gone are dropped; with none left the filter goes too
      const live = new Set();
      for (const g of s.groups || []) for (const f of g.files) for (const h of f.hunks || []) live.add(h.cid);
      for (const id of ui.idFilter.ids) if (!live.has(id)) ui.idFilter.ids.delete(id);
      if (!ui.idFilter.ids.size) ui.idFilter = null;
    }
    const ae = document.activeElement, prevFocus = ae && ae.dataset && ae.dataset.key;
    const inExploreFocus = ui.pane === 'explore' && ae && (prevFocus && prevFocus.startsWith('wt|'));
    const wasSearch = !inExploreFocus && prevFocus === 'local|search', wasAmount = !inExploreFocus && prevFocus === 'local|amount';
    const sel = wasSearch || wasAmount ? [ae.selectionStart, ae.selectionEnd] : null; // both ends: a selected stretch must survive
    const prevExp = ae && ae.dataset ? ae.dataset.exp : null; // which change's field or picture had the focus
    const scrollY = ui.pane === 'inbox' && typeof window.scrollY === 'number' ? window.scrollY : ui.scrollByPane.inbox;
    const open = ui.open = new Set([...document.querySelectorAll('details[open]')].map(d => d.dataset.key));
    ui.amount = null; ui.revealNode = null;

    ui.redrawing = true; // removing the focused field may fire its blur, which is not the reader leaving it
    inboxEl.replaceChildren();
    ui.redrawing = false;
    tip.hide();
    const { allFiles, filtered, nav, sections } = buildSections(s, ui, cell, fmtTime, plural, PAGE);
    const files = allFiles.length;
    const stats = s.stats || { accepted: s.decided || 0, rejected: 0 };
    const guide = s.guide || {};
    ui.display = null;
    const card = shownCard(s);
    if (!s.autoExplain || (!card && !s.preview)) {
      ui.requested = null;
      ui.answer = null;
      ui.quiz = null;
    }
    if (card && ui.acted && ui.acted !== `${card.cid}|${card.at}`) { ui.acted = ''; ui.holdUntil = Date.now() + 400; }
    const top = el('div', 'top');

    if (s.writing) {
      const live = el('div', 'live');
      live.append(el('span', '', `Agent writing: ${plural(files, 'file')} pending`), el('span', 'dim small', 'Updating live'));
      top.append(live);
    }

    if (files) {
      const t = s.totals || {};
      const totalAdd = t.added !== undefined ? t.added : allFiles.reduce((a, f) => a + (f.added || 0), 0);
      const totalDel = t.removed !== undefined ? t.removed : allFiles.reduce((a, f) => a + (f.removed || 0), 0);
      const r = el('div', 'row totals');
      r.append(
        el('span', 'grow', `${plural(t.files !== undefined ? t.files : files, 'file')} · ${plural(t.changes !== undefined ? t.changes : s.total, 'change')}`),
        el('span', 'add', `+${totalAdd}`),
        el('span', 'del', `−${totalDel}`),
      );

      const ground = el('div', 'ground');
      ground.setAttribute('role', 'progressbar');
      ground.setAttribute('aria-label', 'Changes decided');
      ground.setAttribute('aria-valuemin', '0');
      ground.setAttribute('aria-valuenow', String(s.decided || 0));
      ground.setAttribute('aria-valuemax', String(s.total || 1));
      ground.setAttribute('aria-valuetext', `${s.decided || 0} of ${s.total || 0} decided`);
      for (const [cls, n] of [['seg-acc', stats.accepted], ['seg-rej', stats.rejected]]) {
        const part = el('div', cls);
        part.style.width = `${Math.min(100, (n || 0) / (s.total || 1) * 100)}%`;
        ground.append(part);
      }
      top.append(r, renderStrip(s, card), ground);
    }
    if (files || s.canUndo || s.canRedo) {
      const under = el('div', 'row under');
      under.append(el('span', 'grow mono', files ? `${s.decided || 0}/${s.total || 0} decided` : ''));
      if (s.canUndo) under.append(iconBtn('undo', 'icon', 'undo', '', s.lastUndoLabel ? `Undo: ${s.lastUndoLabel}` : 'Undo last decision (Ctrl+Alt+Z)'));
      if (s.canRedo) under.append(iconBtn('redo', 'icon', 'redo', '', s.lastRedoLabel ? `Redo: ${s.lastRedoLabel}` : 'Redo last undo (Ctrl+Alt+Shift+Z)'));
      top.append(under);
    }
    if (files || s.writing || s.canUndo || s.canRedo) ex().append(top);

    if (ui.rematch) renderRematch(); // started on purpose, so it stays when new changes arrive

    // Screen-reader announcement of the guided position (live region lives outside root)
    const announce = card && guide.active
      ? `Change ${card.position ? `${card.position.index + 1} of ${card.position.total}` : ''}: ${card.label || ''} ${card.symbol || ''}`.replace(/\s+/g, ' ').trim()
      : guide.active && guide.done ? 'Guided review finished' : !card && s.brief?.told ? `In short: ${s.brief.title}` : '';
    const lv = document.getElementById('ar-live');
    if (lv && lv !== root && ui.announced !== announce && ui.pane === 'inbox') { lv.textContent = announce; ui.announced = announce; }

    if (files) {
      const startBtn = () => lead(btn(guide.resume || (guide.active && !guide.done) ? 'Resume guided review' : 'Start guided review', 'main', 'guidedStart', '', 'Walk through every change one at a time, riskiest first'), 'play');
      const plain = !ui.query && !ui.idFilter && ui.filter === 'all' && !guide.active;
      if (s.brief && !card && plain) ex().append(renderBriefing(s.brief, s.autoExplain));
      if (s.brief && card && !guide.active) ex().append(lead(localBtn('In short', 'link small bf-back', 'local|toBrief', 'Back to the briefing', () => { ui.showCard = false; draw(ui.last); }), 'back'));
      if (!card && !s.brief) {
        const cta = el('div', 'cta');
        cta.append(
          startBtn(),
          localBtn('Browse', 'line', 'local|browse', 'Go to the file list', () => {
            ui.showCard = false; ui.hidePreview = true;
            draw(ui.last);
            const first = document.querySelector('.file .name, .grid .name');
            if (first) { first.focus(); if (first.scrollIntoView) first.scrollIntoView({ block: 'center' }); }
          }),
        );
        ex().append(cta);
      }
      if (card) ex().append(renderCard(card, !!guide.active));
      else if (s.preview && !ui.hidePreview && !ui.query && !ui.idFilter && ui.filter === 'all' && !guide.active) ex().append(renderPreview(s.preview));
      else if (guide.active && guide.done) {
        const done = el('div', 'card');
        done.append(el('div', '', 'Guided review finished — deferred and unresolved items are listed below'));
        const bar = el('div', 'bar');
        bar.append(btn('Exit guided review', 'line', 'guidedExit'));
        done.append(bar);
        ex().append(done);
      }

      const lh = el('div', 'listhead');
      lh.append(el('h2', '', 'Changes'));
      const right = el('div', 'bar');
      if (!card && ui.hidePreview && s.preview) right.append(localBtn('Show explanation', 'link small', 'local|showPreview', 'Show the change preview', () => { ui.hidePreview = false; draw(ui.last); }));
      const keysBtn = localBtn('?', 'icon', 'local|keys', 'Toggle keyboard shortcuts (?)', () => { ui.showKeys = !ui.showKeys; draw(ui.last); }, ui.showKeys);
      right.append(keysBtn);
      lh.append(right);
      ex().append(lh);
      if (!(guide.active && card)) renderOverview(s);

      const sw = el('div', 'search-wrap');
      const lbl = el('label', 'sr-only', 'Search files, symbols, changes');
      lbl.setAttribute('for', 'ar-search');
      const inp = el('input', 'search');
      inp.id = 'ar-search';
      inp.type = 'search';
      inp.placeholder = 'Search';
      inp.value = ui.query;
      inp.dataset.key = 'local|search';
      inp.oninput = () => { ui.query = inp.value; ui.kbdIndex = -1; ui.page = 0; draw(ui.last); };
      const field = el('div', 'field');
      field.append(lbl, inp, icon('find'));
      const views = el('div', 'seg');
      views.setAttribute('role', 'group');
      views.setAttribute('aria-label', 'View');
      for (const [name, label] of [['timeline', 'By time'], ['tree', 'By folder'], ['table', 'As a table']]) {
        const b = localBtn('', 'icon', `local|view|${name}`, label, () => { ui.view = name; ui.kbdIndex = -1; keep(); draw(ui.last); }, ui.view === name);
        b.append(icon(name));
        views.append(b);
      }
      sw.append(field, views);
      ex().append(sw);

      const riskCount = allFiles.filter(f => f.riskLevel || (f.flags && f.flags.length)).length;
      const testCount = allFiles.filter(f => f.category === 'test').length;
      const defCount = allFiles.filter(f => f.deferred).length;
      const chips = el('div', 'bar filters');
      for (const [key, name, n] of [['all', 'All', files], ['risk', 'Risks', riskCount], ['test', 'Tests', testCount], ['deferred', 'Deferred', defCount]]) {
        if (!n && ui.filter !== key) continue; // a filter that would show nothing is no choice
        chips.append(localBtn(`${name} ${n}`, ui.filter === key ? 'chip on' : 'chip', `filter|${key}`, `Filter: ${name} (${n})`, () => {
          ui.filter = key; ui.kbdIndex = -1; ui.page = 0; draw(ui.last);
        }, ui.filter === key));
      }
      if (ui.idFilter) chips.append(localBtn(`${ui.idFilter.label} ×`, 'chip on', 'local|idfilter', `Clear filter: ${ui.idFilter.label}`, () => { ui.idFilter = null; draw(ui.last); }));
      ex().append(chips);

      if (ui.showKeys) {
        const box = el('div', 'keys');
        ui.keysEl = box;
        const rows = [
          ['j / k', 'Move between files (previous / next change in guided review)'],
          ['1 / 2 / 3 / 4', 'Inbox, Ask walkthrough, Insights, AI'],
          ['Enter', 'Open inline diff'],
          ['Right / Left', 'Expand or collapse hunks'],
          ['a / x / n', 'Accept, Reject, Reject with note: the file picked with j / k, else the change shown'],
          ['w', 'Why? Show what the change does'],
          ['d', 'Defer for later'],
          ['b / Backspace', 'Back to the previous change'],
          ['Esc', 'Hide the guided review (Resume continues) or the change card'],
          ['u / r', 'Undo / Redo'],
          ['/', 'Search'],
          ['Alt+Enter', 'Accept hunk or selected lines in editor'],
          ['Alt+Shift+Enter', 'Reject hunk or selected lines in editor'],
        ];
        for (const [k, desc] of rows) box.append(el('kbd', '', k), el('span', 'dim', desc));
        ex().append(box);
      }
    }

    // Empty / Completion Recap states
    if (!files && !ui.rematch) {
      if (s.recap) renderRecap(s);
      else {
        const e = el('div', 'empty');
        e.append(
          mark('mark'),
          el('strong', '', s.tracking ? 'No agent changes' : 'Not tracking this folder'),
          el('div', 'dim', s.tracking ? 'New edits show up here as your agent writes them. You can explore the code while you wait.' : 'Open a project folder or adjust agentReview.onlyFolders to review changes.'),
        );
        const fuzzy = s.learning?.fuzzy || [], acts = el('div', 'bar');
        if (fuzzy.length) {
          e.append(el('p', 'wait', `While you wait: ${plural(questionsIn(fuzzy), 'question')} on code you accepted`));
          acts.append(rematchButton(fuzzy));
        }
        if (s.tracking) acts.append(localBtn('Ask walkthrough', 'line', 'local|emptyAsk', 'Ask about your code', () => switchPane('explore')));
        e.append(acts);
        ex().append(e);
      }
    } else if (files && !filtered.length) {
      const e = el('div', 'empty');
      e.append(el('strong', '', 'No matching files'), el('div', 'dim', 'Adjust your search or filter to see pending changes.'));
      e.append(localBtn('Clear filters', 'line', 'local|clearFilter', 'Reset search and filters', () => {
        ui.query = ''; ui.filter = 'all'; ui.idFilter = null; draw(ui.last);
      }));
      ex().append(e);
    }

    if (ui.view === 'table' && filtered.length) ex().append(renderTable(nav, filtered.length));
    let flatIdx = 0;
    for (const sec of sections) {
      const collapsed = ui.collapsedSecs.has(sec.title);
      const gh = el('div', 'ghead');
      const h2 = el('h2', '');
      const tg = localBtn('', 'gtoggle turn', `sec|${sec.title}`, `${collapsed ? 'Expand' : 'Collapse'} ${sec.title}`, () => {
        if (collapsed) ui.collapsedSecs.delete(sec.title); else ui.collapsedSecs.add(sec.title);
        draw(ui.last);
      });
      tg.append(icon('turn'), sec.title);
      tg.setAttribute('aria-expanded', String(!collapsed));
      if (sec.subtitle) tg.title = sec.subtitle;
      h2.append(tg);
      gh.append(h2);
      ex().append(gh);
      if (!collapsed) for (const f of sec.files) ex().append(renderFileRow(f, flatIdx++));
    }

    // Rejection Feedback Tray (for Claude Code / Antigravity)
    const notes = s.notes || [];
    if (notes.length) {
      const tray = el('div', 'card');
      const hdr = el('div', 'row');
      hdr.append(el('h3', 'grow', `Rejection feedback (${notes.length})`), btn('Clear', 'link small', 'clearNotes'));
      const ul = el('ul', 'small');
      for (const n of notes.slice(0, 10)) {
        const li = el('li', '');
        const loc = n.lineStart != null ? `:${n.lineStart + 1}` : '';
        li.append(el('span', 'mono', `${n.path}${loc}`), n.note ? ` - ${n.note} ` : ' ', btn('Remove', 'link small', 'removeNote', n.id, 'Remove note'));
        ul.append(li);
      }
      tray.append(hdr, ul, btn('Copy prompt for agent', 'main', 'copyFeedback', '', 'Copy structured Markdown feedback to paste into Claude Code or Antigravity'));
      ex().append(tray);
    }

    if (files) {
      const box = el('div', 'bar');
      box.append(
        btn('Jump to risk', 'line', 'nextRisk', '', 'Jump to the highest-priority flagged change (Ctrl+Alt+R)'),
        btn('Hide unchanged', 'line', 'collapse', '', 'Toggle collapsing unchanged code in diff editors'),
        btn('Inline / side by side', 'line', 'toggleSideBySide', '', 'Switch diff layout'),
        btn('All in one view', 'line', 'allInOne', '', 'Open multi-file diff'),
        btn('More actions', 'line', 'moreActions', 'more', 'Bulk decisions, copy summary, storage'),
      );
      const d = details('view', 'Diff view and more', box);
      d.className = 'drawers';
      ex().append(d);
    }

    const drawer = (key, title, items, make, footer) => {
      if (!items.length) return;
      const d = el('details'); d.dataset.key = key; d.open = open.has(key);
      const ul = el('ul', 'small'); for (const i of items) ul.append(make(i));
      d.append(el('summary', '', `${title} (${items.length})`), ul);
      if (footer) d.append(footer);
      ex().append(d);
    };

    const history = s.history || [];
    drawer('history', 'Decision history', history, h => {
      const li = el('li', '');
      const when = h.time ? ` · ${fmtTime(h.time)}` : '';
      li.append(`${h.label}${when} `, btn('Undo', 'link small', 'undo', h.id, `Undo: ${h.label}`, { batchId: h.id }));
      return li;
    });

    const notices = (s.notices || []).map(n => typeof n === 'string' ? { text: n } : n);
    drawer('notices', 'Changed but not in the review', notices, n => {
      const li = el('li', '', n.text + (n.canAdopt ? ' ' : ''));
      if (n.canAdopt && n.id) li.append(btn('Track from now', 'link small', 'adopt', n.id, 'Baseline this file now so future agent edits are reviewed'));
      return li;
    }, btn('Clear', 'line', 'dismiss'));

    drawer('ignored', 'Not reviewed, by your choice', s.ignored || [], f => {
      const li = el('li', '', f.name + ' ');
      li.append(btn('Review again', 'link small', 'unignore', f.id));
      return li;
    });

    // Another pane is open: its focus, selection and scroll are its own.
    if (ui.pane === 'insights') { api.postMessage({ type: 'map' }); renderInsights(); }
    if (ui.pane !== 'inbox') { ui.reveal = false; return; }

    // The next change of a guided review starts at its top; any other redraw stays where the reader was.
    const step = guide.active ? (card ? card.cid : 'done') : '', moved = step && step !== ui.step;
    ui.step = step;
    if (typeof window.scrollTo === 'function' && scrollY > 0) window.scrollTo(0, moved ? 0 : scrollY);

    if (wasSearch) {
      const sInp = document.getElementById && document.getElementById('ar-search');
      if (sInp) { sInp.focus({ preventScroll: true }); if (sel[0] !== null && sInp.setSelectionRange) sInp.setSelectionRange(sel[0], sel[1]); }
    } else if (wasAmount && ui.amount && ui.amount.dataset.exp === prevExp) { // only the same change's field: never pull focus into another change's
      ui.amount.focus({ preventScroll: true });
      if (sel[0] !== null && ui.amount.setSelectionRange) ui.amount.setSelectionRange(sel[0], sel[1]);
    } else if (ui.revealNode && prevFocus && ui.revealNode.dataset.key === prevFocus && ui.revealNode.dataset.exp === prevExp) {
      ui.revealNode.focus({ preventScroll: true }); // opening the editor redraws the page: the picture keeps the focus it was given
    } else if (prevFocus?.startsWith('quiz|') && document.getElementById(ae.id)) {
      document.getElementById(ae.id).focus({ preventScroll: true });
    } else if (prevFocus) {
      const btns = [...document.querySelectorAll('button'), ...document.querySelectorAll('input')];
      // After a card action the next card is what the reviewer works on: land on its Accept.
      const next = card && /^change(Accept|Reject|Note|Defer)\|/.test(prevFocus) && btns.find(b => b.dataset.key === `changeAccept|${card.cid}`);
      // When the focused button is gone, a guided review goes on at Next: never at a button that decides or leaves.
      const again = next || btns.find(b => b.dataset.key === prevFocus) || (card && guide.active && btns.find(b => b.dataset.key === 'guidedNext|')) || document.querySelector('.file .name, .grid .name');
      if (again) again.focus({ preventScroll: true });
    }
    // An explicit "Why?" lands on the picture, never on a button that decides.
    if (ui.reveal) {
      ui.reveal = false;
      if (ui.revealNode) { ui.revealNode.focus({ preventScroll: true }); if (ui.revealNode.scrollIntoView) ui.revealNode.scrollIntoView({ block: 'center' }); }
    }
  }

  // Keyboard flow mode inside sidebar. Explore isolates all keys from Inbox file/card handlers.
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', e => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'SELECT') return; // letters jump through its list
      if (e.repeat) { // a held key acts once; on a focused Accept, a held Enter would go on to accept the next change unread
        if (e.key === 'Enter' && tag === 'BUTTON') e.preventDefault();
        return;
      }
      if (e.target.dataset?.key?.startsWith('quiz|') || e.target.closest?.('.quiz')) return;
      if (ui.pane === 'explore') {
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          if (e.key === 'Escape' && e.target.dataset && e.target.dataset.key === 'wt|ask') {
            ui.askDraft = ''; e.target.value = ''; sendPresentation({ selectionStart: 0, selectionEnd: 0, controlId: 'wt|ask' });
          }
          return;
        }
        if (e.key === '1' || e.key === 'Escape') { e.preventDefault(); switchPane('inbox'); }
        else if (e.key === '3') switchPane('insights');
        else if (e.key === '4') switchPane('ai');
        return;
      }
      if (ui.pane === 'insights') {
        if (e.key === '1' || e.key === 'Escape') switchPane('inbox'); else if (e.key === '2') { e.preventDefault(); switchPane('explore'); } else if (e.key === '4') switchPane('ai');
        return; // nothing on this page decides anything
      }
      if (ui.pane === 'ai') {
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.key === '1' || e.key === 'Escape') switchPane('inbox');
        else if (e.key === '2') { e.preventDefault(); switchPane('explore'); }
        else if (e.key === '3') switchPane('insights');
        return; // nothing on this page decides anything
      }
      if (!ui.last) return;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.target.dataset && e.target.dataset.key === 'local|amount') return; // the amount field handles its own keys
        if (e.key === 'Escape') { ui.query = ''; e.target.blur(); draw(ui.last); }
        return;
      }
      if (e.key === '2') { e.preventDefault(); return switchPane('explore'); }
      if (e.key === '3') return switchPane('insights');
      if (e.key === '4') return switchPane('ai');
      const card = shownCard(ui.last), guided = !!(ui.last.guide && ui.last.guide.active);
      if (card && (guided || ui.kbdIndex < 0)) { // a file picked with j/k is what the keys act on
        const send = type => { e.preventDefault(); post({ type, cid: card.cid, at: card.at }); };
        switch (e.key) {
          case 'a': return send('changeAccept');
          case 'x': return send('changeReject');
          case 'n': return send('changeNote');
          case 'd': return send('changeDefer');
          case 'w': return send('visualizeChange');
          case 'b': case 'Backspace':
            if (card.canBack) { e.preventDefault(); api.postMessage({ type: 'back' }); }
            return;
          case 'Escape':
            if (guided) api.postMessage({ type: 'guidedExit' });
            else { ui.showCard = false; ui.hidePreview = true; draw(ui.last); }
            return;
          case 'j': case 'ArrowDown':
            if (guided) { e.preventDefault(); api.postMessage({ type: 'guidedNext' }); return; }
            break;
          case 'k': case 'ArrowUp':
            if (guided) { e.preventDefault(); api.postMessage({ type: 'guidedPrev' }); return; }
            break;
        }
      }
      const { nav } = buildSections(ui.last, ui, cell, fmtTime, plural, PAGE);
      const pick = i => {
        e.preventDefault();
        ui.kbdIndex = i;
        draw(ui.last);
        const row = document.querySelector('.kbd');
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
      };
      const sel = ui.kbdIndex >= 0 && ui.kbdIndex < nav.length ? nav[ui.kbdIndex] : null, cur = sel || nav[0];
      // The next file moves up into this row, so the row is let go: deciding again takes another j.
      const decide = type => { ui.resume = ui.kbdIndex; ui.kbdIndex = -1; api.postMessage({ type, id: sel.id }); };
      switch (e.key) {
        case '/': {
          e.preventDefault();
          const inp = document.getElementById('ar-search');
          if (inp) inp.focus();
          return;
        }
        case '?':
          ui.showKeys = !ui.showKeys; draw(ui.last);
          if (ui.showKeys && ui.keysEl) ui.keysEl.scrollIntoView({ block: 'center' });
          return;
        case 'Escape': if (ui.showKeys || sel) { ui.showKeys = false; ui.kbdIndex = -1; draw(ui.last); } return;
        case 'j': case 'ArrowDown':
          if (nav.length) { pick((ui.kbdIndex < 0 ? ui.resume : ui.kbdIndex + 1) % nav.length); ui.resume = 0; }
          return;
        case 'k': case 'ArrowUp':
          if (nav.length) pick(ui.kbdIndex <= 0 ? nav.length - 1 : ui.kbdIndex - 1);
          return;
        case 'ArrowRight':
          if (cur) { ui.expanded.add(cur.id); draw(ui.last); }
          return;
        case 'ArrowLeft':
          if (cur) { ui.expanded.delete(cur.id); draw(ui.last); }
          return;
        case 'Enter': if (sel && tag !== 'BUTTON' && tag !== 'SUMMARY') api.postMessage({ type: 'open', id: sel.id }); return;
        // A file is decided only after it was picked with j/k, never because it happens to be first.
        case 'a': if (sel) decide('accept'); return;
        case 'x': if (sel) decide('reject'); return;
        case 'n': if (sel) api.postMessage({ type: 'rejectNote', id: sel.id }); return;
        case 'w': if (sel) api.postMessage({ type: 'visualizeFile', id: sel.id }); return;
        case 'd': if (sel) api.postMessage({ type: 'defer', id: sel.id }); return;
        case 'u': api.postMessage({ type: 'undo' }); return;
        case 'r': api.postMessage({ type: 'redo' }); return;
      }
    });
  }

  window.addEventListener('message', e => {
    const d = e.data;
    if (d?.kind === 'explanation') {
      const key = JSON.stringify([d.cid, d.at]), shown = ui.display?.c.cid === d.cid && ui.display.c.at === d.at;
      // Kept also when search or a filter hides the card that asked: it is painted when the card returns.
      if (ui.last?.autoExplain && (shown || ui.requested === key)) {
        ui.answer = d;
        // The host may answer before this page asked (right after an approval): do not ask a second time.
        if (d.status === 'loading' || d.status === 'ready') ui.requested = key;
        if (shown) repaint();
      }
      return;
    }
    if (d?.kind === 'explanationReset') { // another provider: what is on screen is no longer its answer
      ui.answer = ui.quiz = ui.dry = ui.requested = null;
      if (ui.display) repaint();
      return;
    }
    if (d?.kind === 'fontSize') { applyFontSize(d.fontSize); if (ui.ai) ui.ai.fontSize = ui.fontSize; if (ui.pane === 'ai') renderAi(); return; }
    if (d?.kind === 'ai') { if (d.fontSize != null) applyFontSize(d.fontSize); ui.ai = d; if (ui.pane === 'ai') renderAi(); else if (ui.pane === 'explore' && (ui.scope === 'project' || ui.format === 'story')) renderExplore(ui.wt); return; }
    if (d?.kind === 'openPane') { if (['inbox', 'explore', 'insights', 'ai'].includes(d.pane)) switchPane(d.pane); return; }
    if (d && d.kind === 'walkthrough') { applyWalkthrough(d); return; }
    if (d && d.kind === 'map') { ui.map = d; if (ui.pane === 'insights') renderInsights(); return; }
    if (d && d.kind === 'focus') {
      if (!ui.last) return;
      if (d.card && d.card.cid !== ui.last.card?.cid) ui.kbdIndex = -1; // the reader moved on in the editor
      ui.showCard = !!d.card;
      ui.reveal = !!(d.reveal && d.card); // only an explicit launch moves focus; cursor sync never does
      draw({ ...ui.last, card: d.card });
    } else {
      if (d?.fontSize != null) applyFontSize(d.fontSize);
      draw(d);
    }
  });
  api.postMessage({ type: 'ready' });
}

module.exports = { client };
