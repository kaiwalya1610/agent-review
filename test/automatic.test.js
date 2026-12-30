'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { approvalKey, changeRequest, endpointScope, explain } = require('../src/explain/automatic');
const { readAnswer } = require('../src/explain/answer');
const { SECRET_FILE, redactText } = require('../src/walkthrough/agent');

const change = { root: '/private/project', path: 'sum.js', cid: 'change', kind: 'modified',
  hunk: { oldStart: 2, oldEnd: 3, newStart: 2, newEnd: 3, oldText: 'return x-y;', newText: 'const token="secretvalue"; return x+y;' } };
const request = changeRequest(change).request;
const answer = JSON.stringify({
  requiresExplanation: true,
  sections: [{ title: 'Behavior', text: 'The function now adds.' }, { title: 'Example', text: '2 + 3 returns 5.' }],
  steps: ['Read inputs', 'Add', 'Return sum'],
});
const NEGATIVE = '{"requiresExplanation":false,"sections":[],"steps":[],"diagram":null,"quiz":[],"followUps":[]}';
const noCli = { dirs: [] }; // the real claude and codex must never be found by these tests
function editor(allowed, reply = answer) {
  const sent = [];
  const model = { sendRequest: async messages => { sent.push(...messages); return { text: [reply] }; } };
  const vscode = {
    workspace: { isTrusted: true }, lm: { selectChatModels: async () => [model] },
    LanguageModelChatMessage: { User: value => value }, CancellationTokenSource: class { dispose() {} },
  };
  const context = { languageModelAccessInformation: { canSendRequest: m => allowed && m === model } };
  const run = (req = request, interactive = false, deep = false, cfg = {}) => explain(vscode, context, cfg, req, new AbortController().signal, interactive, { ...noCli, deep });
  return { run, sent, vscode };
}

test('automatic packets describe both sides without local roots or known credentials', async () => {
  const { run, sent } = editor(true);
  const output = await run();
  assert.equal(output.status, 'ready');
  assert.deepEqual(output.steps, JSON.parse(answer).steps);
  assert.equal(output.sections.length, 2);
  assert.doesNotMatch(sent[0], /secretvalue|private\/project/);
  assert.deepEqual(JSON.parse(sent[0]).evidence.map(e => [e.side, e.startLine]), [['old', 3], ['new', 3]]);
});

test('background sends require consent, trust and eligible files', async () => {
  const { run, sent, vscode } = editor(false);
  assert.equal((await run()).status, 'local');
  assert.equal((await run(changeRequest({ ...change, path: '.env.local' }).request, true)).status, 'local');
  vscode.workspace.isTrusted = false;
  assert.equal((await run(request, true)).status, 'local');
  assert.equal(sent.length, 0);
  vscode.workspace.isTrusted = true;
  assert.equal((await run(request, true)).status, 'ready');
});

test('invalid or one-line replies fall back to local review', async () => {
  for (const raw of ['not JSON', '{"requiresExplanation":true,"sections":[{"title":"Hi","text":"One line"}]}']) {
    assert.equal((await editor(true, raw).run()).status, 'error');
  }
});

test('endpoint consent follows the workspace roots, endpoint and model', async t => {
  const cfg = { endpoint: 'https://example.test/chat', model: 'review' };
  const scope = endpointScope(cfg, ['a', 'b']);
  assert.equal(scope, endpointScope(cfg, ['b', 'a']));
  assert.notEqual(scope, endpointScope(cfg, ['a']));
  assert.notEqual(scope, endpointScope({ ...cfg, model: 'other' }, ['a', 'b']));
  assert.notEqual(scope, endpointScope({ ...cfg, endpoint: 'https://other.test' }, ['a', 'b']));
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: answer } }] }),
  }));
  const { vscode } = editor(false);
  const run = authorized => explain(vscode, {}, { ...cfg, authorized }, request, new AbortController().signal, false, noCli);
  assert.equal((await run(false)).status, 'local');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await run(true)).status, 'ready');
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(fetch.mock.calls[0].arguments[1].redirect, 'manual');
});

