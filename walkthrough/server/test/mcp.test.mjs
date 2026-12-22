// Drives the real MCP server (stdio + Streamable HTTP) with the official SDK client against a
// mock Cursor bridge, so the whole MCP side is verified without an IDE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(here, '..', 'dist', 'index.js');

/** Fake extension: same wire protocol as extension/src/bridge.ts. */
async function startMockBridge(home, { name, focusedAt, pid = process.pid, folders = [`/work/${name}`], windowId = `win-${name}`, capabilities = ['visualRequestsV1'] }) {
  const token = `tok-${name}`;
  const calls = [];
  const responses = {};
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      if (req.headers['x-bridge-token'] !== token) return res.writeHead(401).end('{"ok":false,"error":"Bad token"}');
      if (req.headers.origin) return res.writeHead(403).end('{"ok":false}');
      const { method, params } = JSON.parse(raw);
      calls.push({ method, params });
      if (method in responses) return send({ ok: true, result: responses[method] });
      switch (method) {
        case 'status':
          return send({ ok: true, result: { app: 'Cursor', workspace_folders: [{ name, path: `/work/${name}` }], active_file: 'src/a.ts' } });
        case 'showLines':
          return send({
            ok: true,
            result: { path: params.path, start_line: params.start_line, end_line: params.end_line, total_lines: 40, code: ` 3 | const a = 1;\n 4 | const b = 2;\n 5 | return a + b;` },
          });
        case 'readCode':
          return send({ ok: false, error: `File not found: "${params.path}".` });
        case 'startDiffTour':
          return send({
            ok: true,
            result: { tour: 'Changes: uncommitted changes', step: 1, total: 2, view: 'diff', path: 'src/a.ts', start_line: 3, end_line: 5, code: ' 3 | const a = 1;', diff: '@@ -3 +3 @@\n-const a = 0;\n+const a = 1;' },
          });
        default:
          return send({ ok: true, result: { echoed: method, params } });
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const dir = path.join(home, 'bridges');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid, port, token, app: 'Cursor', workspaceFolders: folders, startedAt: 1, focusedAt, windowId, protocolVersion: 1, capabilities }));
  return { calls, responses, file, close: () => server.close() };
}

const text = (r) => r.content.map((c) => c.text).join('\n');

async function stdioClient(home, extraEnv = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry, 'stdio'],
    env: { ...process.env, CW_HOME: home, ...extraEnv },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return client;
}

