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