// A fake claude on disk that records what it was given.
function fakeClaude(reply) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-auto-')), logFile = path.join(dir, 'log');
  fs.writeFileSync(path.join(dir, 'claude'), `#!${process.execPath}
let stdin = ''; process.stdin.on('data', d => stdin += d).on('end', () => {
  require('fs').appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv: process.argv.slice(2), stdin }) + '\\n');
  process.stdout.write(JSON.stringify({ is_error: false, result: ${JSON.stringify(reply)} }));
});`, { mode: 0o755 });
  return { dirs: [dir], runs: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []) };
}
function withCli(reply, approved, trusted = true) {
  const fake = fakeClaude(reply), { vscode } = editor(false);
  vscode.lm = undefined; vscode.workspace.isTrusted = trusted;
  const context = { globalState: { get: k => (k === approvalKey ? approved : undefined) } };
  return { ...fake, run: (req = request, interactive = false, deep = false) => explain(vscode, context, {}, req, new AbortController().signal, interactive, { dirs: fake.dirs, deep }) };
}
const richAnswer = JSON.stringify({
  requiresExplanation: true,
  sections: [{ title: 'Now', text: 'Adds.' }, { title: 'Example', text: '2 + 3 gives 5.' }, { title: 'Risk', text: 'Callers of the old subtraction.' }],
  steps: ['Read', 'Add'],
  diagram: { type: 'flow', title: 'Sum', nodes: [{ id: 'a', label: 'Read' }, { id: 'b', label: 'Add' }], edges: [{ from: 'a', to: 'b' }] },
  followUps: [' Who calls it? ', 'x'.repeat(200), 7, '', 'Is it tested?', 'Third', 'Fourth'],
});

test('an installed CLI is only offered until it is approved; declined means local', async () => {
  const unapproved = withCli(richAnswer, undefined);
  assert.deepEqual(await unapproved.run(), { status: 'offer', provider: { id: 'claude', label: 'Claude Code' }, available: [{ id: 'claude', label: 'Claude Code' }] });
  assert.deepEqual(await unapproved.run(request, true), { status: 'offer', provider: { id: 'claude', label: 'Claude Code' }, available: [{ id: 'claude', label: 'Claude Code' }] });
  assert.equal(unapproved.runs().length, 0);
  const declined = withCli(richAnswer, 'declined');
  assert.equal((await declined.run()).status, 'local');
  assert.equal((await withCli(richAnswer, 'other-tool').run()).status, 'offer'); // approval is for one tool
  assert.equal(declined.runs().length, 0);
});

test('an approved CLI gets redacted evidence on stdin and returns sections, diagram and follow-ups', async () => {
  const cli = withCli(richAnswer, 'claude');
  const out = await cli.run(request, false, true);
  assert.equal(out.status, 'ready'); assert.equal(out.provider, 'Claude Code'); assert.equal(out.sections.length, 3);
  assert.equal(out.diagram.type, 'flow'); assert.deepEqual(out.followUps, ['Who calls it?', 'x'.repeat(90), 'Is it tested?']);
  const [run] = cli.runs();
  assert.doesNotMatch(run.stdin, /secretvalue|private\/project/); assert.match(run.stdin, /return x-y/);
  assert.doesNotMatch(run.argv.join(' '), /return x-y|sum\.js/); assert.equal(run.argv[run.argv.indexOf('--model') + 1], 'sonnet');
});

test('the CLI never runs for an untrusted workspace or a secret file, and bad output is an error', async () => {
  const untrusted = withCli(richAnswer, 'claude', false), secret = withCli(richAnswer, 'claude');
  assert.equal((await untrusted.run()).status, 'local');
  assert.equal((await secret.run(changeRequest({ ...change, path: '.env.local' }).request)).status, 'local');
  assert.equal(untrusted.runs().length + secret.runs().length, 0);
  for (const raw of ['not JSON', '{"requiresExplanation":true,"sections":[{"title":"Hi","text":"One line"}]}']) {
    assert.equal((await withCli(raw, 'claude').run()).status, 'error');
  }
});

test('a bad diagram or follow-ups never fail the answer', () => {
  const base = JSON.parse(answer);
  for (const extra of [{ diagram: { type: 'flow', nodes: [] } }, { diagram: 'graph TD; A-->B' }, { diagram: { type: 'mermaid' } }, { followUps: 'why?' }, {}]) {
    const out = readAnswer(JSON.stringify({ ...base, ...extra }));
    assert.equal(out.ok, true); assert.equal(out.diagram, null); assert.deepEqual(out.followUps, []);
  }
  assert.equal(readAnswer(JSON.stringify({ ...base, sections: base.sections.slice(0, 1) })).ok, false);
});

test('a step a little over the asked length is kept whole, not cut mid-word', () => {
  const step = 'Same password now gives the same session id on every login', { steps } = readAnswer(JSON.stringify({ ...JSON.parse(answer), steps: [step, 'Return'] }));
  assert.equal(steps[0], step);
});

