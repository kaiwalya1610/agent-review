'use strict';
// A coding-agent CLI at work as an agent: what it may do, what its log says, and what becomes of its notes.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { SECRET_GLOBS, agentCall, watchAgent, pageOf } = require('../src/explain/agent');
const { runCli } = require('../src/explain/cli');
const { explain } = require('../src/explain/automatic');
const { SECRET_FILE } = require('../src/walkthrough/agent');
const { secretPaths } = require('../src/walkthrough/project');
const { LIMITS, readResearch, readSources, toPicks } = require('../src/story/research');
const { createStory } = require('../src/story/session');
const { SPLIT, writer, readScript, researchedAside } = require('../src/story/prompts');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'art-research-')));
const call = (id, over = {}) => agentCall({ id, path: process.execPath }, { instructions: 'DO THIS', data: '{"question":"q"}', prompt: 'DO THIS q', model: '', ms: 600_000, outFile: '/t/last.txt', cwd: '/p', ...over });
const after = (args, flag) => args[args.indexOf(flag) + 1];

test('the secret patterns agents are given cover the files the rest of Vetted treats as secret, and no source code', () => {
  const rx = SECRET_GLOBS.map(g => new RegExp(`(^|/)${g.slice(3).replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*')}$`, 'i')), hidden = f => rx.some(r => r.test(f));
  const secret = ['.env', 'a/.env.local', 'prod.env', '.npmrc', '.git-credentials', '.docker/config.json', 'kubeconfig-prod', 'id_rsa', 'x/id_ed25519', 'credentials', 'a/aws-credentials.csv', 'my-secrets.yaml', 'service-account.json', 'service_account_1.json', 'serviceaccount.toml', 'passwords.txt', 'token.json', 'tls.pem', 'tls.key', 'a.p12', 'x.tfstate', 'x.tfstate.backup', 'x.tfvars.json'];
  for (const f of secret) { assert.ok(SECRET_FILE.test(f), `expected to be secret: ${f}`); assert.ok(hidden(f), `not covered: ${f}`); }
  for (const f of ['src/secrets.js', 'password.ts', 'src/env.js', 'README.md', 'tokens.json', 'keys.go']) assert.equal(hidden(f), false, f);
});

