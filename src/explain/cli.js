'use strict';
// Runs user-installed coding-agent CLIs (Antigravity, Codex, Claude Code) as one-shot text models in an empty temp folder.
// Each CLI runs with its strictest available non-interactive flags; the UI discloses each tool's isolation level honestly.
// A story may also run one as a real agent, read-only and inside the project: see agent.js.
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { CLI_IDS, PROVIDER_META } = require('./providers');
const { agentCall, watchAgent } = require('./agent');

const CLIS = Object.fromEntries(CLI_IDS.map(id => [id, { id, label: PROVIDER_META[id].label, bin: PROVIDER_META[id].bin }]));
const MAX_OUT = 200000;
const MAX_AGENT_LINE = 8_000_000; // one line of an agent's log can hold a whole web page
const MAX_ARG_PROMPT_BYTES = 120000;

// An app started from the Dock has no shell PATH, so look where these tools usually install.
function binDirs() {
  const home = os.homedir(), nvm = path.join(home, '.nvm', 'versions', 'node');
  const newest = fs.existsSync(nvm) ? fs.readdirSync(nvm).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).slice(-1) : [];
  return [...new Set([
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin',
    path.join(home, '.npm-global', 'bin'), path.join(home, '.bun', 'bin'), path.join(home, '.volta', 'bin'),
    ...newest.map(v => path.join(nvm, v, 'bin')),
  ])].filter(Boolean);
}

function isExecutable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}

function isWindowsShim(file) {
  return process.platform === 'win32' || /\.(?:cmd|bat)$/i.test(String(file || ''));
}

function findOneCli(id, dirs, customPath) {
  const meta = CLIS[id];
  if (!meta || process.platform === 'win32') return null; // a .cmd shim needs a shell, which we never use
  const trimmed = typeof customPath === 'string' ? customPath.trim() : '';
  if (trimmed) {
    if (isWindowsShim(trimmed) || !isExecutable(trimmed)) return null;
    return { ...meta, path: trimmed };
  }
  const list = dirs || binDirs();
  const dir = list.find(d => isExecutable(path.join(d, meta.bin)));
  if (dir) return { ...meta, path: path.join(dir, meta.bin) };
  return null;
}

// Supports findCli(dirs?), findCli(id, dirs?, customPath?).
function findCli(idOrDirs, maybeDirs, customPath) {
  if (typeof idOrDirs === 'string') return findOneCli(idOrDirs, maybeDirs, customPath);
  const dirs = Array.isArray(idOrDirs) ? idOrDirs : undefined;
  for (const id of CLI_IDS) {
    const hit = findOneCli(id, dirs);
    if (hit) return hit;
  }
  return null;
}

function findAllClis(dirs, customPaths = {}, order = CLI_IDS) {
  const list = {};
  const ids = [...new Set([...order.filter(id => CLIS[id]), ...CLI_IDS])];
  for (const id of ids) list[id] = findOneCli(id, dirs, customPaths[id]);
  return list;
}

// Last meaningful line of what the tool said, for a one-line error.
const reason = text => String(text || '').trim().split('\n').filter(l => l.trim()).pop()?.replace(/^ERROR:\s*/, '').trim().slice(0, 140) || 'no answer';

// With onLine, each finished line goes there and only the last one is returned.
function run(cli, args, input, cwd, signal, ms, onLine, maxOut = MAX_OUT) {
  const env = { ...process.env, PATH: binDirs().join(path.delimiter) };
  delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT; // a nested session would believe it runs inside Claude Code
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('cancelled'));
    const child = spawn(cli.path, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', last = '', err = '', over = false;
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    const stop = () => { cleanup(); kill(); reject(new Error('cancelled')); };
    const timer = setTimeout(() => { cleanup(); kill(); reject(new Error('timed out')); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); // a character may be split between two chunks
    child.stdout.on('data', d => {
      out += d;
      if (onLine) { const lines = out.split('\n'); out = lines.pop(); for (const l of lines) { onLine(l); last = l || last; } }
      if (out.length > maxOut && !over) { over = true; cleanup(); kill(); reject(new Error('answer too large')); }
    });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    child.stdin.on('error', () => {}); // the tool may exit before reading everything
    child.on('error', e => { cleanup(); reject(new Error(reason(e.message))); });
    child.on('close', code => { cleanup(); resolve({ code, out: out || last, err }); });
    child.stdin.end(input);
  });
}

function buildPrompt(instructions, data) {
  const hasData = data && Object.keys(data).length > 0;
  return hasData ? `${instructions}\n\nINPUT_JSON:\n${JSON.stringify(data)}` : String(instructions || '');
}

