'use strict';
// Where the lines a story talked about are in a file now.
const HIDDEN = '[REDACTED'; // a line with a secret was changed before it was kept, so it matches whatever stands there

// lines were at start (1-based) when the story was written. Returns where they are, or null if they changed.
// cut: they may be a selection that begins or ends in the middle of a line.
function locate(doc, lines, start, cut) {
  const last = doc.lineCount - lines.length + 1, now = lines.map(l => l.replace(/\r$/, '')), end = now.length - 1, hidden = now.some(l => l.includes(HIDDEN));
  const real = i => doc.lineAt(start - 1 + i).text, fits = start <= last;
  if (fits && now.every((l, i) => real(i) === l || l.includes(HIDDEN))) return start;
  const found = [];
  if (!hidden && now.join('').trim().length >= 8) for (let at = 1; at <= last && found.length < 2; at++) if (now.every((l, i) => doc.lineAt(at - 1 + i).text === l)) found.push(at);
  if (found.length) return found.length === 1 ? found[0] : null; // twice would be a guess
  const part = (l, i) => l.trim() && (end === 0 ? real(i).includes(l) : i === 0 ? real(i).endsWith(l) : i === end && real(i).startsWith(l));
  return cut && fits && now.every((l, i) => real(i) === l || l.includes(HIDDEN) || part(l, i)) ? start : null;
}

module.exports = { locate };
