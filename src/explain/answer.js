'use strict';
// Turns a model reply into the bounded fields the review UI shows.
const { readDiagram } = require('./diagram-data');
const { LIMITS } = require('../walkthrough/blocks');

function readQuiz(quiz) {
  if (!Array.isArray(quiz)) return [];
  const valid = (s, max) => typeof s === 'string' && s.trim() && s.length <= max;
  const questions = [];
  for (const item of quiz.slice(0, 3)) {
    const { question, options, correct, explanation } = item || {};
    if (!valid(question, 200) || !valid(explanation, 300)) continue;
    if (!Array.isArray(options) || options.length < 3 || options.length > 4 || !options.every(o => valid(o, 120))) continue;
    if (!Number.isInteger(correct) || correct < 0 || correct >= options.length) continue;
    const choices = options.map(o => o.trim());
    if (new Set(choices).size !== choices.length) continue;
    questions.push({ question: question.trim(), options: choices, correct, explanation: explanation.trim() });
  }
  return questions;
}

function readStops(stops) {
  if (!Array.isArray(stops)) return [];
  const valid = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
  const result = [];
  for (const item of stops.slice(0, LIMITS.maxStops)) {
    const { anchor, startLine, endLine, title, explanation } = item || {};
    if (!valid(anchor, LIMITS.maxId) || !valid(title, LIMITS.maxLabel) || !valid(explanation, LIMITS.maxProse)) continue;
    if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) continue;
    result.push({ anchor, startLine, endLine, title: title.trim(), explanation: explanation.trim() });
  }
  return result;
}

const parseJson = raw => {
  const s = String(raw || '').trim();
  try { return { ok: true, value: JSON.parse(s.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, '')) }; } catch {}
  const from = s.indexOf('{'), to = s.lastIndexOf('}');
  if (from < 0 || to <= from) return { ok: false };
  try { return { ok: true, value: JSON.parse(s.slice(from, to + 1)) }; } catch { return { ok: false }; }
};

// Whole-project scope: the model asks for files of the list it was given. What it names is checked against that list later.
function readRequest(raw) {
  const parsed = parseJson(raw);
  if (!parsed.ok || !Array.isArray(parsed.value?.read)) return { ok: false, error: 'Expected {"read":[...]}.' };
  const read = parsed.value.read.filter(p => typeof p?.file === 'string').slice(0, 20)
    .map(({ file, lines, symbol }) => ({ file: file.slice(0, 300), lines, symbol: typeof symbol === 'string' ? symbol.slice(0, 100) : undefined }));
  return { ok: true, read };
}

// The second round may answer, or ask once more.
function readAnswerOrRequest(raw) {
  const parsed = parseJson(raw);
  return Array.isArray(parsed.value?.read) && !parsed.value.sections ? readRequest(raw) : readAnswer(raw);
}

// With classify on, the model must also decide whether the edit deserves an explanation.
function readAnswer(raw, classify = false) {
  const parsed = parseJson(raw);
  if (!parsed.ok) return { ok: false, error: 'Expected a JSON walkthrough.' };
  const answer = parsed.value;
  if (classify && typeof answer?.requiresExplanation !== 'boolean') {
    return { ok: false, error: 'Expected a boolean requiresExplanation.' };
  }
  if (classify && answer.requiresExplanation === false) {
    return {
      ok: true, requiresExplanation: false, sections: [], steps: [],
      diagram: null, quiz: [], stops: [], followUps: [],
    };
  }
  const { sections, steps, diagram, followUps } = answer || {};
  if (!Array.isArray(sections) || sections.length < 2 || !sections.every(s => typeof s?.title === 'string' && typeof s.text === 'string' && s.text.trim())) {
    return { ok: false, error: 'Expected a detailed explanation.' };
  }
  return {
    ok: true,
    ...(classify ? { requiresExplanation: true } : {}),
    sections: sections.slice(0, 5).map(s => ({ title: s.title.slice(0, 80), text: s.text.slice(0, 1400) })),
    steps: Array.isArray(steps) && steps.every(s => typeof s === 'string') ? steps.slice(0, 5).map(s => s.slice(0, 120)) : [],
    diagram: readDiagram(diagram),
    quiz: readQuiz(answer.quiz),
    stops: readStops(answer.stops),
    followUps: Array.isArray(followUps) ? followUps.filter(q => typeof q === 'string' && q.trim()).slice(0, 3).map(q => q.trim().slice(0, 90)) : [],
  };
}

module.exports = { readAnswer, readRequest, readAnswerOrRequest };
