'use strict';
const { buildWalkthroughRequest, generateWalkthrough, validateEndpointUrl, readReply, messageText, SECRET_FILE, redactText, PREVIOUS_NOTE, cleanPrevious } = require('../walkthrough/agent');
const { captureHunkTarget, createLedger, isSafeRel } = require('../walkthrough/evidence');
const { findCli, findAllClis, runCli } = require('./cli');
const { readAnswer } = require('./answer');
const { buildInstructions } = require('./instructions');
const {
  LEGACY_APPROVAL_KEY,
  DEFAULT_ORDER,
  PROVIDER_META,
  isCliId,
  endpointScopeFor,
} = require('./providers');

const approvalKey = LEGACY_APPROVAL_KEY;

function changeTarget(c, ledger) {
  const t = captureHunkTarget(c);
  const evidenceIds = [];
  for (const side of ['old', 'new']) {
    const range = t[side + 'Range'], text = c.hunk[side + 'Text'];
    if (!range || !text) continue;
    const ev = ledger.issue({ kind: 'source', root: c.root, rel: c.path, side, startLine: range.startLine, endLine: range.endLine, text });
    evidenceIds.push(ev.id);
  }
  return { targetId: t.targetId, kind: t.kind, label: t.label, evidenceIds };
}

function changeRequest(c) {
  const ledger = createLedger();
  return buildWalkthroughRequest({ mode: 'change', question: 'Does this edit need explanation? If so, how does it change behavior and why does that matter?', targets: [changeTarget(c, ledger)], ledger });
}

function endpointScope(cfg, roots) {
  return endpointScopeFor(cfg.endpoint, cfg.model, roots);
}

const shortErr = (msg, fallback = 'failed') => String(msg || fallback).trim().replace(/\s+/g, ' ').slice(0, 200) || fallback;

function formatFailures(failures) {
  if (!failures.length) return 'AI could not explain this code. Try again, or check the AI tab.';
  if (failures.length === 1) return `${failures[0].label} could not explain this: ${failures[0].error}`;
  return `All enabled providers failed: ${failures.map(f => `${f.label} (${f.error})`).join('; ')}`;
}

async function pickEditorModel(vscode, context, preferred, interactive) {
  const models = await vscode.lm?.selectChatModels();
  if (!models?.length) return null;
  const access = context.languageModelAccessInformation;
  const allowed = models.filter(m => access?.canSendRequest(m) === true);
  const needle = typeof preferred === 'string' ? preferred.trim().toLowerCase() : '';
  const match = list => needle ? list.find(m => String(m.id || '').toLowerCase().includes(needle) || String(m.name || '').toLowerCase().includes(needle)) : list[0];
  return match(allowed) || (interactive ? match(models) : null) || null;
}

async function runEditorModel(vscode, model, packet, signal, timeoutMs = 45000, maxChars = 32000) {
  const cancel = new vscode.CancellationTokenSource();
  const stop = () => cancel.cancel();
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener('abort', stop);
  try {
    const message = vscode.LanguageModelChatMessage.User(JSON.stringify(packet));
    const reply = await model.sendRequest([message], {}, cancel.token);
    let text = '';
    for await (const part of reply.text) {
      text += part;
      if (text.length > maxChars) { stop(); return { ok: false, error: 'answer too large' }; }
    }
    return { ok: true, text };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    cancel.dispose();
  }
}

