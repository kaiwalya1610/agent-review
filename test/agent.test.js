'use strict';
const test = require('node:test'), assert = require('node:assert');
const {
  discoverCandidates,
  attachReason,
  buildWalkthroughRequest,
  buildScopePreview,
  validateWalkthroughAnswer,
  projectAnswerStop,
  validateEndpointUrl,
  generateWalkthrough,
  redactText,
  MAX_EVIDENCE_BYTES,
} = require('../src/walkthrough/agent');
const { createLedger } = require('../src/walkthrough/evidence');

function makeThresholdFixture() {
  const ledger = createLedger();
  ledger.issue({ id: 'e1', kind: 'source', rootAlias: 'app#1', rel: 'src/pay.js', side: 'old', startLine: 2, endLine: 2, text: '  if (amount >= 1000) {' });
  ledger.issue({ id: 'e2', kind: 'source', rootAlias: 'app#1', rel: 'src/pay.js', side: 'new', startLine: 2, endLine: 2, text: '  if (amount >= 500) {' });
  const reqRes = buildWalkthroughRequest({
    requestId: 'demo-request-1',
    scopeId: 'demo-scope-1',
    mode: 'change',
    question: 'Which amounts qualify now?',
    scenario: 'Compare 750',
    targets: [{ targetId: 't1', kind: 'hunk', label: 'pay.js:2', evidenceIds: ['e1', 'e2'] }],
    ledger,
  });
  assert.equal(reqRes.ok, true);
  return { ledger, request: reqRes.request, stats: reqRes.stats };
}

// Canonical §8.2 answer document.
const CANONICAL_ANSWER = {
  version: 1,
  requestId: 'demo-request-1',
  scopeId: 'demo-scope-1',
  kind: 'walkthrough',
  title: 'Which amounts qualify now?',
  scenario: 'Compare a value between the two thresholds',
  stops: [
    {
      id: 'guard',
      targetId: 't1',
      anchor: 'e2',
      title: 'Where does the decision change?',
      from: 'The function receives amount = 750.',
      explanation: 'The old guard excludes 750. The new guard includes it.',
      what: { basis: 'observed', text: 'The inclusive lower bound moved from 1000 to 500.', refs: ['e1', 'e2'] },
      need: { basis: 'unknown', text: 'The reason for choosing 500 was not supplied.', refs: [] },
      choice: { basis: 'inferred', text: 'Changing the literal preserves the inclusive comparison.', refs: ['e1', 'e2'] },
      blocks: [
        {
          id: 'amount-range',
          type: 'threshold',
          label: 'Try the same amount on both sides',
          refs: ['e1', 'e2'],
          field: 'amount',
          input: 750,
          before: { op: '>=', bound: 1000 },
          after: { op: '>=', bound: 500 },
        },
      ],
      checks: [{ text: 'Should exactly 500 qualify?', refs: ['e2'] }],
    },
  ],
  recap: 'Only amounts at least 500 and below 1000 change outcome.',
};

test('T6.01: discovery ranks real definitions/calls over imports and tests', () => {
  const files = [
    { rootAlias: 'app#1', rel: 'src/other.js', text: 'import { handleInbox } from "./inbox";\n' },
    { rootAlias: 'app#1', rel: 'src/inbox.test.js', text: 'function handleInbox() {}\n' },
    { rootAlias: 'app#1', rel: 'src/inbox.js', text: 'export function handleInbox(items) {\n  return items;\n}\n' },
    { rootAlias: 'app#1', rel: 'src/button.js', text: 'btn.onclick = () => handleInbox(list);\n' },
  ];
  const cands = discoverCandidates('handleInbox', files);
  assert.ok(cands.length >= 2);
  assert.equal(cands[0].rel, 'src/inbox.js');
  assert.equal(cands[0].kind, 'definition');
  assert.ok(!cands.some(c => c.kind === 'import'));
});

test('a rare word in the question outweighs one found in every file', () => {
  const model = n => ({ rel: `src/${n}.js`, text: 'function loadModel() {}\nfunction runModel() {}\n' });
  const files = [model('a'), model('b'), model('models'), { rel: 'src/propensity.js', text: 'function score() { return model(); }\n' }];
  assert.equal(discoverCandidates('tell the story of the propensity model', files)[0].rel, 'src/propensity.js');
});

