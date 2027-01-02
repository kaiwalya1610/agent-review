'use strict';
// Whole-project scope: a map of the files a question may use, and the few files the model asks for.
// The model only ever names entries of the map; the host resolves them, so no model text becomes a path.
const fs = require('fs/promises');
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = require('fs').constants;
const path = require('path');
const { isSafeRel, isWithinRoot, canonicalRoot, rootAlias } = require('./evidence');
const { SECRET_FILE, redactText, discoverCandidates } = require('./agent');
const { scanSymbols } = require('../symbols');
const { projectPick, projectAnswer } = require('../explain/instructions');
const { readAnswer, readRequest, readAnswerOrRequest } = require('../explain/answer');

const MAP_BYTES = 40_000; // with LIMITS.bytes and JSON escapes this stays under the 120 KB one CLI accepts
const FOOTER_BYTES = 6_000;
const LIMITS = { fileBytes: 200_000, longLine: 2_000, listed: 20_000, searched: 5_000, files: 10, lines: 1_200, bytes: 64_000, perFile: 400 };

const CODE = new Set('js jsx ts tsx mjs cjs py go rs java kt kts rb c cc cpp h hpp cs swift php scala sh bash zsh lua dart ex exs sql vue svelte css scss html'.split(' '));
const TEXT = new Set('json jsonc yaml yml toml ini cfg conf xml gradle properties md mdx txt rst'.split(' '));
const PLAIN = new Set(['Dockerfile', 'Makefile', 'Gemfile', 'Rakefile']);
// Vetted's own journal lives in .vetted and never goes to a provider.
const VENDORED = ['node_modules', 'vendor', 'third_party', 'bower_components', '.git', '.vetted', 'venv', '.venv', '__pycache__'];
// Build output is skipped where nothing says it is source. In a repository a tracked folder of that name is the project's own code.
const SKIP_DIRS = new Set([...VENDORED, 'dist', 'build', 'out', 'target', 'coverage', '.next', '.cache', '.turbo']);
const VENDORED_DIRS = new Set(VENDORED);
// Copies of the project that coding agents check out inside it, such as .claude/worktrees. The same code again, often out of date.
const WORKTREES = /(^|\/)(\.worktrees|\.[^/]+\/worktrees)\//;
const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|bun\.lockb?)$|\.lock$|\.min\.(js|css)$|\.(map|snap)$|\.bundle\.js$/;

const extOf = rel => { const base = rel.slice(rel.lastIndexOf('/') + 1); return base.includes('.') ? base.slice(base.lastIndexOf('.') + 1).toLowerCase() : ''; };
const keyOf = f => `${f.root}\0${f.rel}`;
const bytesOf = s => Buffer.byteLength(s);

function wanted({ rel, tracked }) {
  if (!isSafeRel(rel) || SECRET_FILE.test(rel) || GENERATED.test(rel) || WORKTREES.test(rel)) return false;
  const parts = rel.split('/'), skip = tracked ? VENDORED_DIRS : SKIP_DIRS;
  if (parts.slice(0, -1).some(d => skip.has(d))) return false;
  const ext = extOf(rel);
  return CODE.has(ext) || TEXT.has(ext) || PLAIN.has(parts.at(-1));
}

// Lines as the editor numbers them: no byte-order mark, no CR, no empty line after the last newline.
// A link, a non-file (opened without waiting, so a pipe cannot hang it), a big or binary file, or one with minified-length lines is not readable.
async function readLines(root, rel) {
  const abs = path.join(root, rel);
  const fh = await fs.open(abs, O_RDONLY | (O_NOFOLLOW || 0) | (O_NONBLOCK || 0)).catch(() => null);
  if (!fh) return null;
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > LIMITS.fileBytes || !isWithinRoot(root, abs)) return null;
    const buf = await fh.readFile();
    if (buf.includes(0)) return null;
    const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    return lines.length && !lines.some(l => l.length > LIMITS.longLine) ? lines : null;
  } finally { await fh.close(); }
}

