'use strict';
// What "Why?" prefills into the chat pane for a change.

const MAX_PROMPT_CHARS = 24000;
const CUT = '[cut]';

const DEFAULT_INSTRUCTIONS = [
  'Do not modify any files. Explain this change in simple, plain terms so I can review it:',
  '',
  '1. **Why it is here:** Explain why this specific code/function exists here. If the reason cannot be confirmed from the codebase, say "Unclear from the code".',
  '2. **What it does:** Walk through what this change does in plain language.',
  '3. **Role in the overall changes:** Explain how this piece fits into the broader changes in this file/repo and what calls or depends on it.',
  '4. **Dry run:** Trace a small, concrete example input step by step (showing before vs. after if modified).',
  '5. **Visual flow (if helpful):** Include a short ASCII or Mermaid flowchart/diagram if branching, state transitions, or data flow are non-trivial.',
  '6. **Watch out for:** Call out edge cases, subtle side effects, or risks (or say "Nothing notable").',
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
  const instructions = (i.instructions && String(i.instructions).trim()) || DEFAULT_INSTRUCTIONS;
  const where = i.lineStart === i.lineEnd ? `line ${i.lineStart + 1}` : `lines ${i.lineStart + 1}-${i.lineEnd + 1}`;
  const facts = [
    `File: \`${i.path}\` (${where})${i.symbol ? `, in \`${i.symbol}\`` : ''}. ${i.kind === 'created' ? 'This is a new file.' : 'This file was modified.'}`,
  ];
  if (i.commit) facts.push(`The agent committed it as: ${i.commit}`);
  if (i.otherFiles && i.otherFiles.length) facts.push(`Other changed files in this review: ${i.otherFiles.join(', ')}`);
  if (i.riskLabels && i.riskLabels.length) facts.push(`Automatic checks flagged: ${i.riskLabels.join(', ')}`);
  const block = (title, text) => (text ? `\n${title}\n${fenced(text)}\n` : '');
  return `${instructions}\n\n${facts.join('\n')}\n`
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

module.exports = { buildExplainPrompt, contextAround, DEFAULT_INSTRUCTIONS, MAX_PROMPT_CHARS };