test('every agent can read and search the web, and none can write, run commands unchecked or load the user\'s own tools', () => {
  const claude = call('claude', { dirs: ['/q'] }).args;
  assert.equal(after(claude, '--tools'), 'Read,Grep,Glob,WebSearch,WebFetch,Agent');
  for (const flag of ['--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(claude.includes(flag), flag);
  assert.equal(after(claude, '--permission-mode'), 'dontAsk');
  assert.ok(JSON.parse(after(claude, '--settings')).permissions.deny.includes('Read(**/.env*)'));
  assert.deepEqual(claude.slice(-2), ['--add-dir', '/q']);

  const codex = call('codex', { dirs: ['/q'] }), profile = codex.args.find(a => a.startsWith('permissions.vetted.filesystem='));
  assert.equal(codex.args.includes('--sandbox'), false); // it would switch the profile off
  assert.ok(codex.args.includes('default_permissions="vetted"') && codex.args.includes('approval_policy="never"') && codex.args.includes('--ignore-user-config'));
  assert.match(profile, /":workspace_roots"=\{"\."="read",.*"\*\*\/\.env\*"="deny"/);
  assert.doesNotMatch(profile, /"write"/);
  assert.ok(codex.args.includes('permissions.vetted.workspace_roots={"/q"=true}'));
  assert.equal(after(codex.args, '--web-search'), 'live');
  assert.equal(codex.input, 'DO THIS q');
  assert.equal(codex.args.some(a => a.includes('DO THIS')), false);

  const agy = call('agy', { dirs: ['/q'], secrets: ['/p/.env'] }).args, { agentMode, permissions } = JSON.parse(after(agy, '--settings'));
  assert.equal(agentMode, '');
  assert.equal(agy.includes('--mode'), false);
  assert.deepEqual(permissions.allow, ['read_url(*)']);
  for (const no of ['write_file(*)', 'command(*)', 'mcp(*)', 'read_file(/p/.env)']) assert.ok(permissions.deny.includes(no), no);
  assert.equal(after(agy, '--add-dir'), '/q');
  assert.equal(agy.at(-1), '-p=DO THIS q');
  assert.equal(JSON.stringify([claude, codex.args, agy]).includes('dangerously'), false);
});

const play = (id, events) => {
  const steps = [], seen = new Set(), watch = watchAgent(id, { onStep: s => steps.push(s), seen });
  for (const e of events) watch.line(typeof e === 'string' ? e : JSON.stringify(e));
  return { steps, seen: [...seen], said: watch.said, error: watch.error };
};
test('each tool\'s log becomes steps, the pages it really saw and its last message', () => {
  const use = (name, input) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  assert.deepEqual(play('claude', ['not json', use('WebSearch', { query: 'ariane 5' }), use('WebSearch', { query: 'ariane 5' }), use('Read', { file_path: '/p/src/a.js' }), use('Agent', { description: 'Read the report', prompt: 'https://made.up/' }),
    { type: 'user', message: { content: [{ type: 'text', text: 'Fetch https://only-asked.example/' }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'Links: [{"url":"https://www.ESA.int/report/#top"}]' }] } },
    { type: 'result', is_error: false, result: 'NOTES https://claimed.example' }]),
  { steps: ['Searching the web: ariane 5', 'Reading a.js', 'Sent a helper: Read the report'], seen: ['esa.int/report'], said: 'NOTES https://claimed.example', error: '' });
  assert.equal(play('claude', [{ type: 'result', is_error: true, result: 'Not logged in' }]).error, 'Not logged in');

  const item = (type, it) => ({ type, item: it });
  assert.deepEqual(play('codex', [item('item.started', { type: 'command_execution', command: 'rg x' }), item('item.started', { type: 'web_search', query: '' }),
    item('item.completed', { type: 'web_search', action: { type: 'search', query: 'token bucket' }, results: [{ url: 'https://a.example/x' }] }),
    item('item.completed', { type: 'web_search', action: { type: 'open_page', url: 'https://b.example/y' } }), { type: 'error', message: 'stream dropped, trying again' }, { type: 'turn.completed' }]),
  { steps: ['Looking through the project', 'Searching the web: token bucket', 'Reading b.example'], seen: ['a.example/x', 'b.example/y'], said: '', error: '' });
  assert.equal(play('codex', [{ type: 'turn.failed', error: { message: 'usage limit' } }]).error, 'usage limit');

  // The shapes in Antigravity's own documentation of its stream.
  const tool = (state, name, parameters, more) => ({ event: 'step_update', step_update: { step_type: 'tool', state, tool_name: name, tool_info: { name, parameters, ...more } } });
  assert.deepEqual(play('agy', [{ event: 'init', init: {} }, tool('ACTIVE', 'search_web', { query: 'raft' }), tool('DONE', 'search_web', { query: 'raft' }, { output: 'see https://raft.github.io/' }),
    tool('DONE', 'read_url', { Url: 'https://gone.example' }, { error: { message: '404' } }), tool('DONE', 'read_file', { Path: '/p/b.go' }), { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'NO' } },
    { event: 'result', result: { status: 'SUCCESS', response: 'NOTES' } }]),
  { steps: ['Searching the web: raft', 'Reading gone.example', 'Reading b.go'], seen: ['raft.github.io'], said: 'NOTES', error: '' });
  assert.equal(play('agy', [{ event: 'result', result: { status: 'ERROR', response: '', error: 'authentication failed' } }]).error, 'authentication failed');
});

const NOTES = over => JSON.stringify({ facts: [{ fact: 'It fell.', from: ['s1', 'a.js'], sure: true }], example: 'BH', sources: [{ id: 's1', title: 'Report', url: 'https://esa.int/r' }], read: [{ file: 'a.js', lines: [1, 2] }], open: ['Who?'], ...over });
test('notes are read from a fenced reply and kept in bounds, without secrets', () => {
  const r = readResearch(`Done.\n\`\`\`json\n${NOTES({ facts: [{ fact: 'The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789.' }, 'plain', { fact: '' }, null] })}\n\`\`\``);
  assert.equal(r.ok, true);
  assert.equal(r.payload.notes.facts.length, 2);
  assert.doesNotMatch(JSON.stringify(r.payload), /abcdefghijklmnop/);
  assert.deepEqual(r.payload.read, [{ file: 'a.js', lines: [1, 2] }]);
  for (const bad of ['nothing', '{"facts":[]}', '{"facts":"x"}', 'null']) assert.equal(readResearch(bad).ok, false, bad);
  const big = readResearch(NOTES({ facts: Array.from({ length: 90 }, (_, i) => `${i} ${'é'.repeat(590)}`) })).payload.notes;
  assert.ok(Buffer.byteLength(JSON.stringify(big)) <= LIMITS.bytes);
  assert.match(big.facts[0].fact, /^0 /);
});

test('a source the agent never saw is dropped, and a fact that had only that one is marked unsure', () => {
  const raw = NOTES({ facts: [{ fact: 'A', from: ['s1'] }, { fact: 'B', from: ['s2'] }, { fact: 'C', from: ['s2', 'a.js'] }], sources: [{ id: 's1', url: 'https://www.esa.int/r/' }, { id: 's2', url: 'https://made.up/x' }] });
  const { notes } = readResearch(raw, new Set(['esa.int/r'])).payload;
  assert.deepEqual(notes.sources.map(s => s.id), ['s1']);
  assert.deepEqual(notes.facts, [{ fact: 'A', from: ['s1'] }, { fact: 'B', unsure: true }, { fact: 'C', from: ['a.js'] }]);
  assert.equal(readResearch(raw, new Set()).payload.notes.sources.length, 2); // a log that names no pages proves nothing
  assert.deepEqual(readSources([{ url: 'javascript:alert(1)' }, { url: 'file:///etc/passwd' }, { url: 'https://u:p@x.example' }, 'x', null]), []);
  assert.equal(pageOf('http://www.X.example/a/?q=1#z'), pageOf('https://x.example/a'));
});

test('files are found by the path the agent saw, and nothing outside the list gets through', () => {
  const files = [{ id: 'web:a.js', root: '/w/web', rel: 'a.js' }, { id: 'api:b.js', root: '/w/api', rel: 'b.js' }], ids = new Set(files.map(f => f.id));
  const picks = toPicks([{ file: './a.js', lines: [1, 2] }, { file: '/w/api/b.js' }, { file: 'api:b.js' }, { file: 'a.js:10-12' }, { file: '../../etc/passwd' }, { file: '/w/web/.env' }], files, '/w/web');
  assert.deepEqual(picks.map(p => (ids.has(p.file) ? p.file : null)), ['web:a.js', 'api:b.js', 'api:b.js', 'web:a.js', null, null]);
});

test('secret files are named for the tool that needs each path, ignored ones too', async () => {
  const root = tmp(), { execFileSync } = require('child_process');
  for (const f of ['.env', 'a.js', 'deploy.pem']) fs.writeFileSync(path.join(root, f), 'x');
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\n');
  execFileSync('git', ['-C', root, 'init', '-q']);
  const git = async a => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
  assert.deepEqual((await secretPaths([{ root, git }])).sort(), ['.env', 'deploy.pem'].map(f => path.join(root, f)));
  assert.deepEqual(await secretPaths([{ root, find: async () => ['a.js', 'x/.env.local'] }]), [path.join(root, 'x/.env.local')]);
});

// A stand-in for Codex: writes its log and its last message, and notes where it ran.
function fakeCodex(script) {
  const file = path.join(tmp(), 'codex');
  fs.writeFileSync(file, `#!${process.execPath}\nconst fs = require('fs'), argv = process.argv.slice(2), out = argv[argv.indexOf('-o') + 1], log = e => console.log(JSON.stringify(e));\nprocess.stdin.resume().on('end', () => {${script}});`, { mode: 0o755 });
  return { id: 'codex', label: 'Codex', path: file };
}
test('an agent runs in the project folder, may write long log lines, and its failure is told in its own words', async () => {
  const cwd = tmp(), steps = [], seen = new Set(), signal = new AbortController().signal, packet = { instructions: 'I', question: 'q' };
  const good = fakeCodex(`log({ type: 'item.completed', item: { type: 'web_search', action: { query: 'x' }, results: [{ url: 'https://a.example', snippet: 'y'.repeat(900000) }] } }); fs.writeFileSync(out, process.cwd());`);
  assert.equal(await runCli(good, packet, signal, { agent: { cwd, onStep: s => steps.push(s), seen } }), cwd);
  assert.deepEqual([steps, [...seen]], [['Searching the web: x'], ['a.example']]);
  await assert.rejects(runCli(fakeCodex(`log({ type: 'turn.failed', error: { message: 'You hit your usage limit.' } }); process.exit(1);`), packet, signal, { agent: { cwd } }), /^Error: You hit your usage limit\.$/);
  await assert.rejects(runCli(fakeCodex(`setInterval(() => {}, 1000);`), packet, signal, { timeoutMs: 300, agent: { cwd } }), /timed out/);
});

test('a provider without tools is passed over for research, never asked to pretend', async () => {
  const codex = fakeCodex(`fs.writeFileSync(out, '{"ok":1}');`);
  let asked = 0;
  const vscode = { workspace: { isTrusted: true }, lm: { selectChatModels: async () => { asked++; return []; } } };
  const cfg = { chain: ['editor', 'codex'], providers: { editor: { enabled: true }, codex: { enabled: true, binaryPath: codex.path } } };
  const go = chain => explain(vscode, {}, { ...cfg, chain }, { mode: 'feature', question: 'q', evidence: [] }, new AbortController().signal, true, { deep: true, round: { instructions: 'I', validate: raw => ({ ok: true, payload: raw }), agent: { cwd: tmp() } } });
  assert.equal((await go(['editor', 'codex'])).providerId, 'codex');
  assert.notEqual((await go(['editor'])).status, 'ready');
  assert.equal(asked, 0);
});

// ---- In a story ----
const SCRIPT = readScript(JSON.stringify({ title: 'T', opening: ['o'], pages: [{ title: 'P', beats: [{ say: 'b' }], draw: 'd' }] })).payload;
const RESEARCH = () => readResearch(NOTES()).payload.notes;
function researched(answer, research = RESEARCH()) {
  const calls = [], sent = [];
  const story = createStory({ question: 'q', log: () => {}, send: m => sent.push(m), ask: async req => { calls.push(req); return answer(req); } });
  return { story, calls, sent, begin: () => story.begin({ write: async () => ({ status: 'ready', payload: SCRIPT }), material: () => ({ evidence: [], results: null, research }) }) };
}
const ANSWER = { status: 'ready', payload: { title: 'Yes', beats: [{ say: 'yes' }], uses: [], html: '<p>x</p>', sources: [{ title: 'New', url: 'https://n.example/' }, { title: 'Report', url: 'https://esa.int/r' }] } };

test('the writer stands on the notes only when there are some', () => {
  assert.match(writer(false, null, true), /holds the notes of an agent/);
  assert.match(writer(false, null, true), /Do not run tools/);
  assert.doesNotMatch(writer(false), /notes of an agent/);
});

test('a question in a researched story goes to an agent with the notes, shows its steps, and its new sources are kept and saved', async () => {
  const t = researched(req => { req.onStep?.('Reading esa.int'); return ANSWER; });
  await t.begin();
  await t.story.ask({ question: 'who?', scene: 'p1', beat: 0 });
  const [call] = t.calls;
  assert.equal(call.instructions, researchedAside(true, false));
  assert.equal(call.data.research.facts[0].fact, 'It fell.');
  assert.deepEqual(t.sent.filter(m => m.type === 'looking').map(m => m.text), ['Reading esa.int']);
  assert.equal('sources' in t.sent.find(m => m.type === 'aside').scene, false);
  assert.deepEqual(t.story.sources.map(s => s.url), ['https://esa.int/r', 'https://n.example/']);
  const again = researched(() => ANSWER);
  again.story.restore(JSON.parse(JSON.stringify(t.story.snapshot())));
  assert.equal(again.story.sources.length, 2);
});

test('when the look-up fails the question is answered from the notes; a story without research never starts an agent', async () => {
  const t = researched(req => (req.onStep ? { status: 'error', message: 'usage limit' } : ANSWER));
  await t.begin();
  await t.story.ask({ question: 'who?', scene: 'p1', beat: 0 });
  assert.deepEqual(t.calls.map(c => c.instructions), [researchedAside(true, false), researchedAside(false, false)]);
  assert.match(t.calls[1].instructions, /Do not run tools or open files/);
  assert.ok(t.sent.some(m => m.type === 'aside'));
  const plain = researched(() => ({ ...ANSWER, payload: { ...ANSWER.payload, sources: undefined } }), null);
  await plain.begin();
  await plain.story.ask({ question: 'who?', scene: 'p1', beat: 0 });
  assert.deepEqual([plain.calls.length, plain.calls[0].onStep, 'research' in plain.calls[0].data, plain.story.sources], [1, undefined, false, []]);
  assert.ok(SPLIT);
});
