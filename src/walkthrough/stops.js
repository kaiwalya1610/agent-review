'use strict';
const path = require('path');
const { isSafeRel, isWithinRoot } = require('./evidence');

// Only the host ledger knows which workspace and document an anchor belongs to.
function sourceStops(draft, answer, roots) {
  const sources = draft.request.evidence.filter(e => e.kind === 'source');
  const stops = [];
  function add(stop) {
    const sent = sources.find(e => e.id === stop.anchor);
    const ev = sent && draft.ledger.get(sent.id);
    if (!ev || !roots.has(ev.root) || !isSafeRel(ev.rel)) return;
    const file = path.join(ev.root, ev.rel);
    if (!isWithinRoot(ev.root, file)) return;
    const start = stop.startLine ?? sent.startLine, end = stop.endLine ?? sent.endLine;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < sent.startLine || end > sent.endLine || start > end) return;
    const location = ev.rel + ':' + start + (end > start ? '–' + end : '') + (ev.side === 'old' ? ' (before)' : '');
    stops.push({ ...stop, file, ev, start, end, location });
  }
  for (const stop of answer.stops || []) add(stop);
  // Older providers can still guide readers through the excerpts, without inventing line-specific claims.
  if (!stops.length) for (const ev of sources) {
    add({ anchor: ev.id, title: ev.side === 'old' ? 'Before the change' : 'Source excerpt',
      explanation: 'Overview · ' + (answer.sections?.[0]?.text || 'This source excerpt was supplied to the model.') });
  }
  return stops;
}

function matchesSource(doc, ev) {
  if (ev.endLine > doc.lineCount) return false;
  const lines = [];
  for (let i = ev.startLine - 1; i < ev.endLine; i++) lines.push(doc.lineAt(i).text);
  if (ev.endChar != null) lines[lines.length - 1] = lines[lines.length - 1].slice(0, ev.endChar);
  if (ev.startChar != null) lines[0] = lines[0].slice(ev.startChar);
  const text = ev.text.replace(/\r\n/g, '\n');
  return lines.join('\n') === text || lines.join('\n') + '\n' === text;
}

module.exports = { sourceStops, matchesSource };