test('T6.02 & T6.03: Attach reason quotes requirement, redacts secrets, and builds safe preview', () => {
  const { ledger } = makeThresholdFixture();
  ledger.issue({ id: 'eSec', kind: 'source', rel: 'src/cfg.js', side: 'new', startLine: 1, endLine: 1, text: 'const k = "sk-1234567890abcdefghijklmnop";' });
  attachReason(ledger, { kind: 'requirement', text: 'Include amounts of 500 and above', targetId: 't1' });
  const reqRes = buildWalkthroughRequest({
    mode: 'change', question: 'Why 500?', targets: [{ targetId: 't1', kind: 'hunk', label: 'pay.js:2', evidenceIds: ['e1', 'e2'] }], ledger,
  });
  assert.equal(reqRes.ok, true);
  assert.ok(reqRes.stats.redactions >= 1);
  assert.ok(!JSON.stringify(reqRes.request).includes('sk-1234567890'));
  const preview = buildScopePreview({ endpoint: 'https://example.com/v1/chat/completions', model: 'test-model', request: reqRes.request, stats: reqRes.stats });
  assert.equal(preview.redactions, reqRes.stats.redactions);
  assert.ok(!JSON.stringify(preview).includes('sk-1234567890'));
  assert.equal(redactText('Bearer abcdefghijklmnopqrstuvwx').count, 1);
});

test('T6.04 & T6.05: canonical §8.2 answer validates; unauthorized refs/prose-only/fake requirements fail; projections stay honest', () => {
  const { ledger, request } = makeThresholdFixture();
  const ok = validateWalkthroughAnswer(CANONICAL_ANSWER, request, ledger);
  assert.equal(ok.ok, true);
  assert.equal(ok.coverage.label, 'Explained 1 of 1');

  // Unauthorized ref rejected.
  const badRef = structuredClone(CANONICAL_ANSWER);
  badRef.stops[0].anchor = 'e999';
  assert.equal(validateWalkthroughAnswer(badRef, request, ledger).ok, false);

  // Prose-only stop rejected.
  const noBlocks = structuredClone(CANONICAL_ANSWER);
  noBlocks.stops[0].blocks = [];
  assert.equal(validateWalkthroughAnswer(noBlocks, request, ledger).ok, false);

  // Requirement claim without attached requirement evidence rejected.
  const fakeReq = structuredClone(CANONICAL_ANSWER);
  fakeReq.stops[0].need = { basis: 'requirement', text: 'Policy says 500', refs: ['e2'] };
  assert.equal(validateWalkthroughAnswer(fakeReq, request, ledger).ok, false);

  // Changing input from 750 -> 499.5 marks old explanation historical and recomputes locally!
  const p = projectAnswerStop(ok.answer, 0, { depth: 'try', ledger, inputOverride: 499.5 });
  assert.equal(p.originalExplanationHistorical, true);
  assert.match(p.explanation, /499\.5 fails both checks\./);
  assert.match(p.explanation, /Original example used 750/);
  assert.equal(p.whereAmI.nextConsumer, 'Next use unverified.');
});

