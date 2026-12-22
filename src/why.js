'use strict';
// The agent's own reason for an edit, read from .vetted/why.jsonl, and the few lines of code a card shows.
// Journal text is untrusted and stays on this machine: it never goes into a provider request.
const fs = require('fs/promises');

const TAIL = 256 * 1024;

const WHY_INSTRUCTIONS = `After each edit in this project, append one line of JSON to .vetted/why.jsonl:
{"file":"path/from/project/root","line":"one exact line you added, or removed if you only deleted","why":"one plain sentence giving the reason for the edit, not what it does"}
If .vetted/.gitignore is missing, create it with two lines: why.jsonl and .gitignore. Never write secrets there.`;

function parseLine(text) {
  try { return JSON.parse(text); }
  catch { return null; } // the agent may be mid-write
}

const parseJournal = text => text.split('\n').map(parseLine).filter(e => typeof e?.file === 'string' && typeof e.why === 'string');

// The journal as last read is handed back unchanged while its size and time are the same.
async function readJournal(file, last) {
  // Only a plain readable file counts: a FIFO would hang every refresh and a link could point anywhere.
  const stat = await fs.lstat(file).catch(() => null);
  const handle = stat?.isFile() && await fs.open(file).catch(() => null);
  if (!handle) return { entries: [] };
  try {
    const { size, mtimeMs } = await handle.stat();
    if (last && last.size === size && last.mtimeMs === mtimeMs) return last;
    // One byte early, so a tail that starts exactly on a line keeps that line.
    const from = Math.max(0, size - TAIL - 1);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(size - from), 0, size - from, from);
    let text = buffer.toString('utf8', 0, bytesRead);
    if (from) text = text.slice(text.indexOf('\n') + 1);
    return { size, mtimeMs, entries: parseJournal(text) };
  } finally {
    await handle.close();
  }
}

const clip = (text, max) => text.length > max ? `${text.slice(0, max - 1)}…` : text;

// Exact matches only: a wrong reason is worse than none.
function whyFor(entries, { path, kind, hunk }) {
  const lines = new Set(`${hunk.oldText}\n${hunk.newText}`.split('\n').map(l => l.trim()).filter(Boolean));
  const wholeFile = kind === 'created' || kind === 'deleted';
  const match = entries.findLast(e => {
    if (e.file !== path) return false;
    if (e.line === undefined || (typeof e.line === 'string' && !e.line.trim())) return wholeFile;
    return typeof e.line === 'string' && lines.has(e.line.trim());
  });
  return match ? clip(match.why.replace(/\s+/g, ' ').trim(), 280) : '';
}

const linesOf = text => text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];

function codeStrip({ oldText, newText }) {
  const removed = linesOf(oldText), added = linesOf(newText);
  const shown = [...removed.slice(0, 4), ...added.slice(0, 4)].filter(l => l.trim());
  const indent = shown.length ? Math.min(...shown.map(l => l.length - l.trimStart().length)) : 0;
  const cut = list => list.slice(0, 4).map(l => l.slice(indent, indent + 160));
  return { removed: cut(removed), added: cut(added), more: Math.max(0, removed.length - 4) + Math.max(0, added.length - 4) };
}

module.exports = { parseJournal, readJournal, whyFor, codeStrip, WHY_INSTRUCTIONS };