async function runOneProvider(id, { vscode, context, cfg, packet, validate, signal, interactive, opts }) {
  const pCfg = cfg.providers?.[id] || {};
  if (opts.round?.agent && !isCliId(id)) return { ok: false, skipped: true, error: 'has no tools for research' };
  if (id === 'openai') {
    if (!cfg.endpoint || !cfg.model) return { ok: false, skipped: true, error: 'not configured' };
    if (!cfg.authorized) return { ok: false, skipped: true, error: 'workspace access not authorized' };
    const apiKey = await context.secrets?.get('agentReview.key:' + cfg.endpoint);
    if (signal.aborted) return { ok: false, aborted: true };
    const res = await generateWalkthrough({ endpoint: cfg.endpoint, model: cfg.model, apiKey, request: packet, signal, validate, maxCalls: opts.round?.repair ? 2 : 1, timeoutMs: opts.timeoutMs, brief: opts.round?.instructions });
    if (signal.aborted) return { ok: false, aborted: true };
    if (!res.ok) return { ok: false, error: shortErr(res.error, 'request failed'), ...(res.permanent ? { permanent: true } : {}) };
    return { ok: true, result: res, provider: cfg.model || PROVIDER_META.openai.label };
  }

  if (id === 'editor') {
    const model = await pickEditorModel(vscode, context, pCfg.model, interactive);
    if (signal.aborted) return { ok: false, aborted: true };
    if (!model) return { ok: false, skipped: true, error: 'no permitted editor model' };
    const raw = await runEditorModel(vscode, model, packet, signal, opts.timeoutMs || 45000, opts.round ? 100000 : 32000);
    if (signal.aborted) return { ok: false, aborted: true };
    if (!raw.ok) return { ok: false, error: shortErr(raw.error) };
    const parsed = validate(raw.text);
    if (!parsed.ok) return { ok: false, error: shortErr(parsed.error, 'invalid answer') };
    return { ok: true, result: parsed, provider: model.name || model.id || PROVIDER_META.editor.label };
  }

  if (isCliId(id)) {
    const cli = findCli(id, opts.dirs, pCfg.binaryPath);
    if (!cli) return { ok: false, error: 'not installed' };
    let text;
    try {
      text = await runCli(cli, packet, signal, { deep: opts.deep, model: pCfg.model, timeoutMs: opts.timeoutMs, onText: opts.round?.onText, agent: opts.round?.agent });
    } catch (e) {
      if (signal.aborted) return { ok: false, aborted: true };
      return { ok: false, error: shortErr(e?.message) };
    }
    if (signal.aborted) return { ok: false, aborted: true };
    const parsed = validate(text);
    if (!parsed.ok) return { ok: false, error: shortErr(parsed.error, 'invalid answer') };
    return { ok: true, result: parsed, provider: cli.label };
  }

  return { ok: false, skipped: true, error: 'unsupported provider' };
}