test('T6.06: endpoint URL validation and direct adapter repair/redirect/tool_calls rejection', async () => {
  assert.equal(validateEndpointUrl('https://api.example.com/v1/chat/completions').ok, true);
  assert.equal(validateEndpointUrl('http://127.0.0.1:8080/v1/chat/completions').ok, true);
  assert.equal(validateEndpointUrl('http://evil.example.com/v1/chat/completions').ok, false);
  assert.equal(validateEndpointUrl('https://user:pass@api.example.com/v1').ok, false);
  assert.equal(validateEndpointUrl('https://api.example.com/v1#frag').ok, false);

  const { ledger, request } = makeThresholdFixture();
  // Redirect rejected without forwarding credentials.
  const redir = await generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', apiKey: 'secret', request, ledger,
    fetchFn: async () => ({ status: 302, ok: false }),
  });
  assert.equal(redir.ok, false);
  assert.match(redir.error, /redirect/);

  // Tool calls rejected.
  const toolRes = await generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', request, ledger,
    fetchFn: async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ message: { tool_calls: [{ id: '1' }], content: '{}' } }] }) }),
  });
  assert.equal(toolRes.ok, false);
  assert.match(toolRes.error, /tool_calls/);

  // Single repair succeeds on second call.
  let call = 0;
  const repaired = await generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', request, ledger,
    fetchFn: async () => {
      call++;
      const payload = call === 1 ? { ...CANONICAL_ANSWER, recap: '' } : CANONICAL_ANSWER;
      return { status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(payload) } }] }) };
    },
  });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.calls, 2);

  // Cancellation stops without retry.
  const ac = new AbortController();
  ac.abort();
  const cancelled = await generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', request, ledger, signal: ac.signal,
    fetchFn: async () => { throw new Error('should not call'); },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.calls, 0);
});

test('manual requests exclude protected sources before clipping and keep safe excerpts', () => {
  const ledger = createLedger();
  const secret = ledger.issue({ kind: 'source', rel: '.env', side: 'new', startLine: 1, endLine: 624, text: 'DB_USER=sample\n'.repeat(624) });
  const safe = ledger.issue({ kind: 'source', rel: 'sum.js', side: 'new', startLine: 1, endLine: 1, text: 'return x+y;' });
  const { request, stats } = buildWalkthroughRequest({ mode: 'change', question: 'Explain the edit', ledger,
    targets: [{ targetId: 't1', kind: 'hunk', evidenceIds: [secret.id, safe.id] }] });
  assert.doesNotMatch(JSON.stringify(request), /DB_USER|\.env/);
  assert.equal(request.excerpt, undefined);
  assert.deepEqual(request.targets[0].evidenceIds, [safe.id]);
  assert.equal(stats.omittedCount, 1);
});

test('the system brief lets a format ask for an empty result', () => {
  const { AGENT_BRIEF } = require('../src/walkthrough/agent');
  assert.match(AGENT_BRIEF, /empty result/);
  assert.match(AGENT_BRIEF, /When the format calls for an explanation/);
  assert.doesNotMatch(AGENT_BRIEF, /Fill every visible field/);
});

test('1.6: generateWalkthrough surfaces redacted provider errors from HTTP errors, HTTP 200 error bodies, and choices[0].error', async () => {
  const { ledger, request } = makeThresholdFixture();
  const key = 'or-secret-key-987654321';
  const call = res => generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'openai/gpt-nope', apiKey: key, request, ledger, maxCalls: 1,
    fetchFn: async () => res,
  });

  // HTTP 400 with OpenRouter error object + echoed API key + secret + newline + long tail.
  const bad400 = await call({
    status: 400, ok: false,
    text: async () => JSON.stringify({ error: { message: `openai/gpt-nope is not a valid model ID\nfor ${key} and sk-1234567890abcdefghijklmnop ` + 'x'.repeat(250) } }),
  });
  assert.equal(bad400.ok, false);
  assert.match(bad400.error, /^HTTP 400: openai\/gpt-nope is not a valid model ID/);
  assert.equal(bad400.error.includes(key), false);
  assert.equal(bad400.error.includes('sk-1234567890'), false);
  assert.equal(bad400.error.includes('\n'), false);
  assert.ok(bad400.error.length <= 200);
  assert.equal(bad400.permanent, true);

  // HTTP 400 with non-JSON body shows only status.
  const plain400 = await call({ status: 400, ok: false, text: async () => '<html>Bad Request</html>' });
  assert.equal(plain400.error, 'HTTP 400');
  assert.equal(plain400.permanent, true);

  // HTTP 200 with { error: { message, code } } and string error.
  const okErr = await call({ status: 200, ok: true, text: async () => JSON.stringify({ error: { message: 'Insufficient credits', code: 402 } }) });
  assert.equal(okErr.ok, false);
  assert.equal(okErr.error, 'Insufficient credits');
  assert.equal(okErr.permanent, true);

  const strErr = await call({ status: 200, ok: true, text: async () => JSON.stringify({ error: 'Upstream overloaded' }) });
  assert.equal(strErr.ok, false);
  assert.equal(strErr.error, 'Upstream overloaded');
  assert.equal(strErr.permanent, undefined);

  // HTTP 200 with choices[0].error and finish_reason: "error".
  const choiceErr = await call({ status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'error', error: { message: 'Provider disconnected' } }] }) });
  assert.equal(choiceErr.ok, false);
  assert.equal(choiceErr.error, 'Provider disconnected');

  // OpenRouter keeps what the provider behind it said in metadata.raw.
  const upstream = await call({ status: 429, ok: false, text: async () => JSON.stringify({ error: { message: 'Provider returned error', code: 429, metadata: { raw: `rate-limited upstream, key ${key}`, provider_name: 'X' } } }) });
  assert.equal(upstream.error, 'HTTP 429: Provider returned error: rate-limited upstream, key [REDACTED]');
});

