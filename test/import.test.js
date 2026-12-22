'use strict';
const test = require('node:test'), assert = require('node:assert');
const { validateBlock, validateExampleImport, copyExampleJson, LIMITS } = require('../src/walkthrough/blocks');
const { createLedger } = require('../src/walkthrough/evidence');

// Canonical fixture from plan §8.2 (block fragment only).
const THRESHOLD_BLOCK = {
  id: 'amount-range',
  type: 'threshold',
  label: 'Try the same amount on both sides',
  refs: ['e1', 'e2'],
  field: 'amount',
  input: 750,
  before: { op: '>=', bound: 1000 },
  after: { op: '>=', bound: 500 },
};

// Canonical detached example from plan §8.4.
const DETACHED_QUEUE_EXAMPLE = {
  version: 1,
  kind: 'example',
  block: {
    id: 'queue-1',
    type: 'trace',
    label: 'Which items reach the unread queue?',
    refs: [],
    inputs: {
      items: [
        { id: 'A', unread: true },
        { id: 'B', unread: false },
        { id: 'C', unread: true },
      ],
    },
    recipe: { name: 'filterQueue', flag: 'unread', value: 'id' },
  },
};

test('T5.01: canonical §8.2 threshold and §8.4 queue blocks validate cleanly', () => {
  const allowedRefs = new Set(['e1', 'e2']);
  assert.equal(validateBlock(THRESHOLD_BLOCK, { allowedRefs }).ok, true);

  const detRes = validateExampleImport(JSON.stringify(DETACHED_QUEUE_EXAMPLE));
  assert.equal(detRes.ok, true);
  assert.equal(detRes.preview.frameCount, 6);
  assert.equal(detRes.preview.hasBindings, false);
  assert.equal(detRes.block.type, 'trace');

  // Source-bound variant validates against ledger.
  const ledger = createLedger();
  ledger.issue({ id: 'eGuard', kind: 'source', rel: 'inbox.js', side: 'new', startLine: 4, endLine: 4, text: 'if (it.unread)' });
  ledger.issue({ id: 'eAppend', kind: 'source', rel: 'inbox.js', side: 'new', startLine: 5, endLine: 5, text: 'q.push(it.id);' });
  const bound = validateBlock({
    id: 'queue-bound', type: 'trace', label: 'Queue', refs: ['eGuard', 'eAppend'],
    inputs: DETACHED_QUEUE_EXAMPLE.block.inputs,
    recipe: { name: 'filterQueue', flag: 'unread', value: 'id', bindings: { guard: { ref: 'eGuard', line: 4 }, append: { ref: 'eAppend', line: 5 } }, predictItemId: 'B' },
  }, { ledger, allowedRefs: new Set(['eGuard', 'eAppend']), stopSpan: { startLine: 3, endLine: 5 } });
  assert.equal(bound.ok, true);
  assert.equal(bound.block.frames.length, 6);
});

test('T5.01 & T5.09: rejects oversized, deep, unsafe keys, unknown recipes, refs in detached examples, and bad trees', () => {
  // Oversized checked BEFORE JSON.parse.
  assert.equal(validateExampleImport('x'.repeat(LIMITS.maxArtifactBytes + 1)).ok, false);
  // Malformed JSON.
  assert.equal(validateExampleImport('{not json').ok, false);
  // Unsafe __proto__ key.
  assert.equal(validateExampleImport('{"version":1,"kind":"example","block":{"__proto__":{}}}').ok, false);
  // Nesting > 12.
  let nested = 1;
  for (let i = 0; i < 15; i++) nested = { a: nested };
  assert.equal(validateExampleImport(JSON.stringify(nested)).ok, false);
  // Unknown recipe.
  const badRecipe = structuredClone(DETACHED_QUEUE_EXAMPLE);
  badRecipe.block.recipe.name = 'evalCode';
  assert.equal(validateExampleImport(JSON.stringify(badRecipe)).ok, false);
  // External refs forbidden in detached example.
  const withRefs = structuredClone(DETACHED_QUEUE_EXAMPLE);
  withRefs.block.refs = ['e1'];
  assert.equal(validateExampleImport(JSON.stringify(withRefs)).ok, false);
  // Source bindings forbidden in detached example.
  const withBind = structuredClone(DETACHED_QUEUE_EXAMPLE);
  withBind.block.recipe.bindings = { guard: { ref: 'e1', line: 4 }, append: { ref: 'e2', line: 5 } };
  assert.equal(validateExampleImport(JSON.stringify(withBind)).ok, false);
  // Disagreement between recipe and supplied frames/output rejected.
  const disagree = structuredClone(DETACHED_QUEUE_EXAMPLE.block);
  disagree.output = { queue: ['WRONG'], count: 99 };
  assert.equal(validateBlock(disagree, { detached: true }).ok, false);
  // Non-finite number rejected.
  assert.equal(validateBlock({ ...THRESHOLD_BLOCK, input: Infinity }, { allowedRefs: new Set(['e1', 'e2']) }).ok, false);
  // Self-cycling tree rejected.
  assert.equal(validateBlock({
    id: 't1', type: 'trace', label: 'Bad tree', refs: [], inputs: {},
    frames: [{ id: 'f1', structures: [{ id: 'tr', kind: 'tree', label: 'T', value: { root: 'a', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'a' }] } }] }],
  }, { detached: true }).ok, false);
});

test('T5.09: copyExampleJson strips bindings, refs, paths and notes and re-imports cleanly', () => {
  const ledger = createLedger();
  ledger.issue({ id: 'eGuard', kind: 'source', rel: 'secret/inbox.js', side: 'new', startLine: 4, endLine: 4, text: 'if (it.unread)' });
  ledger.issue({ id: 'eAppend', kind: 'source', rel: 'secret/inbox.js', side: 'new', startLine: 5, endLine: 5, text: 'q.push(it.id);' });
  const bound = validateBlock({
    id: 'queue-bound', type: 'trace', label: 'Queue', refs: ['eGuard', 'eAppend'],
    inputs: DETACHED_QUEUE_EXAMPLE.block.inputs,
    recipe: { name: 'filterQueue', flag: 'unread', value: 'id', bindings: { guard: { ref: 'eGuard', line: 4 }, append: { ref: 'eAppend', line: 5 } }, predictItemId: 'B' },
  }, { ledger, allowedRefs: new Set(['eGuard', 'eAppend']) }).block;
  const copied = copyExampleJson(bound);
  assert.ok(!copied.includes('eGuard'));
  assert.ok(!copied.includes('bindings'));
  assert.ok(!copied.includes('secret/inbox.js'));
  assert.equal(validateExampleImport(copied).ok, true);
});
