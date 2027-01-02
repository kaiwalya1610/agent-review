'use strict';
// A coding-agent CLI run as what it is: an agent that searches, reads, opens web pages and sends out helpers over many steps.
// It works in the real project, so each tool's own rules, and not only the prompt, keep it from writing, running project code
// or opening secret files. What it does is read from its event log, both to show the reader and to check its sources.
const fs = require('fs'), path = require('path');

// The files no agent may open, as patterns. The same set as SECRET_FILE in walkthrough/agent.js, which a test holds them to.
const SECRET_GLOBS = [
  ...['.env*', '*.env', 'kubeconfig*', 'credentials', 'token.json', '.docker/config.json'],
  ...['npmrc', 'netrc', 'pypirc', 'pgpass', 'htpasswd', 'git-credentials', 'vault-token', 'dockercfg'].map(n => `.${n}`),
  ...['rsa', 'ed25519', 'ecdsa', 'dsa'].map(n => `id_${n}`),
  ...['pem', 'key', 'p8', 'p12', 'pfx', 'jks', 'keystore', 'kdbx', 'ppk', 'tfstate', 'tfvars'].flatMap(x => [`*.${x}`, `*.${x}.json`, `*.${x}.backup`]),
  ...['credential', 'secret', 'service-account', 'service_account', 'serviceaccount', 'password']
    .flatMap(word => ['json', 'yaml', 'yml', 'toml', 'ini', 'txt', 'xml', 'properties', 'conf', 'csv', 'tsv', 'jsonl', 'ndjson', 'log'].map(x => `*${word}*.${x}`)),
].map(g => `**/${g}`);

const CLAUDE_TOOLS = 'Read,Grep,Glob,WebSearch,WebFetch,Agent';

// Codex's sandbox starts its own program again inside itself, so that one folder has to stay readable.
function homeOf(file) {
  const real = fs.realpathSync(file), pkg = real.lastIndexOf(`${path.sep}@openai${path.sep}`);
  return pkg < 0 ? path.dirname(real) : real.slice(0, pkg + '/@openai'.length);
}

// cwd is the folder it works in, dirs the other folders of the window, secrets the secret files known to be there.
function agentCall(cli, { instructions, data, prompt, model, ms, outFile, cwd, dirs = [], secrets = [] }) {
  if (cli.id === 'claude') {
    return {
      input: data,
      args: [
        '-p', '--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--permission-mode', 'dontAsk',
        '--tools', CLAUDE_TOOLS, '--allowedTools', CLAUDE_TOOLS,
        '--settings', JSON.stringify({ permissions: { deny: SECRET_GLOBS.map(g => `Read(${g})`) } }),
        '--output-format', 'stream-json', '--verbose', '--model', model || 'sonnet',
        '--append-system-prompt', instructions, // added to its own prompt, which is what teaches it to use its tools
        ...(dirs.length ? ['--add-dir', ...dirs] : []),
      ],
    };
  }
  if (cli.id === 'codex') {
    const rules = { '.': 'read', ...Object.fromEntries(SECRET_GLOBS.map(g => [g, 'deny'])) };
    const toml = o => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}=${typeof v === 'string' ? JSON.stringify(v) : toml(v)}`).join(',')}}`;
    const files = { ':minimal': 'read', [homeOf(cli.path)]: 'read', ':workspace_roots': rules };
    return {
      input: prompt, // on stdin, so nothing sensitive lands in argv
      // No --sandbox: it would replace the permission profile, which is what limits reading to the project.
      args: [
        'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--subagents', '--web-search', 'live', '--color', 'never', '--json',
        '-c', 'approval_policy="never"', '-c', 'project_doc_max_bytes=0',
        '-c', 'default_permissions="vetted"', '-c', `permissions.vetted.filesystem=${toml(files)}`,
        ...(dirs.length ? ['-c', `permissions.vetted.workspace_roots=${`{${dirs.map(d => `${JSON.stringify(d)}=true`).join(',')}}`}`] : []),
        '-C', cwd, '-o', outFile, ...(model ? ['-m', model] : []), '-',
      ],
    };
  }
  if (cli.id === 'agy') {
    // Not plan mode: that answers with a plan to approve. Denied actions win over anything the user's own settings allow.
    const settings = { agentMode: '', permissions: { allow: ['read_url(*)'], deny: ['write_file(*)', 'command(*)', 'mcp(*)', 'execute_url(*)', ...secrets.map(f => `read_file(${f})`)] } };
    return {
      input: '',
      args: [
        '--sandbox', '--settings', JSON.stringify(settings), '--disable-slash-commands', '--output-format', 'stream-json',
        '--print-timeout', `${Math.max(1, Math.ceil(ms / 1000))}s`, ...dirs.flatMap(d => ['--add-dir', d]),
        ...(model ? ['--model', model] : []), `-p=${prompt}`,
      ],
    };
  }
  throw new Error(`unsupported CLI: ${cli.id}`);
}

