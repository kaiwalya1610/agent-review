'use strict';
const test = require('node:test'), assert = require('node:assert');
const { buildExplainPrompt, contextAround, DEFAULT_INSTRUCTIONS, MAX_PROMPT_CHARS } = require('../src/explain/prompt');

test('prompt carries default instructions, path, 1-based lines, symbol, old and new text, context, risks, otherFiles and commit', () => {
  const p = buildExplainPrompt({
    path: 'src/m.py', symbol: 'add', lineStart: 1, lineEnd: 1, kind: 'modified',
    oldText: '    return a - b\n', newText: '    return a + b\n', before: 'def add(a, b):\n', after: '',
    riskLabels: ['eval('], commit: null, otherFiles: ['src/app.py'],
  });
  for (const s of ['src/m.py', 'line 2', '`add`', 'return a - b', 'return a + b', 'def add(a, b):', 'eval(',
    'Why it is here', 'What it does', 'Role in the overall changes', 'Dry run', 'Visual flow',
    'Other changed files in this review: src/app.py', 'Unclear from the code', 'Do not modify any files'])
    assert.ok(p.includes(s), s);
  assert.ok(p.startsWith(DEFAULT_INSTRUCTIONS));
  assert.ok(!p.includes('lines 2-2'));
  assert.match(
    buildExplainPrompt({ path: 'a', symbol: '', lineStart: 3, lineEnd: 6, kind: 'created', oldText: '', newText: 'x\n', before: '', after: '', riskLabels: [], commit: 'abc123 add x' }),
    /lines 4-7[\s\S]*abc123 add x/,
  );
});

test('default instructions ask for before and after and a distinguishing example, never a skip decision', () => {
  for (const s of ['before and after', 'tells the old and new behavior apart', 'Combine related headings']) assert.ok(DEFAULT_INSTRUCTIONS.includes(s), s);
  assert.doesNotMatch(DEFAULT_INSTRUCTIONS, /requiresExplanation|JSON/);
});

test('prompt uses custom instructions when provided and falls back to default when blank', () => {
  const custom = buildExplainPrompt({
    instructions: 'Be super concise.',
    path: 'a.js', symbol: '', lineStart: 0, lineEnd: 0, kind: 'modified',
    oldText: 'a\n', newText: 'b\n', before: '', after: '', riskLabels: [], commit: null,
  });
  assert.ok(custom.startsWith('Be super concise.\n'));
  assert.ok(!custom.includes(DEFAULT_INSTRUCTIONS));

  const blank = buildExplainPrompt({
    instructions: '   ',
    path: 'a.js', symbol: '', lineStart: 0, lineEnd: 0, kind: 'modified',
    oldText: 'a\n', newText: 'b\n', before: '', after: '', riskLabels: [], commit: null,
  });
  assert.ok(blank.startsWith(DEFAULT_INSTRUCTIONS));
});

test('prompt never exceeds MAX_PROMPT_CHARS and says the text was cut', () => {
  const big = 'x'.repeat(40000) + '\n';
  const p = buildExplainPrompt({ path: 'a', symbol: '', lineStart: 0, lineEnd: 0, kind: 'created', oldText: '', newText: big, before: big, after: big, riskLabels: [], commit: null });
  assert.ok(p.length <= MAX_PROMPT_CHARS, String(p.length));
  assert.match(p, /\[cut\]/);
  assert.match(p, /Do not modify any files/);
});

test('contextAround returns up to n lines each side', () => {
  const t = Array.from({ length: 10 }, (_, i) => `L${i}`).join('\n') + '\n';
  assert.deepEqual(contextAround(t, 4, 5, 2), { before: 'L2\nL3\n', after: 'L6\nL7\n' });
  assert.equal(contextAround(t, 0, 0, 3).before, '');
  assert.equal(contextAround(t, 8, 9, 5).after, '');
  assert.deepEqual(contextAround(t, 4, 5, 0), { before: '', after: '' });
});