describe('stdio transport', () => {
  let home, alpha, beta, client;

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-test-'));
    alpha = await startMockBridge(home, { name: 'alpha', focusedAt: 100 });
    beta = await startMockBridge(home, { name: 'beta', focusedAt: 50 });
    // A registry entry whose process is gone must be pruned, not used.
    fs.writeFileSync(path.join(home, 'bridges', 'dead.json'), JSON.stringify({ pid: 2 ** 22 + 7, port: 1, token: 'x', workspaceFolders: ['/work/dead'], startedAt: 1, focusedAt: 999 }));
    client = await stdioClient(home);
  });

  after(async () => {
    await client?.close();
    alpha.close();
    beta.close();
  });

  test('advertises the full tool surface with correct annotations', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.equal(tools.length, 26, `expected 24 legacy + 2 new tools, got ${tools.length}: ${names.join(', ')}`);
    for (const n of ['ide_status', 'show_lines', 'show_symbol', 'read_code', 'search_code', 'list_symbols', 'find_references', 'go_to_definition', 'get_user_focus', 'start_tour', 'tour_step', 'export_codetour', 'use_window', 'start_diff_tour', 'start_history_tour', 'start_stacktrace_tour', 'start_dataflow_tour', 'show_architecture_map', 'show_dry_run', 'dry_run_step', 'get_walkthrough_request', 'submit_walkthrough']) {
      assert.ok(names.includes(n), `missing tool ${n}`);
    }
    for (const t of tools) {
      if (t.name === 'export_codetour') assert.equal(t.annotations?.readOnlyHint, false);
      else assert.equal(t.annotations?.readOnlyHint, true, `${t.name} should be readOnly so ChatGPT does not prompt`);
    }
    const show = tools.find((t) => t.name === 'show_lines');
    assert.deepEqual(show.inputSchema.required?.sort(), ['path', 'start_line']);
  });

  test('the cursor-walkthrough skill only names tools and parameters the server has', async () => {
    const { tools } = await client.listTools();
    const known = new Set(tools.map((t) => t.name));
    const collect = (schema) => {
      if (!schema || typeof schema !== 'object') return;
      for (const [k, v] of Object.entries(schema.properties ?? {})) {
        known.add(k);
        collect(v);
      }
      collect(schema.items);
      for (const s of schema.anyOf ?? []) collect(s);
    };
    for (const t of tools) collect(t.inputSchema);
    // Result fields of show_architecture_map that the skill tells the model to read.
    for (const f of ['without_description', 'functions_without_description', 'starting_points']) known.add(f);

    const skill = fs.readFileSync(path.join(here, '..', '..', 'skills', 'cursor-walkthrough', 'SKILL.md'), 'utf8');
    const named = [...skill.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
    assert.ok(named.length > 10, 'skill should name the tools it uses');
    for (const n of new Set(named)) assert.ok(known.has(n), `skill mentions \`${n}\`, which is no tool or parameter`);
  });

  test('server instructions and walkthrough prompt cover entry points, caller checks, surrounding reads, concise prose, and silent lookup', async () => {
    const ins = client.getInstructions() ?? '';
    const p = await client.getPrompt({ name: 'walkthrough', arguments: { topic: 'auth flow', depth: 'quick' } });
    const promptText = p.messages[0].content.text;
    for (const txt of [ins, promptText]) {
      assert.match(txt, /SHOW, THEN TALK/);
      assert.match(txt, /registered route|entry|trigger/i);
      assert.match(txt, /find_references/);
      assert.match(txt, /go_to_definition.*show:\s*false|show:\s*false/);
      assert.match(txt, /enclosing|before and after/i);
      assert.match(txt, /explain.*1-2 brief sentences|brief sentences/i);
      assert.doesNotMatch(txt, /pass\s+["']?example["']?\s+instead/i);
      assert.doesNotMatch(txt, /instead of the explain/i);
      assert.doesNotMatch(txt, /instead of bullets/i);
      assert.doesNotMatch(txt, /table of what each line/i);
      assert.doesNotMatch(txt, /Up to 6 rows/i);
    }
    assert.match(ins, /annotate/i);
    assert.match(ins, /historical/i);
  });

  test('tool descriptions teach concise prose, enclosing selections, and dry-run replay without stale table claims', async () => {
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    const showLines = byName.get('show_lines');
    assert.match(showLines.inputSchema.properties.explain.description, /one or two brief sentences/i);
    assert.match(showLines.inputSchema.properties.example.description, /prefers explain/i);
    assert.match(showLines.inputSchema.properties.example.properties.rows.description, /Up to 8 rows/);
    assert.match(byName.get('get_user_focus').description, /both selections and cursors/i);
    assert.match(byName.get('go_to_definition').description, /show:\s*false/);
    assert.match(byName.get('start_tour').inputSchema.properties.scenario.description, /spoiler-free/i);
    assert.match(byName.get('start_tour').inputSchema.properties.steps.items.properties.from.description, /step 1/i);
    assert.match(byName.get('start_tour').inputSchema.properties.steps.items.properties.ask.description, /keep the answer out/i);
    const tourStep = byName.get('tour_step');
    assert.match(tourStep.inputSchema.properties.explain.description, /1-2 brief sentences/);
    assert.match(tourStep.inputSchema.properties.example.description, /prefers explain/i);
    assert.match(tourStep.inputSchema.properties.steps.description, /without changing order or ranges/i);
    assert.match(byName.get('show_architecture_map').inputSchema.properties.examples.description, /map prose first/i);

    const allDescriptions = JSON.stringify(tools);
    assert.doesNotMatch(allDescriptions, /instead of the explain|instead of bullets|instead of the generic bullets|table of what each line|Up to 6 rows|pass "example" instead/i);
  });

  test('show_lines forwards args to the focused window and returns numbered code', async () => {
    const r = await client.callTool({ name: 'show_lines', arguments: { path: 'src/a.ts', start_line: 3, end_line: 5, note: 'adds two numbers' } });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /Now showing src\/a\.ts lines 3-5 \(of 40\)/);
    assert.match(text(r), /```\n 3 \| const a = 1;/);
    const call = alpha.calls.find((c) => c.method === 'showLines');
    assert.deepEqual(call.params, { path: 'src/a.ts', start_line: 3, end_line: 5, note: 'adds two numbers' });
    assert.equal(beta.calls.length, 0, 'beta (less recently focused) must not be called');
    assert.ok(!fs.existsSync(path.join(home, 'bridges', 'dead.json')), 'dead registry entry should be pruned');
  });

  test('generated tours forward args and render the step diff as a fenced diff block', async () => {
    const r = await client.callTool({ name: 'start_diff_tour', arguments: { base: 'main', max_steps: 5 } });
    assert.ok(!r.isError, text(r));
    assert.match(text(r), /step 1\/2 is on screen as a side-by-side diff/);
    assert.match(text(r), /```diff\n@@ -3 \+3 @@\n-const a = 0;\n\+const a = 1;\n```/);
    assert.deepEqual(alpha.calls.at(-1), { method: 'startDiffTour', params: { base: 'main', max_steps: 5 } });

    for (const [name, method, args] of [
      ['start_history_tour', 'startHistoryTour', { symbol: 'Cart.total', max_commits: 3 }],
      ['start_stacktrace_tour', 'startStackTraceTour', { trace: 'TypeError: x\n    at f (src/a.ts:3:1)' }],
      ['start_dataflow_tour', 'startDataFlowTour', { expression: 'order.total' }],
      ['show_architecture_map', 'showArchitectureMap', { highlight: ['api', 'db'] }],
      ['dry_run_step', 'dryRunStep', { action: 'next' }],
    ]) {
      const res = await client.callTool({ name, arguments: args });
      assert.ok(!res.isError, `${name}: ${text(res)}`);
      assert.deepEqual(alpha.calls.at(-1), { method, params: args });
    }
  });

  test('show_dry_run requires dummy inputs and steps, and forwards them untouched', async () => {
    const before = alpha.calls.length;
    const bad = await client.callTool({ name: 'show_dry_run', arguments: { inputs: { n: 2 }, steps: [] } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    assert.equal(bad.isError, true);
    assert.equal(alpha.calls.length, before);
    const args = { inputs: { cart: [{ price: 20, qty: 2 }] }, steps: [{ line: 4, values: { subtotal: 40 }, note: 'loop 1/1' }], output: 40 };
    const ok = await client.callTool({ name: 'show_dry_run', arguments: args });
    assert.ok(!ok.isError, text(ok));
    assert.deepEqual(alpha.calls.at(-1), { method: 'showDryRun', params: args });
  });

  test('start_tour and annotate carry scenario, from, ask, ordered example rows, and dry_run to the IDE', async () => {
    const step5 = {
      path: 'extension/src/stacktrace.ts',
      start_line: 132,
      end_line: 135,
      title: 'Order the frames',
      note: 'Which frame comes first?',
      from: 'parseStackTrace collected two JavaScript frames, failure first.',
      ask: 'Which frame will the reader see first?',
      explain: ['The caller comes first. The parser reverses JavaScript frames and removes adjacent duplicates before workspace matching.'],
      example: {
        say: 'frames = [failure, caller]',
        rows: [
          { line: 132, what: 'Reverse the frames', value: 'ordered = [caller, failure]' },
          { line: 133, what: 'Keep distinct neighbors', value: 'deduped = [caller, failure]' },
        ],
        result: 'The caller is first.',
      },
      dry_run: {
        inputs: { frames: ['failure', 'caller'] },
        steps: [
          { line: 132, values: { ordered: ['caller', 'failure'] } },
          { line: 133, values: { deduped: ['caller', 'failure'] } },
        ],
        output: ['caller', 'failure'],
      },
    };
    const steps = [
      {
        path: 'extension/src/stacktrace.ts',
        start_line: 90,
        end_line: 95,
        note: 'What enters the parser?',
        from: 'startStackTraceTour passes a two-frame V8 trace.',
        explain: ['parseStackTrace initializes frames and langs before scanning lines.'],
      },
      step5,
    ];
    const result = await client.callTool({ name: 'start_tour', arguments: { title: 'Frame order', scenario: 'Two V8 frames', steps } });
    assert.ok(!result.isError, text(result));
    const started = alpha.calls.findLast((c) => c.method === 'startTour');
    assert.equal(started.params.scenario, 'Two V8 frames');
    assert.deepEqual(started.params.steps, steps);

    const entries = [
      {
        step: 1,
        from: 'startStackTraceTour calls parseStackTrace.',
        ask: 'What happens first?',
        explain: ['Splits lines and sets up empty frame lists.'],
        example: {
          say: 'text = "at failure\\n at caller"',
          rows: [
            { line: 91, what: 'Split lines', value: 'lines.length = 2' },
            { line: 92, what: 'Init frames', value: 'frames = []' },
          ],
          result: 'Ready to scan.',
        },
        dry_run: {
          inputs: { text: 'trace' },
          steps: [{ line: 91, values: { lines: 2 } }, { line: 92, values: { frames: [] } }],
        },
      },
    ];
    await client.callTool({ name: 'tour_step', arguments: { action: 'annotate', steps: entries } });
    const ann = alpha.calls.findLast((c) => c.method === 'tourStep');
    assert.deepEqual(ann.params.steps, entries);

    // Legacy example-only show_lines still forwards cleanly.
    const legacy = await client.callTool({
      name: 'show_lines',
      arguments: {
        path: 'src/a.ts',
        start_line: 3,
        end_line: 5,
        example: { say: 'a = 1', rows: [{ line: 3, what: 'init', value: '1' }], result: '3' },
      },
    });
    assert.ok(!legacy.isError, text(legacy));
    assert.deepEqual(alpha.calls.at(-1).params.example.rows, [{ line: 3, what: 'init', value: '1' }]);
  });

  test('existing tours still accept notes longer than the spotlight limit', async () => {
    const note = 'n'.repeat(121);
    const steps = [{ path: 'src/a.ts', start_line: 3, end_line: 5, note, explain: ['adds a and b'] }];
    const r = await client.callTool({ name: 'start_tour', arguments: { title: 'T', steps } });
    assert.ok(!r.isError, text(r));
    assert.equal(alpha.calls.findLast((c) => c.method === 'startTour').params.steps[0].note, note);
  });

  test('story fields over 200 characters are rejected before reaching the IDE', async () => {
    const long = 'x'.repeat(201);
    for (const [name, args] of [
      ['start_tour', { title: 'T', scenario: long, steps: [{ path: 'a.ts', start_line: 1 }] }],
      ['start_tour', { title: 'T', steps: [{ path: 'a.ts', start_line: 1, from: long }] }],
      ['start_tour', { title: 'T', steps: [{ path: 'a.ts', start_line: 1, ask: long }] }],
      ['tour_step', { action: 'annotate', steps: [{ step: 1, from: long }] }],
      ['tour_step', { action: 'annotate', steps: [{ step: 1, ask: long }] }],
    ]) {
      const before = alpha.calls.length;
      const r = await client.callTool({ name, arguments: args });
      assert.equal(r.isError, true, text(r));
      assert.equal(alpha.calls.length, before);
    }
  });

  test('tour headlines tell the assistant to pause for a hidden answer and announce a reveal', async (t) => {
    t.after(() => {
      delete alpha.responses.startTour;
      delete alpha.responses.tourStep;
    });
    const hidden = { tour: 'T', step: 1, total: 2, answer: 'hidden' };
    alpha.responses.startTour = hidden;
    alpha.responses.tourStep = hidden;
    const start = await client.callTool({ name: 'start_tour', arguments: { title: 'T', steps: [{ path: 'a.ts', start_line: 1 }] } });
    const current = await client.callTool({ name: 'tour_step', arguments: { action: 'current' } });
    for (const r of [start, current]) assert.match(text(r).split('\n')[0], /The question is on screen and the answer is hidden: ask it, stop, and call tour_step next to reveal\.$/);
    alpha.responses.tourStep = { ...hidden, answer: 'revealed' };
    const reveal = await client.callTool({ name: 'tour_step', arguments: { action: 'next' } });
    assert.equal(text(reveal).split('\n')[0], 'Step 1/2: the answer is now on screen.');
  });

  test('instructions route the new intents to the new tools', () => {
    const ins = client.getInstructions() ?? '';
    for (const t of ['start_diff_tour', 'start_history_tour', 'start_stacktrace_tour', 'start_dataflow_tour', 'show_architecture_map', 'show_dry_run']) assert.match(ins, new RegExp(t));
  });

  test('bridge errors surface as isError tool results', async () => {
    const r = await client.callTool({ name: 'read_code', arguments: { path: 'nope.ts' } });
    assert.equal(r.isError, true);
    assert.match(text(r), /File not found: "nope.ts"/);
  });

  test('schema validation rejects bad input before reaching the IDE', async () => {
    const before = alpha.calls.length;
    const r = await client.callTool({ name: 'show_lines', arguments: { path: 'src/a.ts', start_line: 0 } }).catch((e) => ({ isError: true, content: [{ text: String(e) }] }));
    assert.equal(r.isError, true);
    assert.equal(alpha.calls.length, before);
  });

  test('use_window pins a specific Cursor window, "auto" follows focus again', async () => {
    let r = await client.callTool({ name: 'use_window', arguments: { workspace: 'beta' } });
    assert.ok(!r.isError, text(r));
    await client.callTool({ name: 'tour_step', arguments: { action: 'next' } });
    assert.equal(beta.calls.at(-1).method, 'tourStep');
    assert.deepEqual(beta.calls.at(-1).params, { action: 'next' });

    r = await client.callTool({ name: 'use_window', arguments: { workspace: 'does-not-exist' } });
    assert.equal(r.isError, true);
    assert.match(text(r), /No open Cursor window matches/);

    await client.callTool({ name: 'use_window', arguments: { workspace: 'auto' } });
    await client.callTool({ name: 'get_user_focus', arguments: {} });
    assert.equal(alpha.calls.at(-1).method, 'getUserFocus');
  });

  test('get_walkthrough_request and submit_walkthrough route strictly by exact window_id', async () => {
    const listRes = await client.callTool({ name: 'list_windows', arguments: {} });
    assert.match(text(listRes), /"window_id": "win-alpha"/);
    assert.match(text(listRes), /"window_id": "win-beta"/);
    assert.match(text(listRes), /"visualRequestsV1"/);
    // Focus is on alpha, yet explicit window_id targets beta only.
    const betaCallsBefore = beta.calls.length;
    const alphaCallsBefore = alpha.calls.length;
    const req = await client.callTool({ name: 'get_walkthrough_request', arguments: { window_id: 'win-beta', request_id: 'req-1' } });
    assert.ok(!req.isError, text(req));
    assert.equal(beta.calls.length, betaCallsBefore + 1);
    assert.equal(alpha.calls.length, alphaCallsBefore);
    assert.deepEqual(beta.calls.at(-1), { method: 'getWalkthroughRequest', params: { window_id: 'win-beta', request_id: 'req-1' } });

    const sub = await client.callTool({ name: 'submit_walkthrough', arguments: { window_id: 'win-beta', request_id: 'req-1', answer: { version: 1 } } });
    assert.ok(!sub.isError, text(sub));
    assert.equal(beta.calls.at(-1).method, 'submitWalkthrough');

    // Missing/unknown window_id fails closed and NEVER falls back to focused alpha.
    const miss = await client.callTool({ name: 'submit_walkthrough', arguments: { window_id: 'win-gone', request_id: 'req-1', answer: { version: 1 } } });
    assert.equal(miss.isError, true);
    assert.match(text(miss), /Refusing to fall back/);
    assert.equal(alpha.calls.length, alphaCallsBefore);
  });

  test('walkthrough prompt is available', async () => {
    const { prompts } = await client.listPrompts();
    assert.ok(prompts.some((p) => p.name === 'walkthrough'));
    const p = await client.getPrompt({ name: 'walkthrough', arguments: { topic: 'auth flow', depth: 'quick' } });
    assert.match(p.messages[0].content.text, /auth flow/);
    assert.match(p.messages[0].content.text, /start_tour/);
  });
});

describe('folderless windows (e.g. Cursor Agents window)', () => {
  test('a window with a project folder wins even if a folderless one was focused later', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-folderless-'));
    const agents = await startMockBridge(home, { name: 'agents', focusedAt: 900, folders: [] });
    const project = await startMockBridge(home, { name: 'project', focusedAt: 100 });
    const client = await stdioClient(home);
    await client.callTool({ name: 'ide_status', arguments: {} });
    assert.equal(project.calls.length, 1);
    assert.equal(agents.calls.length, 0);
    await client.close();
    agents.close();
    project.close();
  });
});

describe('no Cursor window open', () => {
  test('tools explain how to connect instead of crashing', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-empty-'));
    const client = await stdioClient(home);
    const r = await client.callTool({ name: 'ide_status', arguments: {} });
    assert.equal(r.isError, true);
    assert.match(text(r), /Cursor is not connected/);
    await client.close();
  });
});

describe('streamable HTTP transport (ChatGPT)', () => {
  let home, bridge, proc, url, stderrLog = '';

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-http-'));
    bridge = await startMockBridge(home, { name: 'gamma', focusedAt: 1 });
    proc = spawn(process.execPath, [entry, 'http', '--port', '0'], { env: { ...process.env, CW_HOME: home }, stdio: ['ignore', 'ignore', 'pipe'] });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP_READY: ${stderrLog}`)), 10_000);
      proc.stderr.on('data', (c) => {
        stderrLog += c;
        const m = /MCP_READY=(\{[^\n]+\})/.exec(stderrLog);
        if (m) { clearTimeout(timer); resolve(JSON.parse(m[1])); }
      });
      proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`http server exited ${code}: ${stderrLog}`)); });
    });
    const secret = fs.readFileSync(path.join(home, 'http-secret'), 'utf8').trim();
    url = `http://${ready.host}:${ready.port}/mcp/${secret}`;
  });

  after(() => {
    proc?.kill();
    bridge.close();
  });

  test('endpoint path carries a persisted secret and never logs the secret on stderr', () => {
    const secret = fs.readFileSync(path.join(home, 'http-secret'), 'utf8').trim();
    assert.ok(secret.length >= 32);
    assert.ok(url.endsWith(`/mcp/${secret}`));
    assert.ok(!stderrLog.includes(secret), 'secret leaked to stderr logs');
    assert.ok(!stderrLog.includes('MCP_PATH='), 'legacy secret MCP_PATH emitted');
  });

  test('wrong path is rejected', async () => {
    const res = await fetch(new URL('/mcp', url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 404);
  });

  test('SDK client can list and call tools over HTTP', async () => {
    const client = new Client({ name: 'chatgpt-sim', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 24);
    const r = await client.callTool({ name: 'show_symbol', arguments: { name: 'UserService.save', note: 'persists a user' } });
    assert.ok(!r.isError, text(r));
    assert.deepEqual(bridge.calls.at(-1), { method: 'showSymbol', params: { name: 'UserService.save', note: 'persists a user' } });
    // Window pinning must survive across stateless HTTP requests.
    await client.callTool({ name: 'use_window', arguments: { workspace: 'gamma' } });
    const s = await client.callTool({ name: 'ide_status', arguments: {} });
    assert.match(text(s), /"pinned_window": "gamma"/);
    await client.close();
  });
});