test('files that usually hold secrets are never sent, whoever asks', async () => {
  for (const rel of ['prod.env', '.env.local', 'config/.pgpass', '.git-credentials', 'secrets.yml', 'app-secrets.json', 'terraform.tfstate', 'prod.tfvars', 'AuthKey.p8', 'service-account.json', 'kubeconfig', '.htpasswd', 'server.jks', '.docker/config.json', '.aws/credentials', 'id_ecdsa', '.pypirc']) assert.ok(SECRET_FILE.test(rel), rel);
  for (const rel of ['src/secret-santa.js', 'src/credentials.ts', 'lib/environment.js', 'src/keys.js', 'package.json', 'docs/env.md']) assert.ok(!SECRET_FILE.test(rel), rel);
});
test('known keys and passwords are removed, ordinary code is not', () => {
  // Joined here so that no scanner takes these for real keys.
  const bad = ['sk_' + 'live_51H8abcdefghij', 'AIza' + 'SyA1234567890abcdefghijklmnopqrstu', 'xox' + 'b-1234567890-abcdef', 'SuperSecretPw1', 'wJalrXUtnFEMIK7MDENG', 'hunter2hunter2'];
  const text = [`key(${bad[0]})`, `const k = "${bad[1]}"`, bad[2], `postgres://admin:${bad[3]}@db/shop`, `aws_secret_access_key = ${bad[4]}`, `{"password": "${bad[5]}"}`].join('\n');
  const out = redactText(text).text;
  for (const s of bad) assert.ok(!out.includes(s), s);
  const code = 'const token = crypto.createHash("md5").update(user.password).digest("hex");\nconst token = createSession2Token(user);\nfetch("https://api.example.com:8080/v1?x=a@b");\nconst secret = settings.value;';
  assert.equal(redactText(code).text, code);
});

const question = { question: 'What does sum(2, 3) return?', options: ['-1', '5', '6'], correct: 1, explanation: 'The new code adds 2 and 3.' };

test('change prompts ask for a decision, consequences and a quiz, general prompts do not require a quiz', async () => {
  const { run, sent } = editor(true, JSON.stringify({ ...JSON.parse(answer), quiz: [question] }));
  assert.deepEqual((await run()).quiz, [question]);
  const { instructions } = JSON.parse(sent[0]);
  for (const part of ['requiresExplanation first', 'Judge the effect, not the size', NEGATIVE, 'observable consequence', 'at most 60 characters', 'Name the old and new rule', 'Why it matters',
    'file and line', 'dry run', 'example', '⚡', 'quiz', 'zero-based', '"type":"flow"']) assert.ok(instructions.includes(part), part);
  assert.doesNotMatch(instructions, /hook|analogy|gotcha|Big Picture/i);
  assert.match(JSON.parse(sent[0]).question, /^Does this edit need explanation\?/);
  await run({ ...request, mode: 'feature' });
  assert.doesNotMatch(JSON.parse(sent[1]).instructions, /quiz/);
});

test('malformed quiz items are dropped without losing the walkthrough or reindexing options', () => {
  const parse = quiz => readAnswer(JSON.stringify({ ...JSON.parse(answer), quiz }));
  for (const invalid of [
    { question: ' ' }, { question: 'x'.repeat(201) }, { explanation: 1 }, { explanation: 'x'.repeat(301) },
    { options: ['a', 'b'] }, { options: ['a', 'b', 'c', 'd', 'e'] }, { options: ['a', null, 'b'] },
    { options: ['a', ' a ', 'b'] }, { options: ['a', 'b', 'x'.repeat(121)] },
    { correct: -1 }, { correct: 3 }, { correct: '1' }, { correct: 0.5 },
  ]) {
    const out = parse([null, { ...question, ...invalid }, question]);
    assert.equal(out.ok, true);
    assert.deepEqual(out.quiz, [question]);
  }
  assert.deepEqual(parse(undefined).quiz, []);
  assert.deepEqual(parse(question).quiz, []);
  assert.deepEqual(parse(Array(4).fill(question)).quiz, Array(3).fill(question));
});