// ---- What it is doing, in words the reader understands ----
const short = (v, n = 70) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const host = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
function describe(name, params) {
  const p = Object.fromEntries(Object.entries(params || {}).map(([k, v]) => [k.toLowerCase().replace(/_/g, ''), v]));
  const query = p.query || p.pattern || p.searchterm, url = host(p.url), file = p.filepath || p.absolutepath || p.path;
  if (/agent|task/i.test(name)) return p.description ? `Sent a helper: ${short(p.description)}` : 'Working with helpers';
  if (url) return `Reading ${url}`;
  if (/web/i.test(name)) return query ? `Searching the web: ${short(query)}` : 'Searching the web';
  if (file && /read|view/i.test(name)) return `Reading ${short(String(file).split(/[\\/]/).at(-1))}`;
  return query ? `Looking for ${short(query, 50)}` : 'Looking through the project';
}

// One event of each tool's log: what was done (did), what came back from a tool (got), and how it ended (said or error).
const READ = {
  claude(e) {
    const parts = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') return { did: parts.filter(c => c.type === 'tool_use').map(c => describe(c.name, c.input)) };
    if (e.type === 'user') return { got: parts.filter(c => c.type === 'tool_result') };
    if (e.type === 'result') return e.is_error || typeof e.result !== 'string' ? { error: e.result || e.subtype || 'no answer' } : { said: e.result };
    return {};
  },
  codex(e) {
    const it = e.item || {};
    if (e.type === 'turn.failed' || e.type === 'error') return { error: e.error?.message || e.message || 'no answer' };
    if (e.type === 'turn.completed') return { error: null }; // what went wrong on the way was recovered from
    if (it.type === 'web_search') return e.type === 'item.completed' ? { did: [describe('web_search', it.action)], got: [it.action, it.results] } : {};
    if (e.type !== 'item.started') return {};
    if (it.type === 'command_execution') return { did: [describe('command', {})] };
    return /agent|collab/.test(it.type) && it.type !== 'agent_message' ? { did: [describe('agent', {})] } : {};
  },
  agy(e) {
    const s = e.step_update, r = e.result;
    if (r) return r.status === 'SUCCESS' && typeof r.response === 'string' ? { said: r.response } : { error: r.error || r.response || 'no answer' };
    if (s?.subagent_info) return { did: [describe('agent', {})] };
    if (s?.step_type !== 'tool') return {};
    return { did: [describe(s.tool_name || s.tool_info?.name || '', s.tool_info?.parameters)], got: s.state === 'DONE' && !s.tool_info?.error ? [s.tool_info] : [] };
  },
};

const MOST_SEEN = 5000;
// Two spellings of one page count as the same page.
const pageOf = url => String(url).replace(/^https?:\/\/(www\.)?/i, '').replace(/[#?].*$/, '').replace(/[/.,;:]+$/, '').toLowerCase();

// Reads the log line by line. onStep hears each new step; seen gathers the pages that searches and fetches really returned.
function watchAgent(id, { onStep = () => {}, seen = new Set() } = {}) {
  const watch = { said: '', error: '', line };
  let last = '';
  function line(raw) {
    let e;
    try { e = JSON.parse(raw); } catch { return; }
    if (!e || typeof e !== 'object') return;
    const { did = [], got = [], said, error } = READ[id](e);
    if (said !== undefined) watch.said = said;
    if (error !== undefined) watch.error = error || '';
    for (const text of did) if (text !== last) onStep(last = text);
    if (got.length) for (const [url] of JSON.stringify(got).matchAll(/https?:\/\/[^\s"'<>\\)\]}]+/g)) if (seen.size < MOST_SEEN) seen.add(pageOf(url));
  }
  return watch;
}

module.exports = { SECRET_GLOBS, agentCall, watchAgent, pageOf };
