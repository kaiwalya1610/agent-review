'use strict';
// Which files the list shows, and in what order. Both also run inside the sidebar page (sidebar.js pageScript
// stringifies them), so they use only their arguments and each other.

function matchesFilter(f, ui) {
  if (ui.idFilter && !(f.hunks || []).some(h => ui.idFilter.ids.has(h.cid))) return false;
  if (ui.filter === 'risk' && !f.riskLevel && !(f.flags && f.flags.length)) return false;
  if (ui.filter === 'deferred' && !f.deferred) return false;
  if (ui.filter === 'test' && f.category !== 'test') return false;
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
}

function buildSections(s, ui, cell, fmtTime, plural, pageSize) {
  const allFiles = [];
  for (const g of s.groups || []) for (const f of g.files) allFiles.push(f);
  let sections = [];
  if (ui.view === 'table') {
    const { key, dir } = ui.sort;
    const files = allFiles.filter(f => matchesFilter(f, ui)).sort((a, b) => {
      const x = cell(a, key), y = cell(b, key);
      return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || a.name.localeCompare(b.name);
    });
    ui.page = Math.min(ui.page, Math.max(0, Math.ceil(files.length / pageSize) - 1));
    const shown = files.slice(ui.page * pageSize, (ui.page + 1) * pageSize);
    return { allFiles, filtered: files, nav: shown, sections: [] };
  }
  if (ui.view === 'tree') {
    const byDir = new Map();
    for (const f of allFiles.filter(f => matchesFilter(f, ui))) {
      const key = f.where ? (f.dir ? `${f.where}/${f.dir}` : f.where) : (f.dir || 'Project root');
      if (!byDir.has(key)) byDir.set(key, { title: key, subtitle: '', files: [] });
      byDir.get(key).files.push(f);
    }
    sections = [...byDir.values()].sort((a, b) => a.title.localeCompare(b.title));
  } else {
    for (const g of s.groups || []) {
      const fs = g.files.filter(f => matchesFilter(f, ui));
      if (!fs.length) continue;
      sections.push({ title: `${fmtTime(g.time)}, ${plural(fs.length, 'file')}`, subtitle: g.time ? new Date(g.time).toLocaleString() : '', files: fs });
    }
  }
  const filtered = sections.flatMap(sec => sec.files);
  const nav = sections.filter(sec => !ui.collapsedSecs.has(sec.title)).flatMap(sec => sec.files);
  return { allFiles, filtered, nav, sections };
}

module.exports = { matchesFilter, buildSections };