test('a long new file sends a labeled excerpt, redacting multiline secrets before clipping', async () => {
  const lines = Array.from({ length: 624 }, (_, i) => 'row ' + (i + 1));
  lines[396] = '-----BEGIN PRIVATE KEY-----';
  lines[397] = 'do-not-send';
  lines[402] = '-----END PRIVATE KEY-----';
  const { request, stats } = changeRequest({ ...change, kind: 'created', hunk: { newStart: 0, newEnd: lines.length, newText: lines.join('\n') } });
  assert.equal(stats.redactions, 1);
  assert.equal(request.evidence.length, 1);
  assert.equal(request.excerpt, 'Excerpt · new lines 1–400');
  assert.ok(request.question.includes(request.excerpt));
  assert.equal(request.evidence[0].text.split('\n').length, 400);
  assert.doesNotMatch(JSON.stringify(request), /do-not-send|row 404/);
  assert.equal((await editor(true).run(request)).excerpt, request.excerpt);
});

test('oversized edits share both line and encoded byte budgets across old and new', () => {
  for (const [count, row] of [[300, 'test'], [100, '🦴'.repeat(200)], [1, '"'.repeat(50000)]]) {
    const hunk = { oldStart: 10, oldEnd: 10 + count, oldText: Array(count).fill(row).join('\n'),
      newStart: 20, newEnd: 20 + count, newText: Array(count).fill(row + 'x').join('\n') };
    const { request, stats } = changeRequest({ ...change, hunk });
    assert.equal(stats.omittedCount, 0);
    assert.ok(stats.totalLines <= 400);
    assert.ok(Buffer.byteLength(JSON.stringify(request.evidence)) <= 48 * 1024);
    assert.deepEqual(request.evidence.map(e => [e.side, e.startLine]), [['old', 11], ['new', 21]]);
    for (const ev of request.evidence) {
      assert.ok(ev.text.length > 0);
      assert.equal(ev.endLine, ev.startLine + ev.text.split('\n').length - 1);
    }
  }
});

test('ordinary changes keep the full evidence when one side exceeds half the budget', () => {
  const oldText = Array(300).fill('line').join('\n');
  const { request } = changeRequest({ ...change, hunk: { ...change.hunk, oldText, oldEnd: 302 } });
  assert.equal(request.excerpt, undefined);
  assert.equal(request.evidence[0].text, oldText);
  assert.equal(request.evidence.length, 2);
});