function namesOf(rel, lines) {
  const ext = extOf(rel), docs = ext === 'md' || ext === 'mdx';
  if (!docs && !CODE.has(ext)) return [];
  const found = scanSymbols(lines.join('\n')).filter(s => docs ? s.kind === 'section' : s.kind !== 'section' && s.indent <= 2);
  return [...new Set(found.map(s => s.name.slice(0, 40)))].slice(0, 8);
}

// Tracked files, then untracked ones that .gitignore does not hide; outside a repository, whatever find() lists.
async function relPaths({ git, find }) {
  const tracked = git && await git(['ls-files', '-z', '-c']), others = typeof tracked === 'string' && await git(['ls-files', '-z', '-o', '--exclude-standard']);
  if (typeof tracked !== 'string') return (find ? await find() : []).map(rel => ({ rel, tracked: false }));
  const split = (out, flag) => String(out || '').split('\0').map(rel => ({ rel, tracked: flag }));
  return [...new Map([...split(others, false), ...split(tracked, true)].map(f => [f.rel, f])).values()];
}

// sources: [{ root, git?, find? }]. git(args) answers with a string or null; find() lists relative paths outside a repository.
async function listFiles(sources) {
  const files = [];
  for (const [i, src] of sources.entries()) {
    const root = canonicalRoot(src.root), alias = sources.length > 1 ? rootAlias(src.root, i) : '';
    const rels = (await relPaths(src)).filter(wanted).map(f => f.rel).slice(0, LIMITS.listed);
    for (let n = 0; n < rels.length; n += 64) {
      const batch = await Promise.all(rels.slice(n, n + 64).map(async rel => ({ rel, lines: await readLines(root, rel) })));
      for (const { rel, lines } of batch) {
        if (lines) files.push({ id: alias ? `${alias}:${rel}` : rel, root, alias, rel, lines: lines.length, names: namesOf(rel, lines) });
      }
    }
  }
  return files.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// Where the secret files are, ignored ones too, for a tool that has to be told each by name. Only the names are looked at.
async function secretPaths(sources) {
  const found = [];
  for (const { root, git, find } of sources) {
    const lists = git ? await Promise.all([['-c'], ['-o', '--exclude-standard'], ['-o', '-i', '--exclude-standard', '--directory']].map(how => git(['ls-files', '-z', ...how]))) : [];
    const rels = lists.some(l => typeof l === 'string') ? lists.flatMap(l => String(l || '').split('\0')) : find ? await find() : [];
    found.push(...rels.filter(rel => SECRET_FILE.test(rel)).map(rel => path.join(canonicalRoot(root), rel)));
  }
  return [...new Set(found)].slice(0, 500);
}

// The source files the local search looks through, with their text. Hidden folders belong to tools (.claude, .cursor and the like), not to the project's code.
const SOURCE = new Set('js ts tsx jsx mjs cjs py go rs java kt rb c cpp h'.split(' '));
async function sourceTexts(sources) {
  const found = [];
  for (const src of sources) {
    const rels = (await relPaths(src)).filter(f => SOURCE.has(extOf(f.rel)) && !/(^|\/)\.[^/]+\//.test(f.rel) && wanted(f)).map(f => f.rel).slice(0, LIMITS.searched);
    for (let n = 0; n < rels.length; n += 64) {
      const batch = await Promise.all(rels.slice(n, n + 64).map(async rel => ({ rel, lines: await readLines(src.root, rel) })));
      for (const { rel, lines } of batch) if (lines) found.push({ root: src.root, rootAlias: path.basename(src.root), rel, text: lines.join('\n') });
    }
  }
  return found;
}

const FILLER = new Set('how what where when why does the this that and for with from are is it in to of me my work works explain walk through show tell about code file files'.split(' '));
const termsOf = q => [...new Set(String(q || '').toLowerCase().split(/[^a-z0-9_$]+/).filter(t => t.length >= 3 && !FILLER.has(t)))];

function folderCounts(left) {
  const dirOf = (f, depth) => f.rel.split('/').slice(0, -1).slice(0, depth).join('/') || '.';
  let depth = 3, groups;
  for (; depth >= 1; depth--) {
    groups = new Map();
    for (const f of left) groups.set(dirOf(f, depth), (groups.get(dirOf(f, depth)) || 0) + 1);
    if (groups.size <= 120) break;
  }
  return [...groups];
}

// One line per file. Past the budget the files that match the question keep their names, then plain paths, then folder counts.
function projectMap(files, question, budget = MAP_BYTES) {
  const size = s => bytesOf(s) + 1;
  const head = 'Project files, one per line: path (length): main names.';
  const line = (f, names) => redactText(`${f.id} (${f.lines} line${f.lines === 1 ? '' : 's'})${names && f.names.length ? ': ' + f.names.join(', ') : ''}`).text;
  const full = files.map(f => line(f, true));
  if (size(head) + full.reduce((n, l) => n + size(l), 0) <= budget) return { text: [head, ...full].join('\n'), listed: files.length, omitted: 0 };

  const terms = termsOf(question);
  const hit = f => terms.some(t => f.rel.toLowerCase().includes(t) || f.names.some(n => n.toLowerCase().includes(t)));
  const order = files.map((f, i) => i), hits = order.filter(i => hit(files[i])), rest = order.filter(i => !hit(files[i]));
  const room = budget - size(head) - FOOTER_BYTES, shown = new Array(files.length).fill(null);
  let used = 0;
  for (const i of hits) {
    if (used + size(full[i]) > room / 2) break;
    shown[i] = full[i]; used += size(full[i]);
  }
  for (const i of [...hits, ...rest]) {
    if (shown[i]) continue;
    const bare = line(files[i], false);
    if (used + size(bare) > room) break;
    shown[i] = bare; used += size(bare);
  }
  const left = files.filter((f, i) => !shown[i]);
  const folders = folderCounts(left), notes = [];
  let spent = 0;
  for (const [dir, n] of folders) {
    const text = redactText(`${dir}/ ${n} files`).text;
    if (spent + size(text) > FOOTER_BYTES - 300) { notes.push(`and ${folders.length - notes.length} more folders`); break; }
    notes.push(text); spent += size(text);
  }
  const intro = `Left out of this list: ${left.length} files in ${folders.length} folders, shown as folder and file count. Only the files above can be requested.`;
  return { text: [head, ...shown.filter(Boolean), intro, ...notes].join('\n'), listed: files.length - left.length, omitted: left.length };
}

const newUsed = () => ({ files: new Set(), lines: 0, bytes: 0, spans: new Map() });

// Lines from a symbol's declaration to the next declaration at the same or a shallower indent.
function aroundSymbol(lines, name) {
  const found = scanSymbols(lines.join('\n'));
  const at = found.findIndex(s => s.name === name);
  if (at < 0) return null;
  const next = found.slice(at + 1).find(s => s.indent <= found[at].indent);
  let end = next ? next.line : lines.length;
  while (end > found[at].line + 1 && !lines[end - 1].trim()) end--;
  return { s: found[at].line + 1, e: end };
}

// The lines to send for one request, inside this request's share and not repeating lines already read.
function chooseSpan(lines, pick, share, byteShare, covered) {
  const n = lines.length, [a, b] = Array.isArray(pick.lines) ? pick.lines : [];
  let s = 1, e = n;
  if (Number.isInteger(a) && Number.isInteger(b) && b >= a && a >= 1 && a <= n) { s = a; e = Math.min(b, n); }
  else if (typeof pick.symbol === 'string') ({ s, e } = aroundSymbol(lines, pick.symbol) || { s, e });
  for (const [from, to] of covered) {
    if (s >= from && s <= to) s = to + 1;
    if (e >= from && e <= to) e = from - 1;
  }
  e = Math.min(e, s + share - 1);
  let end = s - 1, bytes = 0;
  while (end < e && bytes + bytesOf(lines[end]) + 1 <= byteShare) bytes += bytesOf(lines[end++]) + 1;
  return end >= s ? { startLine: s, endLine: end, text: lines.slice(s - 1, end).join('\n'), bytes } : null;
}

// picks come from the model: [{ file, lines?: [start, end], symbol? }]. Only ids of the listed files are honoured.
// used is the running total for this question (newUsed()); skipped names what was asked for but not read.
async function readPicks(picks, files, used) {
  const byId = new Map(files.map(f => [f.id, f])), skipped = [], reads = [], take = [], claimed = new Set(used.files);
  const label = p => String(p?.file ?? p).slice(0, 120);
  for (const p of Array.isArray(picks) ? picks.slice(0, 20) : []) {
    const entry = typeof p?.file === 'string' ? byId.get(p.file) : null;
    if (!entry || (!claimed.has(keyOf(entry)) && claimed.size >= LIMITS.files)) { skipped.push(label(p)); continue; }
    claimed.add(keyOf(entry));
    take.push({ entry, pick: p });
  }
  const share = Math.min(LIMITS.perFile, Math.floor((LIMITS.lines - used.lines) / (take.length || 1)));
  const byteShare = Math.floor((LIMITS.bytes - used.bytes) / (take.length || 1));
  for (const { entry, pick } of take) {
    const lines = share >= 1 && byteShare >= 1 ? await readLines(entry.root, entry.rel) : null;
    const key = keyOf(entry), span = lines && chooseSpan(lines, pick, share, byteShare, used.spans.get(key) || []);
    if (!span) { skipped.push(label(pick)); continue; }
    used.files.add(key); used.lines += span.endLine - span.startLine + 1; used.bytes += span.bytes;
    used.spans.set(key, [...(used.spans.get(key) || []), [span.startLine, span.endLine]]);
    // Redact the full file before slicing so the middle of a multi-line secret never slips out.
    const sentText = redactText(lines.join('\n'), true).text.split('\n').slice(span.startLine - 1, span.endLine).join('\n');
    reads.push({ entry, startLine: span.startLine, endLine: span.endLine, text: span.text, sentText });
  }
  return { reads, skipped };
}

// What the question has already put in front of the model counts against the limits.
function usedBy(ledger, evidence) {
  const used = newUsed();
  const sent = new Map(evidence.map(e => [e.id, e]));
  for (const e of ledger.all()) {
    const s = sent.get(e.id);
    if (!s || e.kind !== 'source' || !e.rel) continue;
    const key = `${e.root}\0${e.rel}`;
    used.files.add(key); used.lines += s.endLine - s.startLine + 1; used.bytes += bytesOf(s.text);
    if (e.side !== 'old') used.spans.set(key, [...(used.spans.get(key) || []), [s.startLine, s.endLine]]);
  }
  return used;
}

// What the model was given, for the list under the answer. Lines of the old side of a change are not in the working file.
function filesRead(ledger, evidence) {
  const sent = evidence && new Map(evidence.map(e => [e.id, e]));
  return ledger.all().filter(e => e.kind === 'source' && e.rel && e.side !== 'old' && (!sent || sent.has(e.id)))
    .map(e => {
      const s = sent ? sent.get(e.id) : e;
      return { root: e.root, rel: e.rel, startLine: s.startLine, endLine: s.endLine, label: `${e.rel}:${s.startLine}–${s.endLine}` };
    });
}

// The same listed files, matched against the question by the plain local search, when the model picked nothing usable.
async function localPicks(question, files) {
  const texts = [], id = new Map(files.map(f => [keyOf(f), f.id]));
  for (const f of files) {
    const lines = await readLines(f.root, f.rel);
    if (lines) texts.push({ root: f.root, rootAlias: f.alias, rel: f.rel, text: lines.join('\n') });
  }
  return discoverCandidates(question, texts).map(c => ({ file: id.get(keyOf(c)), lines: [Math.max(1, c.line - 10), c.line + 25] }));
}

// The provider chain with the one that answered the first round tried first; fallback to the rest stays as configured.
function pinFirst(cfg, pin) {
  return pin && Array.isArray(cfg.chain) && cfg.chain.includes(pin) ? { ...cfg, chain: [pin, ...cfg.chain.filter(id => id !== pin)] } : cfg;
}

const NOT_FOUND = { status: 'local', message: 'Could not find files for that question. Try naming a file, a function or a feature.' };

// Reads the picked files, keeps the real lines in the ledger and puts redacted copies in the draft's request.
async function readInto(draft, files, used, picks) {
  const { ledger } = draft, { reads, skipped } = await readPicks(picks, files, used), sentText = new Map();
  for (const r of reads) {
    const { id } = ledger.issue({
      id: `p${used.issued = (used.issued || 0) + 1}`, kind: 'source', root: r.entry.root, rootAlias: r.entry.alias, rel: r.entry.rel, label: r.entry.id,
      side: 'new', startLine: r.startLine, endLine: r.endLine, text: r.text,
    });
    sentText.set(id, r.sentText);
  }
  const sent = ledger.toPublic().filter(e => sentText.has(e.id)).map(e => ({ ...e, text: sentText.get(e.id) }));
  draft.request = { ...draft.request, evidence: [...draft.request.evidence, ...sent] };
  return { count: reads.length, skipped };
}

// Up to three rounds, each one call, or two over HTTP when the first reply cannot be used: pick files from the map, then answer, or ask once more and answer.
// ask({ request, round, pin, timeoutMs }) makes one call and returns what explain() returns; null means a newer question or a cancel took over.
// writer says what is written. While again is true its reply may also be { read }, to get more files first. data goes along with every call, and onText hears the writing as it comes.
const WALKTHROUGH = { instructions: projectAnswer, reply: again => (again ? readAnswerOrRequest : raw => readAnswer(raw)), data: {}, mapBytes: MAP_BYTES, timeoutMs: 150_000, progress: 'Writing the walkthrough' };
async function askProject({ draft, sources, ask, current, progress, writer = WALKTHROUGH }) {
  const { ledger } = draft, question = draft.request.question, previous = draft.request.previous, used = usedBy(ledger, draft.request.evidence), notRead = [];
  used.bytes += bytesOf(JSON.stringify(writer.data)) + (previous ? bytesOf(JSON.stringify(previous)) : 0);
  progress('Looking at the file list');
  const files = await listFiles(sources);
  if (!current()) return null;
  const query = previous ? `${question} ${previous.question}` : question;
  const map = projectMap(files, query, writer.mapBytes).text;

  async function fetch(picks) {
    const known = new Set(files.map(f => f.id)), count = new Set(picks.map(p => p?.file).filter(f => known.has(f))).size;
    if (count) progress(`Reading ${count} file${count === 1 ? '' : 's'}`);
    const got = await readInto(draft, files, used, picks);
    notRead.push(...got.skipped);
    return got.count;
  }
  const round = (instructions, validate, pin, timeoutMs, onText) => ask({
    request: draft.request, pin, timeoutMs,
    round: { instructions, validate, onText, data: { ...writer.data, map, ...(notRead.length ? { notRead: notRead.map(s => redactText(s).text) } : {}) } },
  });

  const first = await round(projectPick(LIMITS), readRequest, undefined, 60_000);
  if (!current()) return null;
  if (first.status !== 'ready') return first;
  if (!await fetch(first.read) && !await fetch(await localPicks(question, files)) && !(previous && await fetch(await localPicks(query, files))) && !draft.request.evidence.length) return NOT_FOUND;
  if (!current()) return null;

  const write = again => { progress(writer.progress); return round(writer.instructions(again), writer.reply(again), first.providerId, writer.timeoutMs, writer.onText); };
  let answer = await write(true);
  if (!current()) return null;
  if (answer.status === 'ready' && answer.read) {
    await fetch(answer.read);
    if (!current()) return null;
    answer = await write(false);
    if (!current()) return null;
  }
  return answer.status === 'ready' ? { ...answer, reads: filesRead(ledger, draft.request.evidence) } : answer;
}

module.exports = { MAP_BYTES, LIMITS, SKIP_DIRS, listFiles, secretPaths, sourceTexts, readLines, projectMap, readPicks, newUsed, usedBy, readInto, filesRead, pinFirst, askProject };