test('1.7: length cut-offs explain thinking usage and mark non-retryable failures while keeping 429/5xx/timeouts retryable', async () => {
  const { ledger, request } = makeThresholdFixture();
  const call = fetchFn => generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', request, ledger, maxCalls: 1, fetchFn,
  });

  const cut = await call(async () => ({
    status: 200, ok: true,
    text: async () => JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{' } }], usage: { completion_tokens: 1000, completion_tokens_details: { reasoning_tokens: 200 } } }),
  }));
  assert.equal(cut.ok, false);
  assert.equal(cut.permanent, true);
  assert.equal(cut.error, 'The model ran out of room before it finished. Choose a model with a larger output limit.');

  const thinkingCut = await call(async () => ({
    status: 200, ok: true,
    text: async () => JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{' } }], usage: { completion_tokens: 1000, completion_tokens_details: { reasoning_tokens: 700 } } }),
  }));
  assert.equal(thinkingCut.ok, false);
  assert.equal(thinkingCut.permanent, true);
  assert.match(thinkingCut.error, /ran out of room before it finished/);
  assert.match(thinkingCut.error, /thinking/i);

  for (const status of [400, 401, 402, 403, 404]) {
    const r = await call(async () => ({ status, ok: false, text: async () => '{}' }));
    assert.equal(r.permanent, true, `HTTP ${status}`);
  }
  for (const status of [429, 500, 502, 503]) {
    const r = await call(async () => ({ status, ok: false, text: async () => '{}' }));
    assert.equal(r.permanent, undefined, `HTTP ${status}`);
  }
});

test('1.8: generateWalkthrough joins array text parts and strips one leading <think> block only', async () => {
  const { ledger, request } = makeThresholdFixture();
  const seen = [];
  const call = content => generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm', request, ledger, maxCalls: 1,
    validate: raw => { seen.push(raw); return { ok: true, payload: raw }; },
    fetchFn: async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }) }),
  });

  // Array of text parts (ignoring non-text parts).
  const arr = await call([{ type: 'reasoning', text: 'skip' }, { type: 'text', text: '<think>plan</think>\n<p>' }, { type: 'text', text: 'hello</p>' }]);
  assert.equal(arr.ok, true);
  assert.equal(arr.payload, '<p>hello</p>');

  // Only one leading <think> block is stripped; a <think> later in the reply stays intact.
  const mid = await call('<think>first</think>\n<p>keep <think>inside</think></p>');
  assert.equal(mid.ok, true);
  assert.equal(mid.payload, '<p>keep <think>inside</think></p>');

  const onlyMid = await call('<p>before <think>later</think></p>');
  assert.equal(onlyMid.ok, true);
  assert.equal(onlyMid.payload, '<p>before <think>later</think></p>');
});

