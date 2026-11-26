'use strict';
const test = require('node:test'), assert = require('node:assert');
const { ExplainThreads } = require('../src/explain/threads');
const { fakeComments } = require('./helpers/fake-comments');

const uri = { scheme: 'file', fsPath: '/p/m.py' }, range = { start: { line: 1 }, end: { line: 2 } };
const view = (state, title, markdown = 'x') => ({ state, title, markdown, author: 'Cursor' });

test('show creates one expanded, reply-less thread and updates it in place', () => {
  const fake = fakeComments(); const t = new ExplainThreads(fake);
  assert.equal(t.available, true);
  t.show('k', uri, range, view('loading', 'Asking Cursor…', '_waiting_'));
  t.show('k', uri, range, view('ready', 'Likely why · inferred by Cursor', '### What changed'));
  assert.equal(fake.created.length, 1);
  const th = fake.created[0];
  assert.equal(th.label, 'Likely why · inferred by Cursor'); assert.equal(th.canReply, false);
  assert.equal(th.collapsibleState, fake.CommentThreadCollapsibleState.Expanded);
  assert.equal(th.contextValue, 'agentReview.explain.ready');
  const c = th.comments[0];
  assert.equal(c.body.value, '### What changed'); assert.equal(c.body.isTrusted, false); assert.equal(c.body.supportHtml, false);
  assert.equal(c.mode, fake.CommentMode.Preview); assert.equal(c.author.name, 'Cursor');
  assert.equal(t.meta(th).key, 'k'); assert.equal(t.meta('k').state, 'ready'); assert.equal(t.meta('k').markdown, '### What changed');
});

test('show keeps the prompt for Copy and moves a thread to new lines', () => {
  const fake = fakeComments(); const t = new ExplainThreads(fake);
  t.show('k', uri, range, { ...view('pasting', 'Paste'), prompt: 'P' });
  const moved = { start: { line: 5 }, end: { line: 6 } };
  t.show('k', uri, moved, view('ready', 'Done'));
  assert.equal(fake.created[0].range, moved);
  assert.equal(t.meta('k').prompt, 'P');
});

test('closing a loading thread aborts the run; retain drops stale threads without stopping their runs and updates surviving ranges', () => {
  const fake = fakeComments(); const t = new ExplainThreads(fake); let aborted = 0;
  t.show('a', uri, range, view('loading', 'x')); t.setAbort('a', () => aborted++);
  t.show('b', uri, range, view('ready', 'x'));
  t.show('c', uri, range, view('loading', 'x')); t.setAbort('c', () => aborted++);
  t.close('a'); assert.equal(aborted, 1); assert.equal(fake.created[0].disposed, true); assert.equal(t.meta('a'), undefined);
  const moved = { start: { line: 7 }, end: { line: 8 } };
  t.retain(new Map([['b', { uri, range: moved }]]));
  assert.equal(t.meta('b').range, moved); assert.equal(fake.created[1].range, moved);
  assert.equal(t.meta('c'), undefined); assert.equal(fake.created[2].disposed, true);
  assert.equal(aborted, 1);
  t.retain(new Map());
  assert.equal(t.meta('b'), undefined);
});

test('dispose aborts every run still loading', () => {
  const fake = fakeComments(); const t = new ExplainThreads(fake); let aborted = 0;
  for (const k of ['a', 'b']) { t.show(k, uri, range, view('loading', 'x')); t.setAbort(k, () => aborted++); }
  t.dispose(); assert.equal(aborted, 2); assert.equal(fake.controllerDisposed, true);
});

test('without a Comments API it reports unavailable and does nothing', () => {
  const t = new ExplainThreads({}); assert.equal(t.available, false);
  t.show('k', uri, range, view('ready', 'x'));
  assert.equal(t.meta('k'), undefined);
  t.dispose();
});
