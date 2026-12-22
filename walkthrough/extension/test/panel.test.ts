import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { chip, hasExampleAnswer, inline, inlinePanel, localExample, splitValues, wrap } from '../src/panel';
import type { Example } from '../src/example';

/** What the user reads: tags gone, entities decoded. */
function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Cursor's sanitizer keeps a span's style only in exactly this shape. */
const ALLOWED_STYLE = /^(color\:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(background-color\:(#[0-9a-fA-F]+|var\(--vscode(-[a-zA-Z0-9]+)+\));)?(border-radius:[0-9]+px;)?$/;

function styles(html: string): string[] {
  return [...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
}

function assertNoTable(md: string): void {
  assert.ok(!md.includes('<pre>'), md);
  assert.ok(!/[┌┬┐├┼┤└┴┘│]/.test(md), md);
  assert.ok(!/\bLINE\b/.test(text(md)), md);
}

describe('inline panel formatting and escaping', () => {
  test('authored prose sits in <code> without bullets, chips inline code, and renders every item in full', () => {
    const out = inlinePanel({ explain: ['Trims `email` first.', 'Returns the normalized user.', 'Callers reuse it directly.'] });
    assert.ok(!out.body.includes('- '), out.body);
    assertNoTable(out.body);
    assert.match(
      out.body,
      /^<code>Trims <span style="[^"]+"> <code>email<\/code> <\/span> first\. Returns the normalized user\. Callers reuse it directly\.<\/code>$/,
    );
    assert.equal(out.lines, 1);
  });

  test('prose HTML is escaped; markdown in prose still works', () => {
    assert.equal(inline('Map<string, User> & **bold**'), 'Map&lt;string, User&gt; &amp; **bold**');
  });

  test('chip content is verbatim: no emphasis, links or tags', () => {
    const c = chip('a*b*_c_ <b> [x](y) https://e.io');
    assert.ok(!/[*_<>\[\]()]/.test(c.replace(/<\/?(span|code)[^>]*>/g, '')), c);
    assert.equal(text(c).trim(), 'a*b*_c_ <b> [x](y) https://e.io');
  });

  test('long code becomes several chips split at spaces, so the line can wrap', () => {
    const code = 'chosen run → history → source iterator → batch iterator [LAZY]';
    const c = chip(code);
    const pieces = [...c.matchAll(/<code>(.*?)<\/code>/g)].map((m) => text(m[1]));
    assert.ok(pieces.length > 1, c);
    assert.ok(pieces.every((p) => [...p].length <= 40), pieces.join(' | '));
    assert.equal(pieces.join(' '), code);
    assert.equal((chip('short = 1').match(/<span/g) ?? []).length, 1);
  });

  test('code spans follow CommonMark: longer fences, one padding space stripped, lone ticks kept', () => {
    assert.equal(text(inline('use `` a`b `` here')), 'use  a`b  here');
    assert.equal(text(inline('a lone ` tick')), 'a lone ` tick');
    assert.equal(text(inline('empty `` stays')), 'empty `` stays');
    assert.equal((inline('`x` and `y`').match(/<code>/g) ?? []).length, 2);
  });

  test('every style survives the sanitizer', () => {
    const out = inlinePanel({
      from: 'main() calls helper',
      ask: 'What happens to `a`?',
      hidden: true,
      example: { say: 'a = 1, b = 2', rows: [{ line: 3, what: 'x', value: '1' }], result: '`1`' },
    });
    const all = styles(out.body);
    assert.ok(all.length >= 4);
    for (const s of all) assert.match(s, ALLOWED_STYLE);
  });

  test('starting values split outside brackets and quotes; wrap cuts long words', () => {
    assert.deepEqual(splitValues('a = 1, b = [1, 2]; c = "x, y"'), ['a = 1', 'b = [1, 2]', 'c = "x, y"']);
    assert.deepEqual(wrap('aaaaaaaaaa bb', 4), ['aaaa', 'aaaa', 'aa', 'bb']);
    assert.deepEqual(wrap('one two three', 7), ['one two', 'three']);
    assert.deepEqual(wrap('', 5), ['']);
  });
});

describe('inlinePanel mode precedence and story rules', () => {
  const ex: Example = {
    say: 'subtotal = 24, code = "SAVE10"',
    rows: [
      { line: 42, what: 'take 10% off', value: 'discount = 2.4' },
      { line: 43, what: 'subtract discount', value: 'total = 21.6' },
    ],
    result: 'returns `21.6`',
  };

  test('hidden prediction shows from, say chips, and ask — never answers or tables', () => {
    const out = inlinePanel({
      from: 'checkout() passes Ana cart',
      ask: 'What does this return?',
      hidden: true,
      explain: ['Secret prose answer'],
      example: ex,
    });
    const plain = text(out.body);
    assert.match(plain, /checkout\(\) passes Ana cart/);
    assert.match(plain, /Say\**\s+subtotal = 24\s+code = "SAVE10"/);
    assert.match(plain, /What does this return\?/);
    assert.ok(!plain.includes('Secret prose answer'), plain);
    assert.ok(!plain.includes('take 10% off') && !plain.includes('21.6'), plain);
    assertNoTable(out.body);
  });

  test('revealed prediction shows from, ask, and answer without repeating say chips', () => {
    const out = inlinePanel({
      from: 'checkout() passes Ana cart',
      ask: 'What does this return?',
      hidden: false,
      explain: ['It takes 10% off and returns `21.6`.'],
      example: ex,
    });
    const plain = text(out.body);
    assert.ok(plain.indexOf('checkout() passes Ana cart') < plain.indexOf('What does this return?'));
    assert.ok(plain.indexOf('What does this return?') < plain.indexOf('It takes 10% off'));
    assert.ok(!plain.includes('Say'), plain);
    assertNoTable(out.body);
  });

  test('authored prose wins over example without table, bullets, result, or routine say dump', () => {
    const out = inlinePanel({
      from: 'parseStackTrace collected two frames.',
      explain: ['The caller comes first.', 'Adjacent duplicates are collapsed before matching.'],
      example: ex,
    });
    const plain = text(out.body);
    assert.ok(plain.includes('The caller comes first. Adjacent duplicates are collapsed before matching.'), plain);
    assert.ok(!plain.includes('Say') && !plain.includes('take 10% off') && !plain.includes('21.6'), plain);
    assertNoTable(out.body);
  });

  test('legacy example fallback handles what+result, value-only, say+result, ordinary say, and duplicate avoidance', () => {
    const whatAndResult = inlinePanel({ example: ex });
    assert.match(text(whatAndResult.body).trim(), /^Line 42: take 10% off\n\nreturns\s+21\.6$/);
    assertNoTable(whatAndResult.body);

    const noResult = inlinePanel({
      example: { say: 'x = 1', rows: [{ line: 10, what: 'double x', value: 'x = 2' }, { line: 11, what: 'add one', value: 'x = 3' }] },
    });
    assert.equal(text(noResult.body), 'Line 10: double x\n\nAfter line 11: x = 3');

    const resultOnlyFromEmptyRows = inlinePanel({ example: { say: 'x = 1', rows: [], result: 'returns `42`' } });
    assert.match(text(resultOnlyFromEmptyRows.body).trim(), /^returns\s+42$/);

    const sayOnly = inlinePanel({ example: { say: 'x = 1', rows: [] } });
    assert.match(text(sayOnly.body).trim(), /Say\**\s+x = 1$/);

    const dupResult = inlinePanel({ example: { rows: [{ line: 5, what: 'returns 42', value: '42' }], result: 'returns 42' } });
    assert.equal(text(dupResult.body), 'Line 5: returns 42');

    const longLegacy = inlinePanel({
      example: { rows: [{ line: 9, what: 'w'.repeat(200), value: 'v'.repeat(200) }] },
    });
    const parts = text(longLegacy.body).split('\n\n');
    assert.equal(parts[0], `Line 9: ${'w'.repeat(200)}`);
    assert.equal(parts[1], `After line 9: ${'v'.repeat(200)}`);
  });

  test('generated summary preserves first informative item and flagged Check item', () => {
    const out = inlinePanel({
      heading: 'What changed',
      explain: [
        '**Inside** `run()`',
        '**Added** line 11: `b = 1`',
        '… and 2 more changed lines',
        '**Check** line 12: secrets, shell/eval, destructive SQL, debug leftovers or TODOs',
      ],
    });
    const plain = text(out.body);
    assert.ok(plain.includes('Inside') && plain.includes('**Check** line 12'), plain);
    assert.ok(!plain.includes('Added line 11'), plain);
    assert.ok(!out.body.includes('- '), out.body);
  });

  test('from-only and empty/note-only states behave cleanly', () => {
    assert.equal(text(inlinePanel({ from: 'called by main()' }).body).trim(), 'called by main()');
    assert.deepEqual(inlinePanel({}), { body: '', lines: 0 });
    assert.deepEqual(inlinePanel({ explain: ['  '] }), { body: '', lines: 0 });
  });

  test('changing unused or hidden fields does not change estimated lines', () => {
    const a = inlinePanel({ from: 'step 1', ask: 'Q?', hidden: true, explain: ['short'], example: ex });
    const b = inlinePanel({
      from: 'step 1',
      ask: 'Q?',
      hidden: true,
      explain: ['a very long hidden answer that wraps across many lines in the explanation panel if rendered '.repeat(4)],
      example: { say: ex.say, rows: Array.from({ length: 8 }, (_, i) => ({ line: i + 1, what: 'long step description '.repeat(4), value: 'v' })), result: 'long result' },
    });
    assert.equal(a.lines, b.lines);
    assert.equal(a.body, b.body);
  });

  test('story and row fields treat brackets, backticks, HTML, and commands literally', () => {
    const malicious = '<b>tag</b> `cmd` *em* [link](command:evil) && rm -rf /';
    const out = inlinePanel({
      from: malicious,
      ask: malicious,
      example: { say: malicious, rows: [{ line: 5, what: malicious, value: malicious }] },
    });
    assert.ok(!out.body.includes('<b>') && !out.body.includes('[link](') && !out.body.includes('*em*') && !out.body.includes('`cmd`'), out.body);
    assert.ok(text(out.body).includes(malicious), text(out.body));
    for (const s of styles(out.body)) assert.match(s, ALLOWED_STYLE);
  });
});

describe('localExample range filtering and prediction safety', () => {
  test('foreign-only rows discard rows and aggregate result; keeps say only when present', () => {
    const orig: Example = {
      say: 'a = 1',
      rows: [{ line: 50, what: 'outside', value: 'b = 2' }],
      result: 'returns 2',
    };
    const filteredWithSay = localExample(orig, 10, 20);
    assert.deepEqual(filteredWithSay, { say: 'a = 1', rows: [] });
    assert.equal(hasExampleAnswer(filteredWithSay), false);
    // Does not mutate original
    assert.equal(orig.rows.length, 1);

    const noSayForeign = localExample({ rows: [{ line: 50, what: 'outside', value: '2' }], result: 'returns 2' }, 10, 20);
    assert.equal(noSayForeign, undefined);
  });

  test('mixed-range rows keep in-range rows and omit aggregate result', () => {
    const orig: Example = {
      say: 'a = 1',
      rows: [
        { line: 12, what: 'inside', value: 'b = 2' },
        { line: 50, what: 'outside', value: 'c = 3' },
      ],
      result: 'returns 3',
    };
    const local = localExample(orig, 10, 20);
    assert.deepEqual(local, { say: 'a = 1', rows: [{ line: 12, what: 'inside', value: 'b = 2' }] });
    assert.equal(hasExampleAnswer(local), true);
    const plain = text(inlinePanel({ example: local }).body);
    assert.equal(plain, 'Line 12: inside\n\nAfter line 12: b = 2');
  });

  test('say-only prediction before and after reveal never uses say alone as the answer', () => {
    const sayOnlyEx: Example = { say: 'items = [1, 2]', rows: [] };
    const before = inlinePanel({ ask: 'What is returned?', hidden: true, example: sayOnlyEx });
    assert.match(text(before.body), /Say\**\s+items = \[1, 2\]/);
    assert.match(text(before.body), /What is returned\?/);

    const after = inlinePanel({ ask: 'What is returned?', hidden: false, example: sayOnlyEx });
    assert.equal(text(after.body).trim(), '**What is returned?**\n\nNo answer was supplied for these lines.');
  });
});