test('1.9: generateWalkthrough sends request.instructions as the system message and omits instructions from the user packet', async () => {
  let body;
  await generateWalkthrough({
    endpoint: 'https://api.example.com/v1', model: 'm',
    request: { instructions: 'real rules', question: 'why?', evidence: [] },
    brief: 'fallback brief',
    maxCalls: 1,
    validate: () => ({ ok: true }),
    fetchFn: async (u, o) => {
      body = JSON.parse(o.body);
      return { status: 200, ok: true, text: async () => '{"choices":[{"message":{"content":"{}"}}]}' };
    },
  });
  assert.equal(body.messages[0].content, 'real rules');
  const userPacket = JSON.parse(body.messages[1].content);
  assert.equal('instructions' in userPacket, false);
  assert.deepEqual(userPacket, { question: 'why?', evidence: [] });
});

test('2.7: buildWalkthroughRequest redacts and caps previous, adds the instruction line only when present, and counts it toward size limits', () => {
  const { ledger } = makeThresholdFixture();
  const base = buildWalkthroughRequest({
    mode: 'change', question: 'And before that?',
    targets: [{ targetId: 't1', kind: 'hunk', label: 'pay.js:2', evidenceIds: ['e1', 'e2'] }],
    ledger,
  });
  assert.equal(base.ok, true);
  assert.equal('previous' in base.request, false);
  assert.doesNotMatch(base.request.instructions, /not evidence|never as evidence/i);

  const big = buildWalkthroughRequest({
    mode: 'change', question: 'And before that?',
    targets: [{ targetId: 't1', kind: 'hunk', label: 'pay.js:2', evidenceIds: ['e1', 'e2'] }],
    ledger,
    previous: { question: 'What uses sk-1234567890abcdefghijklmnop?', answer: 'Secret password = "hunter2hunter2" ' + 'a'.repeat(5000) },
  });
  assert.equal(big.ok, true);
  assert.ok(big.request.previous);
  assert.equal(big.request.previous.question.includes('sk-1234567890'), false);
  assert.equal(big.request.previous.answer.includes('hunter2hunter2'), false);
  assert.equal(big.request.previous.answer.length, 4000);
  assert.match(big.request.instructions, /previous.*not evidence|previous.*never as evidence/i);
  assert.ok(big.stats.bytes > base.stats.bytes + 3500);

  // Previous counts toward evidence/packet byte budget so huge evidence + previous cannot exceed MAX_EVIDENCE_BYTES.
  const fullLedger = createLedger();
  fullLedger.issue({ id: 'e1', kind: 'source', rel: 'a.js', side: 'new', startLine: 1, endLine: 10, text: 'x'.repeat(24000) });
  fullLedger.issue({ id: 'e2', kind: 'source', rel: 'b.js', side: 'new', startLine: 1, endLine: 10, text: 'y'.repeat(23000) });
  const tight = buildWalkthroughRequest({
    mode: 'feature', question: 'why?', targets: [{ targetId: 't1', kind: 'feature', evidenceIds: ['e1', 'e2'] }],
    ledger: fullLedger, previous: { question: 'earlier?', answer: 'z'.repeat(4000) },
  });
  assert.equal(tight.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify(tight.request.evidence), 'utf8') + Buffer.byteLength(JSON.stringify(tight.request.previous), 'utf8') <= MAX_EVIDENCE_BYTES);
  assert.ok(tight.request.evidence.length === 1 || tight.request.evidence[1].text.length < 23000, 'second excerpt clipped or omitted to stay within MAX_EVIDENCE_BYTES with previous');
});