// Runs the user's enabled provider chain in priority order, falling back cleanly on unavailability or error.
// Nothing is ever sent without consent, trust, and safe (non-secret) files.
// opts: { deep, dirs, timeoutMs, round }. A round replaces the instructions and reply check and adds fields to the packet:
// { instructions, validate, data, onText } for a question that may begin without any code (whole-project scope).
// With round.agent a coding-agent CLI works as an agent, with its own tools. The other providers have none and are passed over.
async function explain(vscode, context, cfg, request, signal, interactive = false, opts = {}) {
  const local = { status: 'local', message: 'Enable an AI provider to add a step-by-step explanation.' };
  if (!vscode.workspace.isTrusted) return { status: 'local', message: 'AI needs a trusted workspace.' };
  const evidence = request?.evidence || [];
  if ((!evidence.length && !opts.round) || evidence.some(e => !isSafeRel(e.rel) || SECRET_FILE.test(e.rel))) {
    return { status: 'local', message: 'No suitable code excerpt to share automatically.' };
  }
  const classify = request.mode === 'change' && !opts.deep;
  // Wrapped because the HTTP client also passes its request and ledger to the validator.
  const validate = opts.round ? opts.round.validate : raw => readAnswer(raw, classify);
  const prev = cleanPrevious(request.previous)?.previous;
  const baseInstructions = opts.round ? opts.round.instructions : buildInstructions(request.mode, opts.deep, classify);
  const packet = {
    instructions: prev ? `${baseInstructions}\n${PREVIOUS_NOTE}` : baseInstructions,
    question: redactText(request.question).text,
    ...(prev ? { previous: prev } : {}),
    ...opts.round?.data,
    evidence,
  };
  const ready = (r, provider, providerId, failures = []) => ({
    status: 'ready',
    ...(classify ? { requiresExplanation: r.requiresExplanation } : {}),
    excerpt: request.excerpt,
    sections: r.sections, steps: r.steps, diagram: r.diagram, quiz: r.quiz,
    ...(opts.deep ? { stops: r.stops } : {}),
    ...(r.read ? { read: r.read } : {}),
    ...(r.payload !== undefined ? { payload: r.payload } : {}),
    followUps: r.followUps, provider, providerId,
    ...(failures.length ? { fallbackFrom: failures } : {}),
  });
  const failed = { status: 'error', message: 'AI could not explain this code. Try again, or check the model.' };

  try {
    // New multi-provider path (used whenever readProviderConfig produced a chain/providers map).
    if (Array.isArray(cfg?.chain)) {
      if (cfg.chain.length > 0) {
        const failures = [];
        for (const id of cfg.chain) {
          if (signal.aborted) return local;
          const label = PROVIDER_META[id]?.label || id;
          let step;
          try {
            step = await runOneProvider(id, { vscode, context, cfg, packet, validate, signal, interactive, opts });
          } catch (e) {
            if (signal.aborted) return local;
            step = { ok: false, error: shortErr(e?.message) };
          }
          if (step.aborted || signal.aborted) return local;
          if (step.ok) return ready(step.result, step.provider, id, failures);
          const mark = step.permanent ? { permanent: true } : {};
          if (!step.skipped || cfg.chain.length === 1) {
            failures.push({ id, label, error: step.error || 'unavailable', ...mark });
          } else {
            failures.push({ id, label, error: step.error || 'unavailable', skipped: true, ...mark });
          }
        }
        if (failures.every(f => f.skipped)) {
          return { status: 'local', message: 'No enabled AI provider is ready. Open the AI tab to check setup.' };
        }
        return { status: 'error', message: formatFailures(failures), attempts: failures };
      }

      // No providers enabled yet: never auto-send unless legacy editor permission applies before first save.
      if (!cfg.hasSaved) {
        const model = await pickEditorModel(vscode, context, '', interactive);
        if (signal.aborted) return local;
        if (model) {
          const raw = await runEditorModel(vscode, model, packet, signal, opts.timeoutMs || 45000, opts.round ? 100000 : 32000);
          if (signal.aborted) return local;
          if (!raw.ok) return failed;
          const parsed = validate(raw.text);
          return parsed.ok ? ready(parsed, model.name || model.id, 'editor') : failed;
        }
      }
      if (cfg.approval === 'declined' || cfg.hasSaved) return local;
      const customPaths = {};
      for (const id of ['agy', 'codex', 'claude']) customPaths[id] = cfg.providers?.[id]?.binaryPath || '';
      const found = findAllClis(opts.dirs, customPaths, cfg.order || DEFAULT_ORDER);
      const installed = (cfg.order || DEFAULT_ORDER).map(id => found[id]).filter(Boolean);
      if (!installed.length) return local;
      return {
        status: 'offer',
        provider: { id: installed[0].id, label: installed[0].label },
        available: installed.map(c => ({ id: c.id, label: c.label })),
      };
    }

    // Legacy caller path (direct unit tests passing {} or { endpoint, model, authorized }).
    if (cfg?.authorized) {
      const step = await runOneProvider('openai', { vscode, context, cfg, packet, validate, signal, interactive, opts });
      if (step.aborted || signal.aborted) return local;
      if (!step.ok) return failed;
      return ready(step.result, step.provider, 'openai');
    }
    const model = await pickEditorModel(vscode, context, '', interactive);
    if (signal.aborted) return local;
    if (model) {
      const raw = await runEditorModel(vscode, model, packet, signal, opts.timeoutMs || 45000, opts.round ? 100000 : 32000);
      if (signal.aborted) return local;
      if (!raw.ok) return failed;
      const parsed = validate(raw.text);
      return parsed.ok ? ready(parsed, model.name || model.id, 'editor') : failed;
    }
    const approved = context.globalState?.get(approvalKey);
    if (approved === 'declined') return local;
    const found = findAllClis(opts.dirs);
    const installed = DEFAULT_ORDER.map(id => found[id]).filter(Boolean);
    if (!installed.length) return local;
    const chosen = installed.find(c => c.id === approved);
    if (!chosen) {
      return {
        status: 'offer',
        provider: { id: installed[0].id, label: installed[0].label },
        available: installed.map(c => ({ id: c.id, label: c.label })),
      };
    }
    const step = await runOneProvider(chosen.id, { vscode, context, cfg: { providers: {} }, packet, validate, signal, interactive, opts });
    if (step.aborted || signal.aborted) return local;
    if (!step.ok) return { status: 'error', message: `${chosen.label} could not explain this: ${step.error}` };
    return ready(step.result, step.provider, chosen.id);
  } catch {
    return failed; // Keep the local review and manual preview available on provider errors.
  }
}