test('fallback chain tries enabled providers in order, reports fallbackFrom, honors disable/abort, and pings synthetically', async t => {
  const { testProvider } = require('../src/explain/automatic');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'art-fb-'));
  const logFile = path.join(dir, 'log');
  // agy fails with sign-in error; codex succeeds via -o last.txt
  fs.writeFileSync(path.join(dir, 'agy'), `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(logFile)}, 'agy\\n');
process.stdout.write(JSON.stringify({ status: 'ERROR', error: 'Please sign in' }));`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'codex'), `#!${process.execPath}
const fs = require('fs'), argv = process.argv.slice(2);
const out = argv[argv.indexOf('-o') + 1];
fs.appendFileSync(${JSON.stringify(logFile)}, 'codex\\n');
fs.writeFileSync(out, ${JSON.stringify(richAnswer)});`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'claude'), `#!${process.execPath}
require('fs').appendFileSync(${JSON.stringify(logFile)}, 'claude\\n');
process.stdout.write(JSON.stringify({ is_error: false, result: ${JSON.stringify(richAnswer)} }));`, { mode: 0o755 });
  const runs = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean) : [];
  const { vscode } = editor(false);
  vscode.lm = undefined;
  const baseCfg = {
    endpoint: '', model: '', configured: false, authorized: false, hasSaved: true,
    order: ['agy', 'codex', 'claude', 'openai', 'editor'],
    fallback: true,
    chain: ['agy', 'codex'],
    providers: {
      agy: { enabled: true, model: '', binaryPath: '' },
      codex: { enabled: true, model: '', binaryPath: '' },
      claude: { enabled: false, model: '', binaryPath: '' },
      openai: { enabled: false, model: '' },
      editor: { enabled: false, model: '' },
    },
  };
  const out = await explain(vscode, {}, baseCfg, request, new AbortController().signal, false, { dirs: [dir] });
  assert.equal(out.status, 'ready');
  assert.equal(out.provider, 'Codex');
  assert.equal(out.providerId, 'codex');
  assert.deepEqual(out.fallbackFrom, [{ id: 'agy', label: 'Antigravity', error: 'Please sign in' }]);
  assert.deepEqual(runs(), ['agy', 'codex']); // never called disabled claude

  // fallback disabled: stops after first provider fails
  fs.rmSync(logFile, { force: true });
  const noFb = await explain(vscode, {}, { ...baseCfg, fallback: false, chain: ['agy'] }, request, new AbortController().signal, false, { dirs: [dir] });
  assert.equal(noFb.status, 'error');
  assert.match(noFb.message, /Antigravity.*Please sign in/);
  assert.deepEqual(runs(), ['agy']);

  // aborted signal never runs or falls back
  fs.rmSync(logFile, { force: true });
  const ac = new AbortController(); ac.abort();
  const ab = await explain(vscode, {}, baseCfg, request, ac.signal, false, { dirs: [dir] });
  assert.equal(ab.status, 'local');
  assert.deepEqual(runs(), []);

  // testProvider sends zero repo code and works with fake OpenAI-compatible fetch
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
  }));
  const ping = await testProvider(vscode, { secrets: { get: async () => 'sk-test' } }, 'openai', { ...baseCfg, endpoint: 'https://example.test/v1/chat/completions', model: 'gpt-test' }, new AbortController().signal);
  assert.equal(ping.ok, true);
  assert.equal(ping.detail, 'gpt-test');
  assert.equal(fetch.mock.calls[0].arguments[1].redirect, 'manual');
  assert.doesNotMatch(fetch.mock.calls[0].arguments[1].body, /return x|sum\.js/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deep answers request and return source stops in every provider path', async t => {
  const [oldSource, newSource] = request.evidence;
  const stop = (source, title, explanation) => ({
    anchor: source.id, startLine: source.startLine, endLine: source.endLine, title, explanation,
  });
  const stops = [stop(oldSource, 'Subtract', '2 - 3 gives -1.'), stop(newSource, 'Add', '2 + 3 gives 5.')];
  const reply = JSON.stringify({ ...JSON.parse(answer), stops });
  const { run, sent, vscode } = editor(true, reply);
  for (const cfg of [{}, { chain: [], hasSaved: false }, { chain: ['editor'] }]) {
    const deep = await run(request, true, true, cfg);
    assert.equal(deep.status, 'ready');
    assert.deepEqual(deep.stops, stops);
    const instructions = JSON.parse(sent.at(-1)).instructions;
    assert.match(instructions, /"stops":/);
    assert.match(instructions, /absolute, inclusive line numbers/);
    const automatic = await run(request, true, false, cfg);
    assert.equal(automatic.status, 'ready');
    assert.equal(automatic.stops, undefined);
    assert.doesNotMatch(JSON.parse(sent.at(-1)).instructions, /"stops":/);
  }
  assert.deepEqual((await run({ ...request, mode: 'feature' }, true, true)).stops, stops);

  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: reply } }] }),
  }));
  const openai = { authorized: true, endpoint: 'https://example.test/chat', model: 'review' };
  for (const cfg of [openai, { ...openai, chain: ['openai'] }]) {
    const out = await explain(vscode, {}, cfg, request, new AbortController().signal, true, { ...noCli, deep: true });
    assert.equal(out.status, 'ready');
    assert.deepEqual(out.stops, stops);
  }
  assert.equal(fetch.mock.callCount(), 2);

  const cli = withCli(reply, 'claude');
  assert.deepEqual((await cli.run(request, true, true)).stops, stops);
  const chain = await explain(editor(false).vscode, {}, { chain: ['claude'] }, request, new AbortController().signal, true, { dirs: cli.dirs, deep: true });
  assert.equal(chain.status, 'ready');
  assert.deepEqual(chain.stops, stops);
});

test('deep and feature answers need no decision and carry none', async () => {
  const { requiresExplanation, ...unlabeled } = JSON.parse(answer);
  const { run, sent } = editor(true, JSON.stringify(unlabeled));
  for (const [req, deep] of [[request, true], [{ ...request, mode: 'feature' }, false], [{ ...request, mode: 'selection' }, false]]) {
    const out = await run(req, true, deep);
    assert.equal(out.status, 'ready');
    assert.equal('requiresExplanation' in out, false);
    assert.doesNotMatch(JSON.parse(sent.at(-1)).instructions, /requiresExplanation|\nDecision\n/);
  }
  assert.equal((await run()).status, 'error'); // an automatic reply without a decision is not a silent skip
});