test('3.1: SECRET_PATTERNS catches github_pat, hf, env secrets with symbols, and mixed-quote secrets while keeping ordinary code readable', () => {
  const secrets = [
    ['github_pat_' + '11ABCDEFG0abcdefghij_KLMNOPqrstuvwx1234567890abcdefghijklmnop', 'github_pat_'],
    ['hf_' + 'abcdefghijklmnopqrstuvwxyzABCDEF', 'hf_abc'],
    ['DB_PASSWORD=Sup3r$' + 'ecretPw!2024', 'Sup3r'],
    [`password = "it's-a-secret-99"`, 'secret-99'],
    [`secret = 'say "hello"-1234'`, 'hello'],
  ];
  for (const [line, leak] of secrets) {
    const out = redactText(line);
    assert.ok(out.count >= 1, `expected redaction for ${line}`);
    assert.equal(out.text.includes(leak), false, `secret leaked in: ${out.text}`);
  }
  const readable = [
    'API_KEY = process.env.API_KEY',
    'API_KEY = process.env.API_KEY_2',
    'token = tokens[i + 1]',
    'password: getPassword()',
    'PASSWORD=$DB_PASSWORD',
    'PASSWORD=$DB_PASSWORD_2',
    'PASSWORD=${DB_PASSWORD_2}',
  ];
  for (const line of readable) {
    assert.equal(redactText(line).text, line, `ordinary code was altered: ${line}`);
  }
  // Verify both directions through a built request packet.
  const ledger = createLedger();
  const combined = [...secrets.map(([s]) => s), ...readable].join('\n');
  const ev = ledger.issue({ kind: 'source', rel: 'cfg.js', side: 'new', startLine: 1, endLine: secrets.length + readable.length, text: combined });
  const built = buildWalkthroughRequest({ mode: 'feature', question: 'check config', targets: [{ targetId: 't1', kind: 'feature', evidenceIds: [ev.id] }], ledger });
  const sent = built.request.evidence[0].text;
  for (const [, leak] of secrets) assert.equal(sent.includes(leak), false, `packet leaked ${leak}`);
  for (const line of readable) assert.ok(sent.includes(line), `packet altered readable line: ${line}`);
});

test('3.1: redactSelection redacts whole-file secrets while keeping exact character offsets for partial-line selections', () => {
  const { redactSelection } = require('../src/walkthrough/agent');
  const pem = [
    'const KEY = `',
    '-----BEGIN PRIVATE KEY-----',
    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC0',
    'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC1',
    '-----END PRIVATE KEY-----`;',
    'const ok = 42;',
  ].join('\n');
  // Middle of private key (lines 2..3, partial columns).
  const mid = redactSelection(pem, { line: 2, character: 4 }, { line: 3, character: 12 });
  assert.equal(mid.text.includes('MIIEv'), false);
  assert.equal(mid.text.split('\n').length, 2);
  assert.ok(mid.count >= 1);

  // Partial-line selection AFTER a secret on the same line keeps the exact selected text.
  const line = 'const k = "sk-' + '1234567890abcdefghijklmnop"; const ok = 42;';
  const startCol = line.indexOf('const ok');
  const after = redactSelection(line, { line: 0, character: startCol }, { line: 0, character: line.length });
  assert.equal(after.text, 'const ok = 42;');
  assert.equal(after.count, 0);

  // Partial-line selection starting inside the secret redacts the overlapping part without leaking its tail.
  const partial = redactSelection(line, { line: 0, character: 20 }, { line: 0, character: line.length });
  assert.equal(partial.text.includes('abcdefgh'), false);
  assert.match(partial.text, /const ok = 42;$/);
  assert.ok(partial.count >= 1);
});

