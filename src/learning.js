'use strict';
// What the reader has and has not understood among the changes they accepted. Plain functions over an array.
const crypto = require('crypto');

const LEARNING_KEY = 'agentReview.learning';
const KEPT = 60, DAYS = 30 * 86400000;

const recent = (list, now) => list.filter(e => now - e.time <= DAYS).sort((a, b) => b.time - a.time).slice(0, KEPT);

// `right` says, by question index, whether that question was ever answered right; unanswered ones are absent.
function learn(list, { root, path, title, quiz, right }, now) {
  // The first question names the change, so accepting it again finds the same entry whatever was picked.
  const id = crypto.createHash('sha1').update([root, path, quiz[0].question].join('\0')).digest('hex').slice(0, 16);
  const got = quiz.some((_, i) => right.get(i)) || list.some(e => e.id === id && e.got);
  const keep = quiz.find((_, i) => right.get(i) === false) || quiz[0];
  const entry = { id, root, path, title, time: now, quiz: [keep], got };
  return { id, list: recent([entry, ...list.filter(e => e.id !== id)], now) };
}

const rematch = (list, id, pick) => list.map(e => e.id === id && pick === e.quiz[0].correct ? { ...e, got: true } : e);

function learningState(list, now) {
  const all = recent(list, now);
  return {
    got: all.filter(e => e.got).length,
    total: all.length,
    fuzzy: all.filter(e => !e.got).slice(0, 10).map(({ id, path, title, time, quiz }) => ({ id, path, title, time, quiz })),
  };
}

module.exports = { LEARNING_KEY, learn, rematch, recent, learningState };