// Synthetic, zero-repo ping used only when the user clicks "Test" in the AI tab.
async function testProvider(vscode, context, id, cfg, signal, opts = {}) {
  if (!vscode.workspace.isTrusted) return { ok: false, error: 'Trust this workspace first' };
  const started = Date.now();
  const done = (ok, extra = {}) => ({ ok, latencyMs: Date.now() - started, ...extra });
  const pCfg = cfg?.providers?.[id] || {};
  const packet = { instructions: 'Reply with only valid JSON: {"ok":true}', question: 'Connection check.' };

  if (id === 'openai') {
    const urlCheck = validateEndpointUrl(cfg.endpoint);
    if (!urlCheck.ok) return done(false, { error: urlCheck.error });
    if (!cfg.model) return done(false, { error: 'Model ID is required' });
    const fetchFn = opts.fetchFn || globalThis.fetch;
    if (typeof fetchFn !== 'function') return done(false, { error: 'HTTP transport unavailable' });
    const apiKey = await context.secrets?.get('agentReview.key:' + cfg.endpoint);
    if (signal?.aborted) return done(false, { error: 'Cancelled' });
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(), 20000);
    try {
      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const res = await fetchFn(urlCheck.url, {
        method: 'POST',
        headers,
        redirect: 'manual',
        body: JSON.stringify({ model: cfg.model, stream: false, messages: [{ role: 'user', content: packet.instructions }] }),
        signal: ac.signal,
      });
      if (res.status >= 300 && res.status < 400) return done(false, { error: 'Endpoint redirect rejected' });
      const { body, error } = await readReply(res, apiKey);
      if (error) return done(false, { error });
      if (!messageText(body.choices?.[0]?.message?.content)?.trim()) return done(false, { error: 'Empty response' });
      return done(true, { detail: cfg.model });
    } catch (e) {
      return done(false, { error: ac.signal.aborted ? (signal?.aborted ? 'Cancelled' : 'Timed out') : shortErr(e?.message, 'Connection failed') });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  if (id === 'editor') {
    try {
      const model = await pickEditorModel(vscode, context, pCfg.model, true);
      if (!model) return done(false, { error: 'No editor model available' });
      const raw = await runEditorModel(vscode, model, packet, signal, 20000);
      if (!raw.ok) return done(false, { error: raw.error });
      return done(true, { detail: model.name || model.id });
    } catch (e) {
      return done(false, { error: shortErr(e?.message, 'Editor model failed') });
    }
  }

  if (isCliId(id)) {
    const cli = findCli(id, opts.dirs, pCfg.binaryPath);
    if (!cli) return done(false, { error: `${PROVIDER_META[id].bin} not found` });
    try {
      await runCli(cli, packet, signal, { model: pCfg.model, timeoutMs: 30000 });
      return done(true, { detail: pCfg.model || cli.label });
    } catch (e) {
      return done(false, { error: shortErr(e?.message, 'CLI failed') });
    }
  }

  return done(false, { error: 'Unsupported provider' });
}

module.exports = { approvalKey, changeTarget, changeRequest, endpointScope, explain, testProvider };