test('source stops are optional and malformed stops are ignored with bounded output', () => {
  const source = request.evidence[0];
  const stop = { anchor: source.id, startLine: source.startLine, endLine: source.endLine, title: 'Subtract', explanation: '2 - 3 gives -1.' };
  const parse = stops => readAnswer(JSON.stringify({ ...JSON.parse(answer), stops }));
  for (const invalid of [
    null, { ...stop, anchor: '' }, { ...stop, startLine: 0 }, { ...stop, endLine: stop.startLine - 1 },
    { ...stop, startLine: '1' }, { ...stop, endLine: 2.5 }, { ...stop, title: ' ' },
    { ...stop, explanation: 'x'.repeat(601) }, { ...stop, anchor: 'x'.repeat(65) },
  ]) {
    const result = parse([invalid, { ...stop, extra: 'ignored' }]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.stops, [stop]);
  }
  assert.deepEqual(parse(undefined).stops, []);
  assert.deepEqual(parse(stop).stops, []);
  assert.deepEqual(parse(Array(25).fill(stop)).stops, Array(24).fill(stop));
});

const polluted = JSON.stringify({ requiresExplanation: false, sections: JSON.parse(answer).sections, steps: ['x'], diagram: JSON.parse(richAnswer).diagram,
  quiz: [question], stops: [{}], followUps: ['why?'], title: 'leak', provider: 'leak' });
const skipped = { ok: true, requiresExplanation: false, sections: [], steps: [], diagram: null, quiz: [], stops: [], followUps: [] };
const blank = (provider, providerId, extra = {}) => ({ status: 'ready', requiresExplanation: false, excerpt: undefined, sections: [], steps: [], diagram: null, quiz: [], followUps: [], provider, providerId, ...extra });

test('only a literal false skips, and it carries nothing the model wrote', () => {
  for (const raw of [NEGATIVE, '{"requiresExplanation":false}', polluted, '\x60\x60\x60json\n' + NEGATIVE + '\n\x60\x60\x60']) {
    assert.deepEqual(readAnswer(raw, true), skipped);
  }
  assert.equal(readAnswer(answer, true).requiresExplanation, true);
  assert.equal(readAnswer(answer, true).sections.length, 2);
  assert.equal(readAnswer('\x60\x60\x60json\n' + answer + '\n\x60\x60\x60', true).ok, true);
  assert.equal(readAnswer('{"requiresExplanation":true,"sections":[{"title":"Hi","text":"One"}]}', true).error, 'Expected a detailed explanation.');
  assert.equal(readAnswer('not JSON', true).error, 'Expected a JSON walkthrough.');
  const { requiresExplanation, ...unlabeled } = JSON.parse(answer);
  for (const flag of [{}, { requiresExplanation: null }, { requiresExplanation: 0 }, { requiresExplanation: 1 }, { requiresExplanation: 'false' }]) {
    assert.deepEqual(readAnswer(JSON.stringify({ ...unlabeled, ...flag }), true), { ok: false, error: 'Expected a boolean requiresExplanation.' });
  }
  assert.equal(readAnswer('null', true).ok, false);
  for (const raw of [JSON.stringify(unlabeled), answer]) {
    const out = readAnswer(raw);
    assert.equal(out.ok, true);
    assert.equal('requiresExplanation' in out, false);
  }
  assert.equal(readAnswer(NEGATIVE).ok, false);
});

test('explicit change questions get the writing rules without the decision', async () => {
  const { run, sent } = editor(true);
  await run(request, true, true);
  const { instructions } = JSON.parse(sent[0]);
  for (const part of ['Answer the question', 'observable consequence', 'zero-based', '"stops":']) assert.ok(instructions.includes(part), part);
  assert.doesNotMatch(instructions, /requiresExplanation|Decision|When false|When true/);
});

const endpoint = { endpoint: 'https://example.test/chat', model: 'review', authorized: true };
const httpReply = content => async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) });
const call = (vscode, cfg, context = {}, opts = noCli) => explain(vscode, context, cfg, request, new AbortController().signal, true, opts);

test('a false from the first provider ends the chain', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', httpReply(polluted));
  const { vscode, sent } = editor(true, NEGATIVE);
  assert.deepEqual(await call(vscode, { ...endpoint, chain: ['openai', 'editor'] }), blank('review', 'openai'));
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(sent.length, 0);
  const { messages } = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.ok(messages[0].content.includes(NEGATIVE));
  const packet = JSON.parse(messages[1].content);
  assert.deepEqual(Object.keys(packet), ['question', 'evidence']);
});

test('a failed first provider falls back and the second false stops there', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 500 }));
  const { vscode, sent } = editor(true, NEGATIVE);
  const out = await call(vscode, { ...endpoint, chain: ['openai', 'editor', 'claude'] });
  assert.equal(out.fallbackFrom.length, 1);
  assert.equal(out.fallbackFrom[0].id, 'openai');
  assert.deepEqual(out, blank('Editor model', 'editor', { fallbackFrom: out.fallbackFrom }));
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(sent.length, 1);
});

