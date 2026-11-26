'use strict';
const test = require('node:test'), assert = require('node:assert');
const { DEFAULT_MODEL, READ_TOOLS, resolveModel, abortable, runCursor, loadSdk } = require('../src/explain/cursor');
const { fakeSdk, catalog, sleep } = require('./helpers/fake-cursor');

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

test('abortable rejects on abort and runCursor cleans up stalled create, send, and slow cancel', async () => {
  const ac = new AbortController();
  const ap = abortable(new Promise(() => {}), ac.signal);
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(ap, /Stopped\./);

  // Abort while Agent.create is pending -> closes the agent when it arrives
  let releaseCreate;
  const s1 = fakeSdk({ hangCreate: new Promise(r => { releaseCreate = r; }) });
  const c1 = new AbortController();
  const p1 = runCursor(s1, opts({ signal: c1.signal }));
  setTimeout(() => c1.abort(), 15);
  await assert.rejects(p1, /Stopped\./);
  releaseCreate();
  await sleep(10);
  assert.equal(s1.closed, 1);

  // Abort while agent.send is pending -> cancels the run and closes the agent when send resolves
  let releaseSend;
  const s2 = fakeSdk({ hangSend: new Promise(r => { releaseSend = r; }) });
  const c2 = new AbortController();
  const p2 = runCursor(s2, opts({ signal: c2.signal }));
  setTimeout(() => c2.abort(), 15);
  await assert.rejects(p2, /Stopped\./);
  releaseSend();
  await sleep(10);
  assert.equal(s2.cancelled, 1);
  assert.equal(s2.closed, 1);

  // Abort while run.wait hangs and run.cancel itself is slow -> rejects immediately
  const s3 = fakeSdk({ hang: true, cancelDelay: 500 });
  const c3 = new AbortController();
  const t0 = Date.now();
  const p3 = runCursor(s3, opts({ signal: c3.signal }));
  setTimeout(() => c3.abort(), 15);
  await assert.rejects(p3, /Stopped\./);
  assert.ok(Date.now() - t0 < 250);
  assert.equal(s3.cancelled, 1);
  assert.equal(s3.closed, 1);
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
