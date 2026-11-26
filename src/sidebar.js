'use strict';
const crypto = require('crypto');

const CSS = `
*,*::before,*::after{box-sizing:border-box}
body{margin:0;padding:0 10px 20px;color:var(--vscode-foreground);font:13px/1.45 var(--vscode-font-family);background:var(--vscode-sideBar-background)}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.top{position:sticky;top:0;background:var(--vscode-sideBar-background);padding:10px 0 8px;z-index:2;border-bottom:1px solid var(--vscode-panel-border,rgba(128,128,128,.2));margin-bottom:8px}
.row{display:flex;align-items:center;gap:6px}.grow{flex:1;min-width:0}
.dim{color:var(--vscode-descriptionForeground)}.small{font-size:11.5px}.mono{font-family:var(--vscode-editor-font-family,monospace);font-variant-numeric:tabular-nums}
.live{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;margin-bottom:8px;border-radius:4px;border:1px solid var(--vscode-focusBorder);background:var(--vscode-editor-inactiveSelectionBackground,rgba(128,128,128,.12));font-size:12px}
.seg{display:flex;height:5px;border-radius:3px;overflow:hidden;background:var(--vscode-editorWidget-border,rgba(128,128,128,.25));margin:6px 0 8px}
.seg-acc{background:var(--vscode-gitDecoration-addedResourceForeground,#3fb950);transition:width .18s ease}
.seg-rej{background:var(--vscode-gitDecoration-deletedResourceForeground,#f85149);transition:width .18s ease}
button{font:inherit;color:inherit;background:none;border:1px solid transparent;border-radius:4px;padding:3px 7px;cursor:pointer;line-height:1.3}
button:hover:not(:disabled){background:var(--vscode-list-hoverBackground)}
button:active:not(:disabled){opacity:.85}
button:disabled{opacity:.45;cursor:not-allowed}
button:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:-1px}
button.main{background:var(--vscode-button-background);color:var(--vscode-button-foreground);font-weight:500}
button.main:hover:not(:disabled){background:var(--vscode-button-hoverBackground)}
button.line{border-color:var(--vscode-button-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)))}
button.chip{font-size:11px;padding:2px 7px;border-color:var(--vscode-editorWidget-border,rgba(128,128,128,.3));color:var(--vscode-descriptionForeground)}
button.chip.on{background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);border-color:transparent;font-weight:500}
.bar{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px;align-items:center}
.search-wrap{display:flex;gap:5px;margin:6px 0}
input.search{flex:1;min-width:0;font:12px/1.4 var(--vscode-font-family);color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--vscode-editorWidget-border,rgba(128,128,128,.35)));border-radius:4px;padding:4px 7px}
.ghead{display:flex;align-items:center;gap:4px;margin:12px 0 4px;padding:2px 0;color:var(--vscode-descriptionForeground);font-size:11.5px}
.ghead h2{font-size:11.5px;font-weight:600;margin:0;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.file-wrap{border-radius:4px;margin-bottom:2px}
.file{display:flex;align-items:flex-start;border-radius:4px;padding:2px 2px 2px 0}
.file.active{background:var(--vscode-list-inactiveSelectionBackground);font-weight:500}
.file.kbd{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
.file.deferred{opacity:.72}
.file .twisty{padding:4px 4px;min-width:20px;font-size:11px;color:var(--vscode-descriptionForeground)}
.file .name{flex:1;min-width:0;text-align:left;padding:3px 4px}
.name .line1{display:flex;align-items:center;gap:5px;min-width:0}
.name .fname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name .meta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:400}
.tag{font-size:10px;padding:0 4px;border-radius:3px;border:1px solid var(--vscode-editorWidget-border,rgba(128,128,128,.35));flex-shrink:0;text-transform:uppercase;letter-spacing:.02em}
.tag.risk-critical{color:var(--vscode-editorError-foreground);border-color:var(--vscode-editorError-foreground);font-weight:600}
.tag.risk-caution{color:var(--vscode-editorWarning-foreground);border-color:var(--vscode-editorWarning-foreground);font-weight:600}
.tag.risk-hygiene{color:var(--vscode-descriptionForeground)}
.tag.kind-created{color:var(--vscode-gitDecoration-addedResourceForeground)}
.tag.kind-deleted{color:var(--vscode-gitDecoration-deletedResourceForeground)}
.meter{display:inline-flex;gap:1px;vertical-align:middle;margin-left:4px}
.meter i{display:inline-block;width:4px;height:6px;border-radius:1px;background:var(--vscode-editorWidget-border,rgba(128,128,128,.3))}
.meter i.a{background:var(--vscode-gitDecoration-addedResourceForeground,#3fb950)}
.meter i.d{background:var(--vscode-gitDecoration-deletedResourceForeground,#f85149)}
.add{color:var(--vscode-gitDecoration-addedResourceForeground)}.del{color:var(--vscode-gitDecoration-deletedResourceForeground)}
.flag{color:var(--vscode-editorWarning-foreground)}
.file .acts{display:flex;align-items:center;gap:1px;padding-top:2px;flex-shrink:0}
.file .act{padding:3px 5px;font-size:12px}
.file:hover,.hunk:hover{background:var(--vscode-list-hoverBackground)}
button.yes,button.no{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:24px;padding:0 6px;font-size:14px;font-weight:700;border-radius:5px;border:1px solid transparent}
button.yes{--c:var(--vscode-gitDecoration-addedResourceForeground,#3fb950);color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent);border-color:color-mix(in srgb,var(--c) 40%,transparent)}
button.no{--c:var(--vscode-gitDecoration-deletedResourceForeground,#f85149);color:var(--c);background:color-mix(in srgb,var(--c) 14%,transparent);border-color:color-mix(in srgb,var(--c) 40%,transparent)}
button.yes:hover:not(:disabled){background:#1f883d;color:#fff;border-color:#1f883d}
button.no:hover:not(:disabled){background:#cf222e;color:#fff;border-color:#cf222e}
button.line.yes,button.line.no{height:auto;min-width:0;padding:3px 9px;font-size:13px;font-weight:600}
button.act.small{font-size:11px;color:var(--vscode-descriptionForeground)}
button.act.small:hover:not(:disabled){color:var(--vscode-foreground)}
.file .acts{gap:3px}
.hunks{margin:2px 0 6px 20px;padding-left:8px;border-left:1px solid var(--vscode-panel-border,rgba(128,128,128,.25))}
.hunk{display:flex;align-items:center;gap:3px;padding:2px 2px 2px 0;border-radius:4px}
.hunk .hbtn{flex:1;min-width:0;text-align:left;padding:2px 5px;font-size:11.5px}
.hunk .hsym{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}
.hunk .hprev{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--vscode-descriptionForeground);font-size:11px}
.card{border:1px solid var(--vscode-panel-border,rgba(128,128,128,.3));border-radius:6px;padding:12px;margin:10px 0}
.card h3{margin:0 0 6px;font-size:13px}
.stats-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:8px 0 10px}
.stat{padding:6px 8px;border-radius:4px;background:var(--vscode-editor-inactiveSelectionBackground,rgba(128,128,128,.1))}
.stat b{display:block;font-size:14px;font-variant-numeric:tabular-nums}
.keys{border:1px solid var(--vscode-panel-border,rgba(128,128,128,.3));border-radius:4px;padding:8px;margin:6px 0;font-size:11.5px}
.keys kbd{font:11px var(--vscode-editor-font-family,monospace);padding:1px 4px;border-radius:3px;border:1px solid var(--vscode-editorWidget-border,rgba(128,128,128,.4))}
ul{margin:4px 0;padding-left:16px}li{margin-bottom:3px}
details{margin-top:12px}summary{cursor:pointer;padding:2px 0}
.empty{padding:24px 6px;text-align:center}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

// Runs inside the sidebar. File names only ever go in as text (zero innerHTML).
function client() {
  const api = acquireVsCodeApi(), root = document.getElementById('root');
  const ui = { query: '', filter: 'all', view: 'timeline', expanded: new Set(), showKeys: false, kbdIndex: -1, last: null };

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const btn = (text, cls, type, id, label, extra) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.dataset.key = `${type}|${id || ''}`;
    if (label) { b.title = label; b.setAttribute('aria-label', label); }
    b.onclick = () => api.postMessage({ type, id, ...(extra || {}) });
    return b;
  };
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

  const matchesFilter = f => {
    if (ui.filter === 'risk' && !f.riskLevel && !(f.flags && f.flags.length)) return false;
    if (ui.filter === 'deferred' && !f.deferred) return false;
    if (ui.filter === 'created' && f.kind !== 'created') return false;
    if (ui.filter === 'deleted' && f.kind !== 'deleted') return false;
    if (['source', 'test', 'config', 'data', 'docs'].includes(ui.filter) && f.category !== ui.filter) return false;
    if (ui.query) {
      const q = ui.query.toLowerCase();
      const hitFile = (f.name || '').toLowerCase().includes(q)
        || (f.dir || '').toLowerCase().includes(q)
        || (f.where || '').toLowerCase().includes(q);
      const hitSym = (f.hunks || []).some(h => (h.symbol || '').toLowerCase().includes(q) || (h.preview || '').toLowerCase().includes(q));
      const hitFlag = (f.flags || []).some(fl => fl.toLowerCase().includes(q));
      if (!hitFile && !hitSym && !hitFlag) return false;
    }
    return true;
  };

  function buildSections(s) {
    const allFiles = [];
    for (const g of s.groups) for (const f of g.files) allFiles.push({ ...f, _time: g.time });
    const filtered = allFiles.filter(matchesFilter);
    if (ui.view === 'tree') {
      const byDir = new Map();
      for (const f of filtered) {
        const key = f.where ? (f.dir ? `${f.where}/${f.dir}` : f.where) : (f.dir || 'Project root');
        if (!byDir.has(key)) byDir.set(key, { title: key, subtitle: '', files: [] });
        byDir.get(key).files.push(f);
      }
      return { allFiles, filtered, sections: [...byDir.values()].sort((a, b) => a.title.localeCompare(b.title)) };
    }
    const sections = [];
    for (const g of s.groups) {
      const fs = g.files.filter(matchesFilter);
      if (!fs.length) continue;
      sections.push({
        title: `${fmtTime(g.time)}, ${plural(fs.length, 'file')}`,
        subtitle: g.time ? new Date(g.time).toLocaleString() : '',
        files: fs,
      });
    }
    return { allFiles, filtered, sections };
  }

  function renderFileRow(f, flatIdx) {
    const wrap = el('div', 'file-wrap');
    const cls = ['file', f.active ? 'active' : '', f.deferred ? 'deferred' : '', flatIdx === ui.kbdIndex ? 'kbd' : ''].filter(Boolean).join(' ');
    const row = el('div', cls);
    const hasHunks = Array.isArray(f.hunks) && f.hunks.length > 0;
    const isExp = ui.expanded.has(f.id);

    if (hasHunks) {
      const tw = localBtn(isExp ? '▾' : '▸', 'twisty', `expand|${f.id}`, isExp ? `Collapse ${f.name} hunks` : `Expand ${f.name} hunks`, () => {
        if (ui.expanded.has(f.id)) ui.expanded.delete(f.id); else ui.expanded.add(f.id);
        draw(ui.last);
      });
      tw.setAttribute('aria-expanded', String(isExp));
      row.append(tw);
    }

    const b = btn('', 'name', 'open', f.id, `Review ${f.name}`);
    const line1 = el('span', 'line1');
    line1.append(el('span', 'fname', f.name));
    if (f.kind === 'created') line1.append(el('span', 'tag kind-created', 'NEW'));
    else if (f.kind === 'deleted') line1.append(el('span', 'tag kind-deleted', 'DEL'));
    if (f.deferred) line1.append(el('span', 'tag', 'DEFERRED'));
    if (f.committed) {
      const ct = el('span', 'tag', `commit ${f.committed.hash}`);
      ct.title = `Committed by agent: ${f.committed.subject || f.committed.hash}`;
      line1.append(ct);
    }
    if (f.edits && f.edits > 1) {
      const et = el('span', 'tag', `${f.edits}x`);
      et.title = `Edited ${f.edits} times by agent in this wave`;
      line1.append(et);
    }
    if (f.flags && f.flags.length) {
      const lvl = f.riskLevel || 'caution';
      const prefix = lvl === 'critical' ? 'HIGH · check' : lvl === 'caution' ? 'MED · check' : 'check';
      const w = el('span', `tag risk-${lvl} flag`, prefix);
      w.title = `Added lines mention: ${f.flags.join(', ')}`;
      line1.append(w);
      b.setAttribute('aria-label', `Review ${f.name}, check: ${f.flags.join(', ')}`);
    }

    const info = el('span', 'meta small dim');
    const plus = el('span', 'add mono', `+${f.added} `);
    const minus = el('span', 'del mono', `−${f.removed}`);
    plus.style.display = minus.style.display = 'inline';
    info.append(
      plus, minus,
      ` · ${f.kind === 'modified' ? plural(f.changes, 'change') : f.kind}${f.where ? ` · ${f.where}` : ''}${f.dir ? ` · ${f.dir}` : ''}`,
      makeMeter(f.added || 0, f.removed || 0),
    );
    b.append(line1, info);

    const acts = el('div', 'acts');
    acts.append(
      btn('✓', 'act yes', 'accept', f.id, `Accept ${f.name}`),
      btn('✗', 'act no', 'reject', f.id, `Reject ${f.name}`),
      btn('Note', 'act small', 'rejectNote', f.id, `Reject ${f.name} with note for agent`),
      btn(f.deferred ? 'Unpin' : 'Defer', 'act small', 'defer', f.id, f.deferred ? `Return ${f.name} to main queue` : `Defer ${f.name} for later`),
      btn('⊘', 'act', 'ignore', f.id, `Stop reviewing ${f.name}`),
    );
    row.append(b, acts);
    wrap.append(row);

    if (hasHunks && isExp) {
      const list = el('div', 'hunks');
      for (const h of f.hunks) {
        const hrow = el('div', 'hunk');
        const loc = h.lineEnd > h.lineStart ? `L${h.lineStart + 1}-${h.lineEnd + 1}` : `L${h.lineStart + 1}`;
        const symLabel = h.symbol ? `${h.symbol} · ${loc}` : loc;
        const hb = btn('', 'hbtn', 'openHunk', f.id, `Jump to ${symLabel} in ${f.name}`, { index: h.index });
        const topLine = el('span', 'hsym');
        topLine.append(el('span', 'mono', symLabel), ' ', el('span', 'add mono', `+${h.added}`), ' ', el('span', 'del mono', `−${h.removed}`));
        if (h.risks && h.risks.length) {
          const hr = el('span', `tag risk-${h.risks[0].level}`, ` ${h.risks[0].label}`);
          topLine.append(' ', hr);
        }
        if (h.explained) {
          const mark = el('span', 'tag', '✦');
          mark.title = 'Has a saved Why? answer';
          topLine.append(' ', mark);
        }
        hb.append(topLine);
        if (h.preview) hb.append(el('span', 'hprev mono', h.preview));
        hrow.append(
          hb,
          btn('✓', 'act yes', 'acceptHunk', f.id, `Accept hunk at ${loc}`, { index: h.index }),
          btn('✗', 'act no', 'rejectHunk', f.id, `Reject hunk at ${loc}`, { index: h.index }),
          btn('Note', 'act small', 'rejectHunkNote', f.id, `Reject hunk at ${loc} with note`, { index: h.index }),
          btn('Why', 'act small', 'explainHunk', f.id, `Ask Cursor why the change at ${loc} was made`, { index: h.index }),
        );
        list.append(hrow);
      }
      wrap.append(list);
    }
    return wrap;
  }

  function draw(s) {
    if (!s) return;
    ui.last = s;
    const prevFocus = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.key;
    const wasSearch = prevFocus === 'local|search';
    const selStart = wasSearch && document.activeElement ? document.activeElement.selectionStart : null;
    const scrollY = typeof window.scrollY === 'number' ? window.scrollY : 0;
    const open = new Set([...document.querySelectorAll('details[open]')].map(d => d.dataset.key));

    root.replaceChildren();
    const { allFiles, filtered, sections } = buildSections(s);
    const files = allFiles.length;
    const stats = s.stats || { accepted: s.decided || 0, rejected: 0 };
    const top = el('div', 'top');

    if (s.writing) {
      const live = el('div', 'live');
      live.append(el('span', '', `Agent writing: ${plural(files, 'file')} pending`), el('span', 'dim small', 'Updating live'));
      top.append(live);
    }

    if (files) {
      const totalAdd = allFiles.reduce((a, f) => a + (f.added || 0), 0);
      const totalDel = allFiles.reduce((a, f) => a + (f.removed || 0), 0);
      const r = el('div', 'row');
      const countText = `${s.decided} of ${s.total} decided`;
      r.append(
        el('span', 'grow', countText),
        el('span', 'add small mono', `+${totalAdd}`),
        el('span', 'del small mono', `−${totalDel}`),
        el('span', 'dim small', plural(files, 'file')),
      );

      // Segmented progress bar: Accepted (green) + Rejected (red) + Pending (track)
      const seg = el('div', 'seg');
      seg.setAttribute('role', 'progressbar');
      seg.setAttribute('aria-label', 'Changes decided');
      seg.setAttribute('aria-valuenow', String(s.decided || 0));
      seg.setAttribute('aria-valuemax', String(s.total || 1));
      const denom = Math.max(1, s.total || 1);
      const accPct = Math.min(100, Math.round(((stats.accepted || 0) / denom) * 100));
      const rejPct = Math.min(100 - accPct, Math.round(((stats.rejected || 0) / denom) * 100));
      const accBar = el('div', 'seg-acc'); accBar.style.width = `${accPct}%`;
      const rejBar = el('div', 'seg-rej'); rejBar.style.width = `${rejPct}%`;
      seg.append(accBar, rejBar);

      const bar = el('div', 'bar');
      bar.append(
        btn('Review next', 'main', 'next', '', 'Open next pending change (Ctrl+Alt+Down)'),
        btn('✓ Accept all', 'line yes', 'acceptAll', '', 'Accept all pending changes'),
        btn('✗ Reject all', 'line no', 'rejectAll', '', 'Reject all pending changes'),
      );
      top.append(r, seg, bar);
    }

    if (s.canUndo || s.canRedo) {
      const ubar = el('div', 'bar');
      if (s.canUndo) ubar.append(btn('Undo last decision', 'line small', 'undo', '', s.lastUndoLabel ? `Undo: ${s.lastUndoLabel}` : 'Undo last decision (Ctrl+Alt+Z)'));
      if (s.canRedo) ubar.append(btn('Redo', 'line small', 'redo', '', s.lastRedoLabel ? `Redo: ${s.lastRedoLabel}` : 'Redo last undo (Ctrl+Alt+Shift+Z)'));
      top.append(ubar);
    }

    if (files) {
      const sw = el('div', 'search-wrap');
      const lbl = el('label', 'sr-only', 'Filter files or symbols');
      lbl.setAttribute('for', 'ar-search');
      const inp = el('input', 'search');
      inp.id = 'ar-search';
      inp.type = 'search';
      inp.placeholder = 'Filter files or symbols...';
      inp.value = ui.query;
      inp.dataset.key = 'local|search';
      inp.oninput = () => { ui.query = inp.value; ui.kbdIndex = -1; draw(ui.last); };
      sw.append(
        lbl,
        inp,
        localBtn(ui.view === 'timeline' ? 'Tree' : 'Timeline', 'line small', 'local|view', 'Switch between timeline batches and folder tree', () => {
          ui.view = ui.view === 'timeline' ? 'tree' : 'timeline';
          draw(ui.last);
        }, ui.view === 'tree'),
        localBtn('?', 'line small', 'local|keys', 'Toggle keyboard shortcuts', () => {
          ui.showKeys = !ui.showKeys;
          draw(ui.last);
        }, ui.showKeys),
      );
      top.append(sw);

      // Filter pills (only show categories that exist in current changes)
      const riskCount = allFiles.filter(f => f.riskLevel || (f.flags && f.flags.length)).length;
      const defCount = allFiles.filter(f => f.deferred).length;
      const cats = new Map();
      for (const f of allFiles) if (f.category) cats.set(f.category, (cats.get(f.category) || 0) + 1);
      const chips = el('div', 'bar');
      const addChip = (key, text) => {
        chips.append(localBtn(text, ui.filter === key ? 'chip on' : 'chip', `filter|${key}`, `Filter: ${text}`, () => {
          ui.filter = key; ui.kbdIndex = -1; draw(ui.last);
        }, ui.filter === key));
      };
      addChip('all', `All (${files})`);
      if (riskCount) addChip('risk', `Risks (${riskCount})`);
      for (const [cat, cnt] of cats) {
        if (cats.size > 1) addChip(cat, `${cat[0].toUpperCase() + cat.slice(1)} (${cnt})`);
      }
      if (defCount) addChip('deferred', `Deferred (${defCount})`);
      top.append(chips);

      if (ui.showKeys) {
        const box = el('div', 'keys');
        const rows = [
          ['j / k', 'Move between files'],
          ['Enter', 'Open inline diff'],
          ['Right / Left', 'Expand or collapse hunks'],
          ['a / x / n', 'Accept, Reject, Reject with note'],
          ['w', 'Why? (explain the first change)'],
          ['d', 'Defer file for later'],
          ['u / r', 'Undo / Redo'],
          ['Alt+Enter', 'Accept hunk or selected lines in editor'],
          ['Alt+Shift+Enter', 'Reject hunk or selected lines in editor'],
        ];
        for (const [k, desc] of rows) {
          const line = el('div', 'row');
          line.append(el('kbd', '', k), el('span', 'dim', desc));
          box.append(line);
        }
        top.append(box);
      }
    }
    root.append(top);

    // Empty / Completion Recap states
    if (!files) {
      if (s.recap) {
        const card = el('div', 'card');
        card.append(el('h3', '', 'Review complete'));
        const totalDec = (s.recap.accepted || 0) + (s.recap.rejected || 0);
        const pct = totalDec ? Math.round(((s.recap.accepted || 0) / totalDec) * 100) : 0;
        card.append(el('div', 'small dim', `${s.recap.accepted} accepted (${pct}%), ${s.recap.rejected} rejected.`));
        const grid = el('div', 'stats-grid');
        const addStat = (val, lbl, cls) => {
          const st = el('div', 'stat');
          st.append(el('b', cls || '', val), el('span', 'small dim', lbl));
          grid.append(st);
        };
        addStat(`+${s.recap.addedKept || 0}`, 'Lines kept', 'add mono');
        addStat(`−${s.recap.addedReverted || 0}`, 'Lines reverted', 'del mono');
        if (s.recap.risksCaught) addStat(String(s.recap.risksCaught), 'Risks rejected', 'flag mono');
        if (s.recap.notesCount) addStat(String(s.recap.notesCount), 'Feedback notes', 'mono');
        card.append(grid);
        const rbar = el('div', 'bar');
        if (s.recap.notesCount) rbar.append(btn('Copy prompt for agent', 'main', 'copyFeedback'));
        if (s.canUndo) rbar.append(btn('Undo last', 'line', 'undo'));
        rbar.append(btn('Dismiss', 'line', 'dismissRecap'));
        card.append(rbar);
        root.append(card);
      } else {
        const e = el('div', 'empty');
        e.append(
          el('div', '', s.tracking ? 'No agent changes' : 'Not tracking this folder'),
          el('div', 'dim small', s.tracking ? 'Changes made by any agent appear here.' : 'Open a project folder or adjust agentReview.onlyFolders to review changes.'),
        );
        root.append(e);
      }
    } else if (!filtered.length) {
      const e = el('div', 'empty');
      e.append(el('div', '', 'No matching files'), el('div', 'dim small', 'Adjust your search or filter to see pending changes.'));
      e.append(localBtn('Clear filters', 'line', 'local|clearFilter', 'Reset search and filters', () => {
        ui.query = ''; ui.filter = 'all'; draw(ui.last);
      }));
      root.append(e);
    }

    // File & Hunk sections
    let flatIdx = 0;
    for (const sec of sections) {
      const gh = el('div', 'ghead');
      const h2 = el('h2', '', sec.title);
      if (sec.subtitle) h2.title = sec.subtitle;
      const secIds = sec.files.map(f => f.id);
      gh.append(
        h2,
        btn('✓', 'act yes', 'acceptGroup', sec.title, `Accept all ${plural(sec.files.length, 'file')} in ${sec.title}`, { ids: secIds, label: `Accepted ${sec.title}` }),
        btn('✗', 'act no', 'rejectGroup', sec.title, `Reject all ${plural(sec.files.length, 'file')} in ${sec.title}`, { ids: secIds, label: `Rejected ${sec.title}` }),
      );
      root.append(gh);
      for (const f of sec.files) root.append(renderFileRow(f, flatIdx++));
    }

    // Rejection Feedback Tray (for Claude Code / Antigravity)
    const notes = s.notes || [];
    if (notes.length) {
      const tray = el('div', 'card');
      const hdr = el('div', 'row');
      hdr.append(el('span', 'grow', `Rejection feedback (${notes.length})`), btn('Clear', 'small', 'clearNotes'));
      const ul = el('ul', 'small');
      for (const n of notes.slice(0, 10)) {
        const li = el('li', '');
        const loc = n.lineStart != null ? `:${n.lineStart + 1}` : '';
        li.append(el('span', 'mono', `${n.path}${loc}`), n.note ? ` - ${n.note} ` : ' ', btn('×', 'small', 'removeNote', n.id, 'Remove note'));
        ul.append(li);
      }
      tray.append(hdr, ul, btn('Copy prompt for agent', 'main', 'copyFeedback', '', 'Copy structured Markdown feedback to paste into Claude Code or Antigravity'));
      root.append(tray);
    }

    if (files) {
      const vh = el('div', 'ghead');
      vh.append(el('h2', '', 'View'));
      root.append(vh);
      const bar = el('div', 'bar');
      bar.append(
        btn('Jump to risk', 'line small', 'nextRisk', '', 'Jump to the highest-priority flagged change (Ctrl+Alt+R)'),
        btn('Hide unchanged', 'line small', 'collapse', '', 'Toggle collapsing unchanged code in diff editors'),
        btn('Inline / Side-by-side', 'line small', 'toggleSideBySide', '', 'Switch diff layout'),
        btn('All in one view', 'line small', 'allInOne', '', 'Open multi-file diff'),
      );
      root.append(bar);
    }

    const drawer = (key, title, items, make, footer) => {
      if (!items.length) return;
      const d = el('details'); d.dataset.key = key; d.open = open.has(key);
      const ul = el('ul', 'small'); for (const i of items) ul.append(make(i));
      d.append(el('summary', 'dim small', `${title} (${items.length})`), ul);
      if (footer) d.append(footer);
      root.append(d);
    };

    const history = s.history || [];
    drawer('history', 'Decision history', history, h => {
      const li = el('li', '');
      const when = h.time ? ` · ${fmtTime(h.time)}` : '';
      li.append(`${h.label}${when} `, btn('Undo', 'small', 'undo', h.id, `Undo: ${h.label}`, { batchId: h.id }));
      return li;
    });

    const notices = (s.notices || []).map(n => typeof n === 'string' ? { text: n } : n);
    drawer('notices', 'Changed but not in the review', notices, n => {
      const li = el('li', '', n.text + (n.canAdopt ? ' ' : ''));
      if (n.canAdopt && n.id) li.append(btn('Track from now', 'small', 'adopt', n.id, 'Baseline this file now so future agent edits are reviewed'));
      return li;
    }, btn('Clear', 'line small', 'dismiss'));

    drawer('ignored', 'Not reviewed, by your choice', s.ignored || [], f => {
      const li = el('li', '', f.name + ' ');
      li.append(btn('Review again', 'small', 'unignore', f.id));
      return li;
    });

    if (typeof window.scrollTo === 'function' && scrollY > 0) window.scrollTo(0, scrollY);

    if (wasSearch) {
      const sInp = document.getElementById && document.getElementById('ar-search');
      if (sInp) { sInp.focus(); if (selStart !== null && sInp.setSelectionRange) sInp.setSelectionRange(selStart, selStart); }
    } else if (prevFocus) {
      const again = [...document.querySelectorAll('button')].find(b => b.dataset.key === prevFocus) || document.querySelector('.file .name');
      if (again) again.focus();
    }
  }

  // Keyboard flow mode inside sidebar (j/k, Enter, a/x/n/d, u/r, /, ?, Escape)
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', e => {
      if (!ui.last) return;
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') { ui.query = ''; e.target.blur(); draw(ui.last); }
        return;
      }
      const { filtered } = buildSections(ui.last);
      const cur = ui.kbdIndex >= 0 && ui.kbdIndex < filtered.length ? filtered[ui.kbdIndex] : filtered[0];
      switch (e.key) {
        case '/': {
          e.preventDefault();
          const inp = document.getElementById('ar-search');
          if (inp) inp.focus();
          return;
        }
        case '?': ui.showKeys = !ui.showKeys; draw(ui.last); return;
        case 'Escape': if (ui.showKeys) { ui.showKeys = false; draw(ui.last); } return;
        case 'j': case 'ArrowDown':
          if (!filtered.length) return;
          e.preventDefault();
          ui.kbdIndex = (ui.kbdIndex + 1) % filtered.length;
          draw(ui.last);
          return;
        case 'k': case 'ArrowUp':
          if (!filtered.length) return;
          e.preventDefault();
          ui.kbdIndex = ui.kbdIndex <= 0 ? filtered.length - 1 : ui.kbdIndex - 1;
          draw(ui.last);
          return;
        case 'ArrowRight':
          if (cur) { ui.expanded.add(cur.id); draw(ui.last); }
          return;
        case 'ArrowLeft':
          if (cur) { ui.expanded.delete(cur.id); draw(ui.last); }
          return;
        case 'a': if (cur) api.postMessage({ type: 'accept', id: cur.id }); return;
        case 'x': if (cur) api.postMessage({ type: 'reject', id: cur.id }); return;
        case 'n': if (cur) api.postMessage({ type: 'rejectNote', id: cur.id }); return;
        case 'w': if (cur) api.postMessage({ type: 'explainHunk', id: cur.id, index: 0 }); return;
        case 'd': if (cur) api.postMessage({ type: 'defer', id: cur.id }); return;
        case 'u': api.postMessage({ type: 'undo' }); return;
        case 'r': api.postMessage({ type: 'redo' }); return;
      }
    });
  }

  window.addEventListener('message', e => draw(e.data));
  api.postMessage({ type: 'ready' });
}

class Sidebar {
  constructor(review) { this.review = review; }
  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    view.webview.onDidReceiveMessage(async m => {
      if (!m || typeof m.type !== 'string') return;
      if (m.type === 'ready') return this.update();
      try { await this.review.act(m); } catch (e) { this.review.fail(e); }
    });
    view.onDidDispose(() => { this.view = undefined; });
    view.onDidChangeVisibility(() => this.update());
    const nonce = crypto.randomBytes(16).toString('hex');
    view.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${CSS}</style></head><body><main id="root"></main><script nonce="${nonce}">(${client})()</script></body></html>`;
  }
  update() {
    if (!this.view) return;
    const n = this.review.summary.reduce((a, f) => a + f.changes, 0);
    this.view.badge = n ? { value: n, tooltip: `${n} to review` } : undefined;
    if (this.view.visible) this.view.webview.postMessage(this.review.state());
  }
}

module.exports = { Sidebar, client, CSS };
