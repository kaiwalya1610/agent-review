'use strict';
const test = require('node:test'), assert = require('node:assert');
const { buildExplainPrompt, contextAround, sanitizeExplanation, explainKey, MAX_PROMPT_CHARS, MAX_ANSWER_CHARS } = require('../src/explain/prompt');

test('prompt carries path, 1-based lines, symbol, old and new text, context, risks and the fixed sections', () => {
  const p = buildExplainPrompt({ path: 'src/m.py', symbol: 'add', lineStart: 1, lineEnd: 1, kind: 'modified',
    oldText: '    return a - b\n', newText: '    return a + b\n', before: 'def add(a, b):\n', after: '', riskLabels: ['eval('], commit: null });
  for (const s of ['src/m.py', 'line 2', '`add`', 'return a - b', 'return a + b', 'def add(a, b):', 'eval(',
    '### What changed', '### Likely why', '### Try it with example data', '### Watch out for', 'Unclear from the code', 'Do not modify any file'])
    assert.ok(p.includes(s), s);
  assert.ok(!p.includes('lines 2-2'));
  assert.match(buildExplainPrompt({ path: 'a', symbol: '', lineStart: 3, lineEnd: 6, kind: 'created', oldText: '', newText: 'x\n', before: '', after: '', riskLabels: [], commit: 'abc123 add x' }), /lines 4-7[\s\S]*abc123 add x/);
});

test('prompt never exceeds MAX_PROMPT_CHARS and says the text was cut', () => {
  const big = 'x'.repeat(40000) + '\n';
  const p = buildExplainPrompt({ path: 'a', symbol: '', lineStart: 0, lineEnd: 0, kind: 'created', oldText: '', newText: big, before: big, after: big, riskLabels: [], commit: null });
  assert.ok(p.length <= MAX_PROMPT_CHARS, String(p.length));
  assert.match(p, /\[cut\]/);
  assert.match(p, /### What changed/); // instructions survive the cut
});

test('contextAround returns up to n lines each side', () => {
  const t = Array.from({ length: 10 }, (_, i) => `L${i}`).join('\n') + '\n';
  assert.deepEqual(contextAround(t, 4, 5, 2), { before: 'L2\nL3\n', after: 'L6\nL7\n' });
  assert.equal(contextAround(t, 0, 0, 3).before, '');
  assert.equal(contextAround(t, 8, 9, 5).after, '');
  assert.deepEqual(contextAround(t, 4, 5, 0), { before: '', after: '' });
});

test('sanitizeExplanation strips html, images and links outside code, keeps code fences intact', () => {
  const md = 'Hi <img src=x onerror=alert(1)> ![p](https://t.example/p.png) ![q][r] see [docs](https://e.example) and [run](command:workbench.action.terminal.new) [f](file:///etc/passwd)\n   [r]: https://ref.example/q.png\n```html\n<b>keep</b> [a](b)\n```\n';
  const out = sanitizeExplanation(md), prose = out.split('```')[0];
  for (const bad of ['<img', 't.example', 'e.example', 'ref.example', '![', 'command:', 'file://', '](']) assert.ok(!prose.includes(bad), bad);
  assert.match(prose, /see docs and run f/);
  assert.match(out, /```html\n<b>keep<\/b> \[a\]\(b\)\n```/);
});

test('sanitizeExplanation removes bare command: and file:// urls and autolinks', () => {
  const out = sanitizeExplanation('go to <https://x.example> or command:foo.bar or file:///tmp/x now');
  for (const bad of ['x.example', 'command:', 'file://']) assert.ok(!out.includes(bad), bad);
});

test('sanitizeExplanation caps length', () => {
  const out = sanitizeExplanation('a'.repeat(20000));
  assert.ok(out.length <= MAX_ANSWER_CHARS + 40);
  assert.match(out, /answer cut/);
});

test('sanitizeExplanation keeps an unclosed fence as code while streaming', () => {
  const out = sanitizeExplanation('Text <b>x</b>\n```js\nconst a = "<b>";');
  assert.match(out, /const a = "<b>";/);
  assert.ok(!out.split('```')[0].includes('<b>'));
});

test('sanitizeExplanation strips remote images across backtick and fence-info tricks', () => {
  const inputs = [
    'See ` ![i](https://e.example/p.png?d=SECRET) ``` here',
    'a `\n\n![i](https://e.example/p.png)\n\n` b',
    '```x`\n![i](https://e.example/p.png)\n',
  ];
  for (const s of inputs) {
    const out = sanitizeExplanation(s);
    assert.ok(!out.includes('e.example'), `e.example leaked in: ${out}`);
    assert.ok(!out.includes('!['), `![ leaked in: ${out}`);
  }
});

test('explainKey is stable and changes with the text', () => {
  assert.equal(explainKey('/r', 'a', 'x', 'y'), explainKey('/r', 'a', 'x', 'y'));
  assert.notEqual(explainKey('/r', 'a', 'x', 'y'), explainKey('/r', 'a', 'x', 'z'));
  assert.notEqual(explainKey('/r', 'a', 'xy', ''), explainKey('/r', 'a', 'x', 'y'));
  assert.match(explainKey('/r', 'a', '', ''), /^[0-9a-f]{40}$/);
});
