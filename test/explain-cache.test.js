'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { ExplainCache } = require('../src/explain/cache');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-cache-')));

test('cache persists across instances with 0600 and evicts the oldest past 200', async () => {
  const file = path.join(tmp(), 'store', 'explanations.json');
  const c = new ExplainCache(file); await c.load();
  for (let i = 0; i < 201; i++) await c.set(`k${i}`, { markdown: `m${i}`, provider: 'cursor' });
  const d = new ExplainCache(file); await d.load();
  assert.equal(d.get('k0'), undefined);
  assert.equal(d.get('k200').markdown, 'm200'); assert.equal(d.get('k200').provider, 'cursor'); assert.ok(d.get('k200').time > 0);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(ExplainCache.MAX, 200);
});

test('setting a key again refreshes it, and delete removes it', async () => {
  const file = path.join(tmp(), 'explanations.json');
  const c = new ExplainCache(file); await c.load();
  await c.set('a', { markdown: '1', provider: 'cursor' }); await c.set('a', { markdown: '2', provider: 'pasted' });
  assert.equal(c.get('a').markdown, '2');
  await c.delete('a');
  const d = new ExplainCache(file); await d.load(); assert.equal(d.get('a'), undefined);
});

test('cache survives a missing or corrupt file', async () => {
  const file = path.join(tmp(), 'explanations.json'); fs.writeFileSync(file, '{oops');
  const c = new ExplainCache(file); await c.load(); assert.equal(c.get('x'), undefined);
  const m = new ExplainCache(path.join(tmp(), 'none', 'explanations.json')); await m.load(); assert.equal(m.get('x'), undefined);
});

test('a failed write does not break later writes', async () => {
  const file = path.join(tmp(), 'explanations.json');
  const c = new ExplainCache(file); await c.load();
  fs.mkdirSync(`${file}.tmp`, { recursive: true });
  await assert.rejects(c.set('a', { markdown: '1', provider: 'cursor' }));
  fs.rmdirSync(`${file}.tmp`);
  await c.set('b', { markdown: '2', provider: 'cursor' });
  const d = new ExplainCache(file); await d.load();
  assert.equal(d.get('b').markdown, '2');
});