// onText, if given, hears the reply so far while it is written. Only Claude Code can do that.
// agent, if given, lets the tool use its own tools: { cwd, dirs, secrets, onStep, seen }.
async function runCli(cli, packet, signal, { deep = false, model = '', timeoutMs, onText, agent } = {}) {
  const { instructions, ...data } = packet;
  const trimmedModel = typeof model === 'string' ? model.trim() : '';
  if (agent) return runAgent(cli, instructions, data, signal, { model: trimmedModel, ms: timeoutMs || 600_000, agent });
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vetted-ai-'));
  const ms = timeoutMs || (deep ? 90000 : 60000);
  try {
    if (cli.id === 'claude') {
      const args = [
        '-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence',
        ...(onText ? ['--output-format', 'stream-json', '--verbose', '--include-partial-messages'] : ['--output-format', 'json']), '--model', trimmedModel || (deep ? 'sonnet' : 'haiku'),
        '--system-prompt', instructions,
      ];
      let text = '';
      const heard = l => { if (l.includes('"text_delta"')) onText(text += JSON.parse(l).event.delta.text); };
      const { out, err } = await run(cli, args, JSON.stringify(data), dir, signal, ms, onText && heard);
      let reply;
      try { reply = JSON.parse(out); } catch { throw new Error(reason(err || out)); }
      if (reply?.is_error || typeof reply?.result !== 'string') throw new Error(reason(reply?.result || err));
      return reply.result;
    }

    if (cli.id === 'agy') {
      const prompt = buildPrompt(instructions, data);
      if (Buffer.byteLength(prompt, 'utf8') > MAX_ARG_PROMPT_BYTES) throw new Error('prompt too large');
      const args = [
        '--mode', 'plan', '--sandbox', '--disable-slash-commands', '--output-format', 'json',
        '--print-timeout', `${Math.max(1, Math.ceil(ms / 1000))}s`,
      ];
      if (trimmedModel) args.push('--model', trimmedModel);
      args.push(`-p=${prompt}`); // = keeps Go flag parsing from eating prompt text or flags
      const { out, err } = await run(cli, args, '', dir, signal, ms);
      let reply;
      try { reply = JSON.parse(out); } catch { throw new Error(reason(err || out)); }
      if (reply?.status !== 'SUCCESS' || typeof reply?.response !== 'string' || !reply.response.trim()) {
        throw new Error(reason(reply?.error || reply?.message || reply?.response || err || out));
      }
      return reply.response;
    }

    if (cli.id === 'codex') {
      const workDir = path.join(dir, 'work');
      const outFile = path.join(dir, 'last.txt');
      await fs.promises.mkdir(workDir);
      const args = [
        'exec', '--sandbox', 'read-only', '--ephemeral', '--ignore-user-config',
        '--skip-git-repo-check', '--no-subagents', '--color', 'never',
        '-C', workDir, '-o', outFile,
      ];
      if (trimmedModel) args.push('-m', trimmedModel);
      args.push('-'); // read prompt from stdin so nothing sensitive lands in argv
      const { code, out, err } = await run(cli, args, buildPrompt(instructions, data), workDir, signal, ms);
      let text = '';
      try { text = await fs.promises.readFile(outFile, 'utf8'); } catch { /* handled below */ }
      if (code !== 0 || !text.trim()) throw new Error(reason(err || out || text));
      return text;
    }

    throw new Error(`unsupported CLI: ${cli.id}`);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// One run of the tool as an agent in the project's folder. Returns its last message.
async function runAgent(cli, instructions, data, signal, { model, ms, agent }) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'vetted-ai-'));
  try {
    const outFile = path.join(dir, 'last.txt'), prompt = buildPrompt(instructions, data);
    if (cli.id === 'agy' && Buffer.byteLength(prompt, 'utf8') > MAX_ARG_PROMPT_BYTES) throw new Error('prompt too large');
    const { args, input } = agentCall(cli, { instructions, data: JSON.stringify(data), prompt, model, ms, outFile, ...agent });
    const watch = watchAgent(cli.id, agent);
    const { code, err } = await run(cli, args, input, agent.cwd, signal, ms, watch.line, MAX_AGENT_LINE);
    const said = cli.id === 'codex' ? await fs.promises.readFile(outFile, 'utf8').catch(() => '') : watch.said;
    if (watch.error || (cli.id === 'codex' && code !== 0) || !said?.trim()) throw new Error(reason(watch.error || err));
    return said;
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { CLIS, MAX_ARG_PROMPT_BYTES, findCli, findAllClis, runCli, binDirs, isExecutable };
