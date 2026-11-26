'use strict';
// "Why?" through the Cursor SDK: pick the model the user asked for, run one
// read-only agent in the project, stream its answer, and stop it on request.
const { sanitizeExplanation } = require('./prompt');

const DEFAULT_MODEL = { name: 'Grok 4.7', effort: 'high', fast: true };
const READ_TOOLS = ['read', 'grep', 'glob', 'ls'];
const THROTTLE_MS = 150;
const EFFORT = /effort|reasoning|thinking/i;
const FAST = /fast/i;

const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9.]/g, '');
const names = m => [m.id, m.displayName, ...(m.aliases || [])].map(norm).filter(Boolean);
const lower = s => String(s || '').toLowerCase();

function describe(m) {
  const params = (m.parameters || []).map(p => `${p.id}: ${(p.values || []).map(v => v.value).join('/')}`);
  const variants = (m.variants || []).map(v => v.displayName).filter(Boolean);
  return [...params, ...(variants.length ? [`variants: ${variants.join(', ')}`] : [])].join('; ') || 'none';
}

function findModel(catalog, name) {
  const want = norm(name);
  const exact = catalog.find(m => names(m).includes(want));
  if (exact) return exact;
  const loose = catalog.filter(m => names(m).some(n => n.startsWith(want)));
  return loose.sort((a, b) => a.id.length - b.id.length)[0] || null;
}

// The model selection for { name, effort, fast }, or an error naming what exists.
function resolveModel(catalog, wanted) {
  const list = Array.isArray(catalog) ? catalog : [];
  const model = findModel(list, wanted.name);
  if (!model) {
    const all = list.map(m => m.displayName || m.id).slice(0, 15).join(', ');
    throw new Error(`No Cursor model matches "${wanted.name}". Available: ${all || 'none'}.`);
  }
  const title = model.displayName || model.id;
  const effort = wanted.effort ? lower(wanted.effort) : '';
  const okEffort = ps => !effort || ps.some(p => EFFORT.test(p.id) && lower(p.value) === effort);
  const okFast = ps => !wanted.fast || ps.some(p => FAST.test(p.id) && lower(p.value) === 'true');
  const label = [title, effort, wanted.fast ? 'fast' : ''].filter(Boolean).join(' · ');

  const variant = (model.variants || []).find(v => okEffort(v.params || []) && okFast(v.params || []));
  if (variant) {
    const selection = { id: model.id, params: variant.params.map(p => ({ id: p.id, value: p.value })) };
    if (variant.isMaxMode) selection.maxMode = true;
    return { selection, label };
  }

  const defs = model.parameters || [];
  const has = (re, value) => defs.find(d => re.test(d.id) && (d.values || []).some(v => lower(v.value) === value));
  const params = [];
  if (effort) {
    const d = has(EFFORT, effort);
    if (!d) throw new Error(`${title} has no effort "${wanted.effort}". Options: ${describe(model)}.`);
    params.push({ id: d.id, value: d.values.find(v => lower(v.value) === effort).value });
  }
  const fastDef = has(FAST, wanted.fast ? 'true' : 'false');
  if (wanted.fast && !fastDef) throw new Error(`${title} has no fast mode. Options: ${describe(model)}.`);
  if (fastDef) params.push({ id: fastDef.id, value: wanted.fast ? 'true' : 'false' });
  return { selection: { id: model.id, params }, label };
}

function loadSdk(requireFn = require) {
  try { return requireFn('@cursor/sdk'); } catch { return null; }
}

const stopped = () => new Error('Stopped.');

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    Promise.resolve(promise).catch(() => {});
    return Promise.reject(stopped());
  }
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(stopped());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', onAbort));
}

// One explanation: a fresh read-only agent, closed afterwards.
async function runCursor(sdk, { prompt, cwd, storeDir, selection, signal, onText }) {
  if (signal && signal.aborted) throw stopped();
  const createP = sdk.Agent.create({
    model: selection,
    mode: 'plan',
    tools: [...READ_TOOLS],
    local: { cwd, sandboxOptions: { enabled: true }, store: new sdk.JsonlLocalAgentStore(storeDir) },
  });
  let agent;
  try {
    agent = await abortable(createP, signal);
  } catch (e) {
    Promise.resolve(createP).then(a => { try { a.close(); } catch { /* already closed */ } }, () => {});
    throw e;
  }
  let run, sofar = '', last = 0, cancelled = false;
  const cancel = () => { if (run && !cancelled) { cancelled = true; run.cancel().catch(() => {}); } };
  try {
    if (signal && signal.aborted) throw stopped();
    const show = force => {
      if (!onText) return;
      const now = Date.now();
      if (!force && now - last < THROTTLE_MS) return;
      last = now;
      onText(sanitizeExplanation(sofar));
    };
    const sendP = agent.send(prompt, {
      onDelta: ({ update }) => {
        if (!update || update.type !== 'text-delta' || typeof update.text !== 'string') return;
        sofar += update.text;
        show(false);
      },
    });
    try {
      run = await abortable(sendP, signal);
    } catch (e) {
      Promise.resolve(sendP).then(r => { if (r && typeof r.cancel === 'function') r.cancel().catch(() => {}); }, () => {});
      throw e;
    }
    if (signal) {
      if (signal.aborted) { cancel(); throw stopped(); }
      signal.addEventListener('abort', cancel, { once: true });
    }
    const result = await abortable(run.wait(), signal);
    if (cancelled || result.status === 'cancelled') throw stopped();
    if (result.status === 'error') throw new Error((result.error && result.error.message) || 'Cursor could not answer.');
    const text = sanitizeExplanation(result.result || '').trim();
    if (!text) throw new Error('Cursor returned an empty answer.');
    sofar = text;
    show(true);
    return { text, model: result.model };
  } finally {
    if (signal) signal.removeEventListener('abort', cancel);
    try { agent.close(); } catch { /* already closed */ }
  }
}

module.exports = { DEFAULT_MODEL, READ_TOOLS, resolveModel, abortable, runCursor, loadSdk };
