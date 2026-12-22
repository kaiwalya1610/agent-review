'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { learn, rematch, recent, learningState } = require('../src/learning');

const DAY = 86400000, now = 100 * DAY;
const q = (question, correct = 1) => ({ question, options: ['a', 'b', 'c'], correct, explanation: 'because' });
const change = (over = {}) => ({ root: '/p', path: 'a.js', title: 'a() · Line 2', quiz: [q('first?'), q('second?')], right: new Map(), ...over });
const add = (list, over, at = now) => learn(list, change(over), at);

test('an accepted change keeps one question: the first missed, else the first', () => {
  let { list, id } = add([]);
  assert.deepEqual(list, [{ id, root: '/p', path: 'a.js', title: 'a() · Line 2', time: now, quiz: [q('first?')], got: false }]);
  ({ list } = add([], { right: new Map([[1, false]]) }));
  assert.deepEqual([list[0].quiz[0].question, list[0].got], ['second?', false]);
  ({ list } = add([], { right: new Map([[0, false], [1, true]]) }));
  assert.equal(list[0].got, true);
});

test('accepting the same change again updates it in place and never unlearns it', () => {
  const first = add([], { right: new Map([[1, false]]) });
  const again = add(first.list, { right: new Map([[1, true]]) }, now + 5);
  const third = add(again.list, {}, now + 9);
  assert.equal(third.list.length, 1);
  assert.deepEqual([third.id, third.list[0].got, third.list[0].time], [first.id, true, now + 9]);
  assert.equal(add(third.list, { path: 'b.js' }).list.length, 2);
  assert.equal(add(third.list, { root: '/q' }).list.length, 2);
});

test('rematch marks it only for the right pick', () => {
  const { list, id } = add([]);
  assert.equal(rematch(list, id, 0)[0].got, false);
  assert.equal(rematch(list, 'nope', 1)[0].got, false);
  assert.equal(rematch(list, id, 1)[0].got, true);
  assert.equal(rematch(rematch(list, id, 1), id, 0)[0].got, true);
});

test('60 entries are kept, none older than 30 days', () => {
  let list = [];
  for (let i = 0; i < 70; i++) ({ list } = add(list, { path: `${i}.js` }, now + i));
  assert.equal(list.length, 60);
  assert.equal(list[0].path, '69.js');
  assert.equal(list.at(-1).path, '10.js');
  assert.equal(recent(list, now + 30 * DAY + 65).length, 5);
  assert.equal(add([{ ...list[0], time: now - 31 * DAY }], { path: 'x.js' }).list.length, 1);
});

test('the sidebar gets the score and the ten newest fuzzy ones', () => {
  let list = [];
  for (let i = 0; i < 14; i++) ({ list } = add(list, { path: `${i}.js`, right: new Map([[0, i < 2]]) }, now + i));
  const s = learningState(list, now + 20);
  assert.deepEqual([s.got, s.total, s.fuzzy.length, s.fuzzy[0].path, s.fuzzy[9].path], [2, 14, 10, '13.js', '4.js']);
  assert.deepEqual(Object.keys(s.fuzzy[0]).sort(), ['id', 'path', 'quiz', 'time', 'title']);
});