test('3.3: buildWalkthroughRequest clips oversized selections and feature excerpts to line and byte limits, sets excerpt, and lets later excerpts follow', () => {
  const txt = n => Array.from({ length: n }, (_, i) => `line_${i + 1}`).join('\n');

  // 401-line selection is clipped to 1..400 instead of sending nothing.
  const l1 = createLedger();
  const id1 = l1.issue({ kind: 'source', rel: 'a.js', side: 'new', startLine: 1, endLine: 401, text: txt(401) }).id;
  const b1 = buildWalkthroughRequest({ mode: 'selection', question: 'explain selection', targets: [{ targetId: 't1', kind: 'selection', evidenceIds: [id1] }], ledger: l1 });
  assert.equal(b1.ok, true);
  assert.equal(b1.request.evidence.length, 1);
  assert.equal(b1.stats.omittedCount, 0);
  assert.equal(b1.request.evidence[0].endLine, 400);
  assert.equal(b1.request.evidence[0].text.split('\n').length, 400);
  assert.equal(b1.request.excerpt, 'Excerpt · lines 1–400');
  assert.ok(b1.request.question.includes('Excerpt · lines 1–400'));

  // 300-line + 200-line source + non-source requirement: 2nd is clipped to 100 lines and non-source still follows.
  const l2 = createLedger();
  l2.issue({ kind: 'source', rel: 'a.js', side: 'new', startLine: 1, endLine: 300, text: txt(300) });
  l2.issue({ kind: 'source', rel: 'b.js', side: 'new', startLine: 1, endLine: 200, text: txt(200) });
  l2.issue({ kind: 'requirement', text: 'Must stay fast' });
  const b2 = buildWalkthroughRequest({ mode: 'feature', question: 'how?', targets: [], ledger: l2 });
  assert.equal(b2.request.evidence.length, 3);
  assert.equal(b2.request.evidence[0].endLine, 300);
  assert.equal(b2.request.evidence[1].endLine, 100);
  assert.equal(b2.request.evidence[2].kind, 'requirement');
  assert.equal(b2.request.excerpt, 'Excerpt · lines 1–100');

  // Huge single-line excerpt clipped by bytes still leaves room for a later small excerpt.
  const l3 = createLedger();
  l3.issue({ kind: 'source', rel: 'min.js', side: 'new', startLine: 1, endLine: 1, text: 'a'.repeat(60000) });
  l3.issue({ kind: 'source', rel: 'small.js', side: 'new', startLine: 1, endLine: 5, text: txt(5) });
  const b3 = buildWalkthroughRequest({ mode: 'feature', question: 'how?', targets: [], ledger: l3 });
  assert.equal(b3.request.evidence.length, 2);
  assert.ok(Buffer.byteLength(JSON.stringify(b3.request.evidence), 'utf8') <= MAX_EVIDENCE_BYTES);
  assert.equal(b3.request.evidence[1].rel, 'small.js');
});

test('a key replaced inside its BEGIN and END lines never leaves in the diff, however it is written down', () => {
  const { generateKeyPairSync } = require('crypto'), { changeRequest } = require('../src/explain/automatic');
  for (const [type, options] of [['rsa', { modulusLength: 2048 }], ['ec', { namedCurve: 'P-256' }]]) {
    const body = () => generateKeyPairSync(type, options).privateKey.export({ type: 'pkcs8', format: 'pem' }).trim().split('\n').slice(1, -1);
    for (const [wrap, eol] of [[l => l, '\n'], [l => l, '\r\n'], [l => `    ${l}`, '\n'], [l => `  '${l}\\n' +`, '\n']]) {
      const before = body(), after = body(), end = 2 + before.length;
      const { request } = changeRequest({ root: '/p', path: 'config.js', cid: 'c', kind: 'modified', hunk: { oldStart: 2, oldEnd: end, newStart: 2, newEnd: 2 + after.length, oldText: before.map(wrap).join(eol) + eol, newText: after.map(wrap).join(eol) + eol } });
      const sent = JSON.stringify(request);
      assert.deepEqual([...before, ...after].filter(l => sent.includes(l)), [], type);
      assert.ok(request.evidence.every(e => e.text.includes('[REDACTED_PRIVATE_KEY]')));
    }
  }
});

test('a quote inside a password does not let the rest of it through, and sums and choices stay readable', () => {
  assert.equal(redactText('password = "abcdef12\\"rest-of-it-99";').text, 'password = "[REDACTED]";');
  assert.equal(redactText("secret: 'it\\'s-long-enough-77'").text, "secret: '[REDACTED]'");
  assert.equal(redactText('export DB_PASSWORD=Sup3r$ecret!  # prod').text, 'export DB_PASSWORD=[REDACTED]  # prod');
  for (const line of ['max_tokens = 1024*1024*1024', 'tokenLimit=budget*1000+spare2;', 'const tokenA = isValid?valueOne1:valueTwo2;', "sha: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'"]) assert.equal(redactText(line).text, line);
});

test('one very long line is searched for secrets in no time', () => {
  for (const part of ['aB1+', 'a.b-', 'token', 'token-', 'my.password.', '"', 'password = "\\a']) {
    const line = part.repeat(200_000 / part.length), started = Date.now();
    redactText(line, true);
    assert.ok(Date.now() - started < 1000, `${part} took ${Date.now() - started} ms`);
  }
});
