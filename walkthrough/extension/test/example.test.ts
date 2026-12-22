import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { example, exampleMarkdown } from '../src/example';

describe('worked example panel', () => {
  test('say, a Line / What happens / Value table, then the result', () => {
    const ex = example(
      {
        example: {
          say: 'account.balance = 100, amount = 50',
          rows: [
            { line: 18, what: 'read the balance', value: 'balance = 100' },
            { line: 19, what: 'add the deposit', value: 'balance = 150' },
          ],
          result: '150, then the lock is let go.',
        },
      },
      'example',
    );
    assert.equal(
      exampleMarkdown(ex!),
      [
        '**Say** `account.balance = 100, amount = 50`',
        '',
        '| Line | What happens | Value |',
        '| ---: | --- | --- |',
        '| 18 | read the balance | `balance = 100` |',
        '| 19 | add the deposit | `balance = 150` |',
        '',
        '**Result:** 150, then the lock is let go.',
      ].join('\n'),
    );
  });

  test('pipes stay inside their cell; backticks get a longer fence', () => {
    const ex = example({ e: { rows: [{ line: 3, what: 'a | b', value: 'x || `y`' }], say: '`raw`' } }, 'e')!;
    const md = exampleMarkdown(ex);
    assert.match(md, /^\*\*Say\*\* `` `raw` ``/);
    assert.ok(md.includes('| 3 | a \\| b | `` x \\|\\| `y` `` |'), md);
  });

  test('rows need a real line number; text is one line; at most 8 rows preserving order and repeats', () => {
    const rows = [
      { line: 0, what: 'no line', value: '1' },
      { line: 'x', what: 'not a number', value: '1' },
      { line: 2, what: '', value: '' },
      { line: 4, what: 'two\n  lines', value: 7 },
      { line: 4, what: 'repeat same line', value: 8 },
      ...Array.from({ length: 8 }, (_, i) => ({ line: 10 + i, what: `step ${i}`, value: String(i) })),
    ];
    const ex = example({ e: { rows } }, 'e')!;
    assert.equal(ex.rows.length, 8);
    assert.deepEqual(ex.rows[0], { line: 4, what: 'two lines', value: '7' });
    assert.deepEqual(ex.rows[1], { line: 4, what: 'repeat same line', value: '8' });
    assert.deepEqual(ex.rows[7], { line: 15, what: 'step 5', value: '5' });
    assert.equal(ex.say, undefined);
    assert.equal(exampleMarkdown(ex).split('\n').filter((l) => l.startsWith('| 4 ') || l.startsWith('| 1')).length, 8);
  });

  test('text up to the server limits arrives whole', () => {
    const say = 'a'.repeat(170);
    const result = 'b '.repeat(140).trim();
    const what = 'c'.repeat(150);
    const ex = example({ e: { say, rows: [{ line: 1, what, value: '1' }], result } }, 'e')!;
    assert.equal(ex.say, say);
    assert.equal(ex.result, result);
    assert.equal(ex.rows[0].what, what);
    assert.ok(example({ e: { say: 'x'.repeat(400) } }, 'e')!.say!.endsWith('…'));
  });

  test('nothing usable means no example', () => {
    assert.equal(example({}, 'e'), undefined);
    assert.equal(example({ e: 'just text' }, 'e'), undefined);
    assert.equal(example({ e: [{ line: 1 }] }, 'e'), undefined);
    assert.equal(example({ e: { rows: [{ line: 0, what: 'x' }], result: 'only a result' } }, 'e'), undefined);
  });
});
