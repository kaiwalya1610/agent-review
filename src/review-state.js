'use strict';
// Plain views of the review for the sidebar. No editor API, so it loads in plain Node.
const path = require('path');
const { SEVERITY_ORDER } = require('./summary');

const atOf = c => c.kind === 'deleted' ? c.hunk.oldStart : c.hunk.newStart; // where a change sits now; cards send it back with their action
const worse = (a, b) => ((SEVERITY_ORDER[b] || 0) > (SEVERITY_ORDER[a] || 0) ? b : a) || null;
const hunkLevel = h => h.risks.reduce((m, r) => worse(m, r.level), null);
const hunkState = (c, seen, updated) => ({ seen: seen.has(c.cid), deferred: c.deferred, updated: updated.has(c.cid) });

function buildHistory(folders) {
  const merged = new Map();
  for (const f of folders.values()) {
    for (const b of f.tracker.undoStack) {
      const cur = merged.get(b.id);
      const count = (b.records || []).reduce((a, r) => a + (r.n || 1), 0);
      if (!cur) merged.set(b.id, { id: b.id, action: b.action, time: b.time || 0, label: b.label, count });
      else cur.count += count;
    }
  }
  return [...merged.values()].sort((a, b) => b.time - a.time || String(b.id).localeCompare(String(a.id))).slice(0, 150); // as many as one project keeps, so every one can be undone
}
function buildStats(folders) {
  const s = { accepted: 0, rejected: 0, addedKept: 0, addedReverted: 0, removedKept: 0, removedReverted: 0, risksCaught: 0 };
  // `decided` counts only folders that still have something waiting, so these must too. Once nothing waits, all count.
  const all = [...folders.values()], open = all.filter(f => f.tracker.current.size);
  for (const f of open.length ? open : all) {
    const t = f.tracker.stats || {};
    for (const k of Object.keys(s)) s[k] += (t[k] || 0);
  }
  return s;
}
function projectGroups(groups, byCid, activePath, seen, updated) {
  return groups.map(g => ({
    time: g.time,
    added: g.added || 0,
    removed: g.removed || 0,
    changes: g.changes || 0,
    files: g.files.map(f => ({
      id: f.id,
      name: path.basename(f.path),
      path: f.path,
      dir: path.dirname(f.path) === '.' ? '' : path.dirname(f.path),
      where: f.where,
      kind: f.kind,
      category: f.category,
      added: f.added,
      removed: f.removed,
      changes: f.changes,
      edits: f.edits || 1,
      committed: f.committed || null,
      deferred: !!f.deferred,
      flags: f.flags,
      riskLevel: [f.riskLevel, ...(f.hunks || []).map(hunkLevel)].reduce(worse, null),
      hunks: (f.hunks || []).map((h, i) => ({
        index: h.index,
        cid: h.cid,
        at: atOf(byCid.get(h.cid)),
        state: hunkState(byCid.get(h.cid), seen, updated),
        symbol: h.symbol,
        lineStart: h.lineStart,
        lineEnd: h.lineEnd,
        added: h.added,
        removed: h.removed,
        preview: h.preview,
        risks: h.risks,
        level: i || (f.hunks || []).some(x => worse(hunkLevel(x), f.riskLevel) === hunkLevel(x)) ? hunkLevel(h) : f.riskLevel, // a risk of the file as a whole sits on its first change
      })),
      active: !!activePath && activePath === f.uri.fsPath,
    })),
  }));
}

module.exports = { atOf, hunkState, buildHistory, buildStats, projectGroups };
