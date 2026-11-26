'use strict';
// What "Why?" asks an agent, and how its answer is made safe to show.
const crypto = require('crypto');

const MAX_PROMPT_CHARS = 24000;
const MAX_ANSWER_CHARS = 12000;
const CUT = '[cut]';

const INSTRUCTIONS = [
  'You are helping a person review a code change that a coding agent made. Explain it so a beginner understands.',
  'Do not modify any file. Do not write a plan. You may read other files in this folder if it helps. Answer directly.',
  'Reply in Markdown only, at most 250 words, with exactly these sections:',
  '### What changed',
  'One or two plain sentences.',
  '### Likely why',
  'Bullets. Point to evidence in the code. If the reason cannot be told from the code, write "Unclear from the code".',
  '### Try it with example data',
  'Pick tiny made-up input values and show what the old code and the new code do with them, step by step or as a before/after table.',
  '### Watch out for',
  'Zero to three bullets. Write "Nothing notable" if there is nothing.',
  'No HTML, no images, no links.',
].join('\n');

function linesOf(text) {
  if (!text) return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

// Up to n lines before lineStart and after lineEnd (0-based, inclusive range).
function contextAround(text, lineStart, lineEnd, n) {
  const lines = linesOf(text);
  if (!n || n < 0) return { before: '', after: '' };
  const join = a => a.map(l => `${l}\n`).join('');
  return {
    before: join(lines.slice(Math.max(0, lineStart - n), Math.max(0, lineStart))),
    after: join(lines.slice(lineEnd + 1, lineEnd + 1 + n)),
  };
}

// A fence longer than any run of backticks inside the text.
function fenced(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) || []).map(s => s.length));
  const f = '`'.repeat(Math.max(3, longest + 1));
  return `${f}\n${text}${text && !text.endsWith('\n') ? '\n' : ''}${f}`;
}

// Keep at most max characters at line boundaries, from the start or the end.
function cut(text, max, keepEnd) {
  if (!text || text.length <= max) return text;
  if (max <= CUT.length + 1) return `${CUT}\n`;
  const room = max - CUT.length - 1;
  const lines = linesOf(text);
  const kept = [];
  let used = 0;
  for (const l of keepEnd ? [...lines].reverse() : lines) {
    if (used + l.length + 1 > room) break;
    kept.push(l); used += l.length + 1;
  }
  let body = (keepEnd ? kept.reverse() : kept).map(l => `${l}\n`).join('');
  if (!kept.length) body = keepEnd ? `${text.slice(-room + 1).replace(/\n$/, '')}\n` : `${text.slice(0, room - 1)}\n`;
  return keepEnd ? `${CUT}\n${body}` : `${body}${CUT}\n`;
}

function render(i, parts) {
  const where = i.lineStart === i.lineEnd ? `line ${i.lineStart + 1}` : `lines ${i.lineStart + 1}-${i.lineEnd + 1}`;
  const facts = [
    `File: \`${i.path}\` (${where})${i.symbol ? `, in \`${i.symbol}\`` : ''}. ${i.kind === 'created' ? 'This is a new file.' : 'This file was modified.'}`,
  ];
  if (i.commit) facts.push(`The agent committed it as: ${i.commit}`);
  if (i.riskLabels && i.riskLabels.length) facts.push(`Automatic checks flagged: ${i.riskLabels.join(', ')}`);
  const block = (title, text) => (text ? `\n${title}\n${fenced(text)}\n` : '');
  return `${INSTRUCTIONS}\n\n${facts.join('\n')}\n`
    + block('Code just before the change:', parts.before)
    + (i.kind === 'created' ? '' : block('Lines the agent removed:', parts.oldText || ''))
    + block(i.kind === 'created' ? 'The new file:' : 'Lines the agent added:', parts.newText || '')
    + block('Code just after the change:', parts.after);
}

function buildExplainPrompt(input) {
  const i = { ...input, riskLabels: input.riskLabels || [] };
  const parts = { before: i.before || '', after: i.after || '', oldText: i.oldText || '', newText: i.newText || '' };
  const size = p => p.before.length + p.after.length + p.oldText.length + p.newText.length;
  const avail = MAX_PROMPT_CHARS - render(i, { before: '', after: '', oldText: '', newText: '' }).length - 200;
  if (size(parts) > avail) {
    const code = parts.oldText.length + parts.newText.length;
    if (code <= avail) {
      const each = Math.floor((avail - code) / 2);
      parts.before = cut(parts.before, each, true);
      parts.after = cut(parts.after, each, false);
    } else {
      parts.before = parts.before ? `${CUT}\n` : '';
      parts.after = parts.after ? `${CUT}\n` : '';
      const room = avail - parts.before.length - parts.after.length;
      const half = Math.floor(room / 2);
      const oldMax = parts.oldText.length < half ? parts.oldText.length : (parts.newText.length < half ? room - parts.newText.length : half);
      parts.oldText = cut(parts.oldText, oldMax, false);
      parts.newText = cut(parts.newText, room - parts.oldText.length, false);
    }
  }
  const out = render(i, parts);
  return out.length > MAX_PROMPT_CHARS ? out.slice(0, MAX_PROMPT_CHARS) : out;
}

// ---- answer safety ----
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function cleanProse(text) {
  const spans = [];
  let s = text.replace(/(`+)([\s\S]*?)\1/g, m => `\u0000${spans.push(m) - 1}\u0000`);
  s = s
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm, '')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/!\[([^\]\n]*)\]\[[^\]\n]*\]/g, '$1')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
    .replace(/<(?:[a-z][a-z0-9+.-]*):[^>\s]*>/gi, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\b(?:command:|file:\/\/|vscode:\/\/|data:)\S*/gi, '')
    .replace(/!\[/g, '[');
  return s.replace(/\u0000(\d+)\u0000/g, (_, n) => spans[Number(n)]);
}

function sanitizeExplanation(md) {
  let text = String(md || '').replace(/\u0000/g, '').replace(/\r\n/g, '\n');
  const long = text.length > MAX_ANSWER_CHARS;
  if (long) text = text.slice(0, MAX_ANSWER_CHARS);
  const out = [];
  let prose = [], fence = null;
  const flush = () => { if (prose.length) out.push(cleanProse(prose.join('\n'))); prose = []; };
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line);
    if (fence) {
      out.push(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !line.trim().slice(m[1].length).trim()) fence = null;
    } else if (m) {
      flush(); out.push(line); fence = m[1];
    } else prose.push(line);
  }
  flush();
  return out.join('\n') + (long ? '\n\n_[answer cut]_' : '');
}

function explainKey(root, rel, oldText, newText) {
  return crypto.createHash('sha1').update([root, rel, oldText, newText].join('\0')).digest('hex');
}

module.exports = { buildExplainPrompt, contextAround, sanitizeExplanation, explainKey, MAX_PROMPT_CHARS, MAX_ANSWER_CHARS };
