import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bullets, dryRunOf } from '../src/actions';
import { inlinePanel, localExample } from '../src/panel';
import { canAsk, isHidden, story, Tour, type TourStep } from '../src/tour';

const step = (extra: Partial<TourStep> = {}): TourStep => ({ path: 'a.ts', start: 1, end: 3, ...extra });

test('a step with ask starts hidden and reveal flips it once', () => {
  let changes = 0;
  const t = new Tour(() => changes++);
  t.start('T', [step({ ask: 'What comes out?', explain: ['x'] }), step()]);
  t.index = 0;
  assert.equal(isHidden(t.steps[0]), true);
  assert.equal(t.reveal(), true);
  assert.equal(isHidden(t.steps[0]), false);
  assert.equal(changes, 2);
  assert.equal(t.reveal(), false);
  assert.equal(changes, 2);
});

test('reveal does nothing without a current question', () => {
  const t = new Tour(() => {});
  assert.equal(t.reveal(), false);
  t.start('T', [step()]);
  assert.equal(t.reveal(), false);
  t.index = 0;
  assert.equal(t.reveal(), false);
});

test('ask needs an example or bullets; a generated summary is not enough', () => {
  assert.equal(canAsk(step({ explain: ['x'] })), true);
  assert.equal(canAsk(step({ example: { say: 'a = 1', rows: [] } })), true);
  assert.equal(canAsk(step({ summary: { heading: 'What changed', bullets: ['+2 lines'] } })), false);
  assert.equal(canAsk(step({ explain: [] })), false);
});

test('story keeps one line, capped at 200', () => {
  assert.deepEqual(story({ from: ' a\n b ', ask: '' }), { from: 'a b' });
  assert.equal(story({ ask: 'x'.repeat(300) }).ask!.length, 200);
  assert.deepEqual(story({ ask: '\t  ', from: {} }), {});
});

test('scenario lives with the tour and goes when it stops', () => {
  const t = new Tour(() => {});
  t.start('T', [step()], 'manual', 'Ana buys 2 mugs');
  assert.equal(t.summary()!.scenario, 'Ana buys 2 mugs');
  t.stop();
  assert.equal(t.scenario, '');
  assert.equal(t.summary(), null);
});

test('revealed steps stay revealed on revisit and a new tour starts hidden', () => {
  const t = new Tour(() => {});
  t.start('T', [step({ ask: 'Why?', explain: ['x'] }), step()]);
  t.index = 0;
  t.reveal();
  t.index = 1;
  t.index = 0;
  assert.equal(isHidden(t.steps[0]), false);
  t.start('T again', [step({ ask: 'Why?', explain: ['x'] })]);
  t.index = 0;
  assert.equal(isHidden(t.steps[0]), true);
  assert.ok(!('scenario' in t.summary()!));
});

test('dryRunOf preserves all 8 rows, repeated lines, overrides, and compact display never drops replay steps', () => {
  const rows = [
    { line: 10, what: 'init', value: 'total = 0' },
    { line: 12, what: 'loop 1', value: 'total = 10' },
    { line: 12, what: 'loop 2', value: 'total = 25' },
    { line: 14, what: 'tax', value: 'tax = 2.5' },
    { line: 15, what: 'raw', value: '27.5' },
    { line: 16, what: 'round', value: 'total = 28' },
    { line: 17, what: 'flag', value: 'ok = true' },
    { line: 18, what: 'done', value: '28' },
  ];
  const s = step({
    start: 10,
    end: 13,
    explain: ['Short inline summary.'],
    example: { say: 'items = [10, 15]', rows, result: '28' },
  });
  const local = localExample(s.example, s.start, s.end);
  assert.equal(local?.rows.length, 3);
  inlinePanel({ explain: s.explain, example: local });
  // Compact panel rendering must not mutate stored rows for Dry run.
  assert.equal(s.example!.rows.length, 8);
  const run = dryRunOf(s)!;
  assert.equal(run.inputs, 'items = [10, 15]');
  assert.equal(run.steps.length, 8);
  assert.deepEqual(run.steps[0], { line: 10, values: { total: '0' }, note: 'init' });
  assert.deepEqual(run.steps[1], { line: 12, values: { total: '10' }, note: 'loop 1' });
  assert.deepEqual(run.steps[2], { line: 12, values: { total: '25' }, note: 'loop 2' });
  assert.deepEqual(run.steps[4], { line: 15, values: { value: '27.5' }, note: 'raw' });
  assert.equal(run.output, '28');

  const noSay = dryRunOf(step({ example: { rows: [{ line: 5, what: 'set', value: 'x = 1' }] } }))!;
  assert.equal(noSay.inputs, 'No starting values supplied.');

  const explicit = { inputs: { a: 1 }, steps: [{ line: 2, values: { a: 2 } }], output: 2 };
  assert.equal(dryRunOf(step({ dryRun: explicit, example: { say: 'ignored', rows } })), explicit);
  assert.equal(dryRunOf(step({ explain: ['Only prose'] })), undefined);
});

test('bullets keeps full explanation text beyond 140 characters without ellipsis truncation', () => {
  const long =
    '`enclosingDefinition` skips anything that does not contain both lines, then keeps the smallest match. The assistant gets its name and bounds back.';
  assert.ok(long.length > 140);
  assert.deepEqual(bullets({ explain: [long, 'Second sentence.', 'Third sentence.'] }, 'explain'), [
    long,
    'Second sentence.',
    'Third sentence.',
  ]);
});