test('every legacy and saved route returns the same mapping for a false and a true, with one call each', async t => {
  for (const [reply, expected] of [[NEGATIVE, false], [answer, true]]) {
    const fetch = t.mock.method(globalThis, 'fetch', httpReply(reply));
    const cli = withCli(reply, 'claude'), local = editor(true, reply);
    const outputs = [
      await local.run(request, true),
      await local.run(request, true, false, { chain: [], hasSaved: false }),
      await local.run(request, true, false, { chain: ['editor'] }),
      await call(local.vscode, endpoint),
      await call(local.vscode, { ...endpoint, chain: ['openai'] }),
      await cli.run(),
      await call(editor(false).vscode, { chain: ['claude'] }, {}, { dirs: cli.dirs }),
    ];
    for (const out of outputs) {
      assert.equal(out.status, 'ready');
      assert.equal(out.requiresExplanation, expected);
      assert.equal(out.sections.length, expected ? 2 : 0);
      assert.deepEqual(Object.keys(out), Object.keys(outputs[0]));
    }
    assert.equal(local.sent.length, 3);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(cli.runs().length, 2);
    for (const raw of [local.sent[0], JSON.parse(fetch.mock.calls[0].arguments[1].body).messages[1].content, cli.runs()[0].stdin]) assert.match(raw, /Does this edit need explanation/);
    fetch.mock.restore();
  }
});

test('1.6 & 1.7: testProvider and explain preserve full provider errors, redact keys, and carry permanent failure marks', async t => {
  const { testProvider } = require('../src/explain/automatic');
  const { vscode } = editor(false);
  vscode.lm = undefined;
  const key = 'or-key-secret-99999';
  const ctx = { secrets: { get: async () => key } };
  const cfg = { ...endpoint, chain: ['openai'], model: 'openai/gpt-nope' };

  // testProvider surfaces HTTP 400 provider error message and redacts API key.
  const ping400 = await testProvider(vscode, ctx, 'openai', cfg, new AbortController().signal, {
    fetchFn: async () => ({ status: 400, ok: false, text: async () => JSON.stringify({ error: { message: `openai/gpt-nope is not a valid model ID (${key})` } }) }),
  });
  assert.equal(ping400.ok, false);
  assert.match(ping400.error, /^HTTP 400: openai\/gpt-nope is not a valid model ID/);
  assert.equal(ping400.error.includes(key), false);

  // testProvider surfaces HTTP 200 error body and choices[0].error.
  const ping200Err = await testProvider(vscode, ctx, 'openai', cfg, new AbortController().signal, {
    fetchFn: async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ error: { message: 'No credits left', code: 402 } }) }),
  });
  assert.equal(ping200Err.ok, false);
  assert.equal(ping200Err.error, 'No credits left');

  const pingChoiceErr = await testProvider(vscode, ctx, 'openai', cfg, new AbortController().signal, {
    fetchFn: async () => ({ status: 200, ok: true, text: async () => JSON.stringify({ choices: [{ finish_reason: 'error', error: { message: 'Model failed' } }] }) }),
  });
  assert.equal(pingChoiceErr.ok, false);
  assert.equal(pingChoiceErr.error, 'Model failed');

  // explain carries permanent mark on attempts and does not truncate 160-char provider message or thinking cut-off message.
  const longMsg = 'openai/gpt-nope is not a valid model ID; available models are listed at openrouter.ai/models and require an exact slug matching your account tier';
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({
    status: 400, ok: false, text: async () => JSON.stringify({ error: { message: longMsg } }),
  }));
  const err400 = await call(vscode, cfg, ctx);
  assert.equal(err400.status, 'error');
  assert.equal(err400.attempts[0].permanent, true);
  assert.ok(err400.message.includes(longMsg), `expected full error, got: ${err400.message}`);
  fetch.mock.restore();

  const fetchLen = t.mock.method(globalThis, 'fetch', async () => ({
    status: 200, ok: true,
    text: async () => JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{' } }], usage: { completion_tokens: 4000, completion_tokens_details: { reasoning_tokens: 3500 } } }),
  }));
  const errLen = await call(vscode, cfg, ctx);
  assert.equal(errLen.status, 'error');
  assert.equal(errLen.attempts[0].permanent, true);
  assert.match(errLen.message, /ran out of room before it finished.*thinking/i);
  fetchLen.mock.restore();
});

