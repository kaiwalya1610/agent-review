'use strict';
const test = require('node:test'), assert = require('node:assert');
const { DEFAULT_MODEL, READ_TOOLS, resolveModel, runCursor, loadSdk } = require('../src/explain/cursor');
const { fakeSdk, catalog } = require('./helpers/fake-cursor');

const opts = extra => ({ prompt: 'P', cwd: '/p', storeDir: '/s', selection: { id: 'grok-4.7', params: [] }, ...extra });

test('defaults are Grok 4.7, high effort, fast, read-only tools', () => {
  assert.deepEqual(DEFAULT_MODEL, { name: 'Grok 4.7', effort: 'high', fast: true });
  assert.deepEqual(READ_TOOLS, ['read', 'grep', 'glob', 'ls']);
});

test('resolveModel picks Grok 4.7 high fast from variants', () => {
  const r = resolveModel(catalog, DEFAULT_MODEL);
  assert.deepEqual(r.selection, { id: 'grok-4.7', params: [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }] });
  assert.equal(r.label, 'Grok 4.7 · high · fast');
});

test('resolveModel matches aliases and display names loosely', () => {
  assert.equal(resolveModel(catalog, { ...DEFAULT_MODEL, name: 'grok-4.7' }).selection.id, 'grok-4.7');
  assert.equal(resolveModel(catalog, { ...DEFAULT_MODEL, name: 'GROK' }).selection.id, 'grok-4.7');
});

test('resolveModel builds params from definitions when no variant matches', () => {
  const c = [{ ...catalog[1], variants: [] }];
  assert.deepEqual(resolveModel(c, DEFAULT_MODEL).selection.params, [{ id: 'reasoning_effort', value: 'high' }, { id: 'fast', value: 'true' }]);
});

test('resolveModel never drops fast or high silently', () => {
  const noFast = [{ id: 'grok-4.7', displayName: 'Grok 4.7', parameters: [{ id: 'effort', values: [{ value: 'high' }] }] }];
  assert.throws(() => resolveModel(noFast, DEFAULT_MODEL), /Grok 4\.7 has no fast mode\. Options: effort: high/);
  assert.throws(() => resolveModel(catalog, { ...DEFAULT_MODEL, effort: 'max' }), /Grok 4\.7 has no effort "max"/);
  assert.throws(() => resolveModel(catalog, { ...DEFAULT_MODEL, name: 'Grok 9' }), /No Cursor model matches "Grok 9"\. Available: GPT-5, Grok 4\.7/);
});

test('runCursor creates one read-only plan agent in the project with its store in workspace storage', async () => {
  const sdk = fakeSdk({ deltas: ['### What changed\n', 'It adds.'], result: { status: 'finished', result: '### What changed\nIt adds.', model: { id: 'grok-4.7' } } });
  const seen = [];
  const out = await runCursor(sdk, opts({ cwd: '/proj', storeDir: '/ws/cursor-agents', onText: t => seen.push(t) }));
  assert.equal(out.text, '### What changed\nIt adds.');
  assert.deepEqual(out.model, { id: 'grok-4.7' });
  const o = sdk.created[0];
  assert.deepEqual(o.tools, ['read', 'grep', 'glob', 'ls']); assert.equal(o.mode, 'plan');
  assert.deepEqual(o.model, { id: 'grok-4.7', params: [] });
  assert.equal(o.local.cwd, '/proj'); assert.equal(o.local.sandboxOptions.enabled, true); assert.equal(o.local.store.dir, '/ws/cursor-agents');
  assert.deepEqual(sdk.sent, ['P']);
  assert.equal(sdk.closed, 1); assert.equal(seen.at(-1), '### What changed\nIt adds.');
});

test('streamed partial text is sanitized', async () => {
  const sdk = fakeSdk({ deltas: ['Hi ![x](https://t.example/p.png)', ' more'], result: { status: 'finished', result: 'Hi' } });
  const seen = [];
  await runCursor(sdk, opts({ onText: t => seen.push(t) }));
  assert.ok(seen.length >= 2);
  assert.ok(seen.every(t => !t.includes('t.example')));
});

test('abort cancels the run and reports Stopped', async () => {
  const ac = new AbortController(); const sdk = fakeSdk({ hang: true });
  const p = runCursor(sdk, opts({ signal: ac.signal }));
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, /Stopped/);
  assert.equal(sdk.cancelled, 1); assert.equal(sdk.closed, 1);
  const early = new AbortController(); early.abort(); const s2 = fakeSdk();
  await assert.rejects(runCursor(s2, opts({ signal: early.signal })), /Stopped/);
  assert.equal(s2.created.length, 0);
});

test('errors and empty answers fail with their message', async () => {
  await assert.rejects(runCursor(fakeSdk({ result: { status: 'error', error: { message: 'Not authenticated' } } }), opts()), /Not authenticated/);
  await assert.rejects(runCursor(fakeSdk({ result: { status: 'finished', result: '  ' } }), opts()), /empty answer/);
  await assert.rejects(runCursor(fakeSdk({ createError: 'Model not available' }), opts()), /Model not available/);
});

test('loadSdk returns null when the package cannot load, and the real package otherwise', () => {
  assert.equal(loadSdk(() => { throw new Error('missing binary'); }), null);
  assert.equal(typeof loadSdk().Agent.create, 'function');
});