test('1.8: readAnswer and readRequest parse JSON preceded by text or wrapped in an inner fence', () => {
  const { readRequest } = require('../src/explain/answer');
  const prefaced = `Here is the walkthrough:\n${answer}`;
  assert.equal(readAnswer(prefaced, true).ok, true);
  const fencedAfter = `Sure, here you go:\n\`\`\`json\n${answer}\n\`\`\`\nLet me know if you need more.`;
  assert.equal(readAnswer(fencedAfter, true).ok, true);
  const reqAfter = 'I need one file:\n```json\n{"read":[{"file":"src/a.js"}]}\n```';
  assert.deepEqual(readRequest(reqAfter), { ok: true, read: [{ file: 'src/a.js', lines: undefined, symbol: undefined }] });
});

test('2.7: explain carries redacted previous and its instruction note across editor, HTTP and CLI providers', async t => {
  const prevReq = {
    ...request,
    previous: { question: 'Why sk-1234567890abcdefghijklmnop?', answer: 'It checks password = "hunter2hunter2". ' + 'x'.repeat(5000) },
  };
  // Editor path
  const ed = editor(true, JSON.stringify({ sections: JSON.parse(answer).sections, steps: [] }));
  await ed.run(prevReq, true, true);
  const edPacket = JSON.parse(ed.sent[0]);
  assert.ok(edPacket.previous);
  assert.equal(edPacket.previous.answer.length, 4000);
  assert.equal(JSON.stringify(edPacket.previous).includes('sk-1234567890'), false);
  assert.equal(JSON.stringify(edPacket.previous).includes('hunter2hunter2'), false);
  assert.match(edPacket.instructions, /previous/i);

  // HTTP path
  const fetch = t.mock.method(globalThis, 'fetch', httpReply(JSON.stringify({ sections: JSON.parse(answer).sections, steps: [] })));
  await explain(ed.vscode, {}, { ...endpoint, chain: ['openai'] }, prevReq, new AbortController().signal, true, { ...noCli, deep: true });
  const httpBody = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.match(httpBody.messages[0].content, /previous/i);
  const httpUser = JSON.parse(httpBody.messages[1].content);
  assert.equal(httpUser.previous.answer.length, 4000);
  assert.equal(JSON.stringify(httpUser.previous).includes('hunter2hunter2'), false);
  fetch.mock.restore();

  // CLI path (claude passes instructions in --system-prompt and packet data on stdin)
  const cli = withCli(JSON.stringify({ sections: JSON.parse(answer).sections, steps: [] }), 'claude');
  await cli.run(prevReq, true, true);
  const run = cli.runs()[0];
  const cliPacket = JSON.parse(run.stdin);
  assert.equal(cliPacket.previous.answer.length, 4000);
  assert.equal(JSON.stringify(cliPacket.previous).includes('hunter2hunter2'), false);
  assert.match(run.argv[run.argv.indexOf('--system-prompt') + 1], /previous/i);

  // Without previous: no previous key and no note in instructions.
  const plainEd = editor(true, JSON.stringify({ sections: JSON.parse(answer).sections, steps: [] }));
  await plainEd.run(request, true, true);
  const plainPacket = JSON.parse(plainEd.sent[0]);
  assert.equal('previous' in plainPacket, false);
  assert.doesNotMatch(plainPacket.instructions, /"previous"/);
});

test('a script the reader of it cannot use is asked for once more over HTTP; a page and an ordinary answer are not', async t => {
  const { vscode } = editor(false);
  const cfg = { ...endpoint, chain: ['openai'] }, ctx = { secrets: { get: async () => '' } };
  const replies = ['{"title": "cut', '{"ok":true}'], sent = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, o) => { sent.push(JSON.parse(o.body).messages[1].content); return httpReply(replies[sent.length - 1])(); });
  const validate = raw => (raw === '{"ok":true}' ? { ok: true, payload: raw } : { ok: false, error: 'the story was not valid JSON' });
  const ask = round => call(vscode, cfg, ctx, { ...noCli, deep: true, round: { instructions: 'tell it', validate, ...round } });
  assert.equal((await ask({ repair: true })).status, 'ready');
  assert.equal(sent.length, 2);
  assert.match(sent[1], /the story was not valid JSON/);
  fetch.mock.resetCalls(); sent.length = 0;
  assert.equal((await ask({})).status, 'error');
  assert.equal(sent.length, 1);
});
