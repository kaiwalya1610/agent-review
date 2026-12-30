'use strict';
// Keeps the last accepted copy of every text file and works out what changed
// since. No editor code here, so it can be tested on its own.
const fs = require('fs/promises'), path = require('path'), crypto = require('crypto');
const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const { diff, acceptHunk, rejectHunk, acceptLines, rejectLines, rebase, findHunk, lineCount } = require('./diff');

const MAX_BYTES = 1024 * 1024, MAX_FILES = 20000, MAX_NAMES = 200000;
const MAX_TOTAL = { repo: 300 * 1024 * 1024, plain: 50 * 1024 * 1024 }; // copies kept per project
const MAX_UNDO = 150, MAX_UNDO_BYTES = 5 * 1024 * 1024;
const HARD_SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__']);
const PLAIN_SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next', '.cache', 'target', 'coverage']);
// Vetted's own files at the project root. Anything else under a .vetted folder is reviewed like any file.
const OWN_FILES = new Set(['.vetted/why.jsonl', '.vetted/.gitignore']);
// Never copied to storage, even when the project does not gitignore them.
const SECRET = /(^|\/)(\.env(\.(?!example$|sample$|template$).*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|ed25519|ecdsa|dsa)|credentials(\.json)?|\.npmrc|\.netrc|\.pypirc)$/i;
const sha = t => crypto.createHash('sha1').update(t).digest('hex');
const freshStats = () => ({
  accepted: 0, rejected: 0,
  addedKept: 0, addedReverted: 0,
  removedKept: 0, removedReverted: 0,
  risksCaught: 0,
});

class Tracker extends EventEmitter {
  constructor({ root, storeDir, remove, extraSkip = [] }) {
    super();
    Object.assign(this, { root, storeDir, remove: remove || (p => fs.unlink(p)) });
    this.extraSkip = new Set(extraSkip);
    this.index = new Map();     // path -> { sha, mode }: the accepted copy
    this.current = new Map();   // path -> text on disk, or null if deleted; pending files only
    this.reviewed = new Map();  // path -> { sha, current, hunks } from the latest pending() scan; never saved
    this.undoStack = [];        // [{ id, action, time, label, records }]
    this.redoStack = [];
    this.saving = new Set();    // files the editor is writing right now
    this.others = new Map();    // path -> size:mtime of files that exist but have no copy
    this.times = new Map();     // path -> when an agent last wrote it
    this.edits = new Map();     // path -> number of external write bursts while pending
    this.committed = new Map(); // path -> { hash, subject } when committed by agent
    this.deferred = new Set();  // files user parked for later
    this.ignored = new Set();
    this.notices = new Map();   // path -> { reason, time, canAdopt }: changed, but cannot be reviewed
    this.notes = [];            // rejection notes for agent feedback prompt
    this.decided = 0;           // changes decided since the list was last empty
    this.stats = freshStats();
    this.lastActivity = 0;      // timestamp of latest external write
    this.lastMove = null;
    this.since = 0;             // files older than this were here before tracking
    this.incomplete = false;    // too many files to know every name
    this.wasIgnored = new Set();
    this.repos = [];            // repositories inside this folder, tracked on their own
    this.head = null;
    this.loaded = false;        // index and undo history read in full; until then nothing may be deleted
    this.storeSuspect = false;  // index.json or undo.json exists but cannot be read: never delete
    this.readOnly = false;      // saved data cannot be read or understood: never overwrite it
    this.dead = false;          // the folder was closed: no more writes to its store
    this.obsolete = false;      // some stored copy may have lost its last reference
    this.chain = Promise.resolve();
  }

  // Everything that changes state runs one at a time.
  run(fn) {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  abs(p) { return path.join(this.root, p); }

  git(args, input) {
    return new Promise(resolve => {
      const child = execFile('git', ['-c', 'core.fsmonitor=false', '-C', this.root, ...args],
        { maxBuffer: 64 << 20, timeout: 20000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
        (err, out) => resolve(err && typeof err.code !== 'number' ? null : err && !out ? (err.code === 1 ? '' : null) : out));
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }
  async gitHead() { const h = await this.git(['rev-parse', '-q', '--verify', 'HEAD']); return h ? h.trim() : null; }

  // Inside a git repo, let .gitignore govern dist/build/target/coverage so tracked
  // source folders with those names (e.g. src/target/foo.ts) are never silently dropped.
  outside(p) {
    if (!p || p.startsWith('..') || path.isAbsolute(p) || OWN_FILES.has(p)) return true;
    const skip = this.isRepo ? HARD_SKIP_DIRS : PLAIN_SKIP_DIRS;
    return p.split('/').some(s => skip.has(s) || this.extraSkip.has(s));
  }
  secret(p) { return SECRET.test(p); }
  skipped(p) { return this.outside(p) || this.secret(p); }
  // Content of a file at a commit, as a checkout would write it.
  gitFile(ref, p) {
    return new Promise(resolve => execFile('git', ['-c', 'core.fsmonitor=false', '-C', this.root, 'cat-file', '--filters', `${ref}:./${p}`],
      { encoding: 'buffer', maxBuffer: 8 << 20, timeout: 20000 }, (err, out) => resolve(err ? null : out)));
  }
  // A repository of its own, not a linked worktree of another one.
  async ownRepo(dir) {
    const g = this.abs(dir + '/.git');
    const st = await fs.lstat(g).catch(() => null);
    if (!st) return false;
    return st.isDirectory() || !/[\\/]worktrees[\\/]/.test(await fs.readFile(g, 'utf8').catch(() => ''));
  }
  // Names git ignores, folders collapsed. If one stops being ignored later, we
  // cannot know what was in it, so nothing in it ever counts as new.
  async recordIgnored() {
    if (!this.isRepo) return;
    for (const p of (await this.git(['ls-files', '-z', '-o', '-i', '--exclude-standard', '--directory']) || '').split('\0')) if (p) this.wasIgnored.add(p);
    if (this.wasIgnored.size > 50000) this.incomplete = true;
  }
  wasHidden(p) {
    if (this.wasIgnored.has(p)) return true;
    for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) if (this.wasIgnored.has(p.slice(0, i + 1))) return true;
    return false;
  }
  // Nested repositories and worktrees look after themselves.
  async nested(p) {
    for (let d = path.posix.dirname(p); d !== '.'; d = path.posix.dirname(d)) {
      if (await fs.access(this.abs(d + '/.git')).then(() => true, () => false)) return true;
    }
    return false;
  }
  exists(p) { return fs.access(this.abs(p)).then(() => true, () => false); }
  async sig(p) {
    try { const st = await fs.lstat(this.abs(p)); return st.isFile() ? `${st.size}:${Math.round(st.mtimeMs)}` : undefined; } catch { return null; }
  }
  notice(p, reason, canAdopt = false) {
    this.notices.set(p, { reason, time: Date.now(), canAdopt: !!canAdopt });
    if (this.notices.size > 200) {
      const oldest = this.notices.keys().next().value;
      if (oldest !== undefined) this.notices.delete(oldest);
    }
    this.dirty = true;
  }
  async why(p) {
    const st = await fs.lstat(this.abs(p)).catch(() => null);
    return st && st.size > MAX_BYTES ? 'over 1 MB' : 'not a text file';
  }

  async dropIgnored(paths) {
    if (!this.isRepo || !paths.length) return paths;
    const out = await this.git(['check-ignore', '-z', '--stdin'], paths.join('\0') + '\0');
    const ignored = new Set((out || '').split('\0'));
    return paths.filter(p => !ignored.has(p));
  }

  // { text, mode }, null if missing, undefined if this is not a file we review.
  async read(p) {
    let st;
    try { st = await fs.lstat(this.abs(p)); } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
      return undefined;
    }
    if (!st.isFile() || st.size > MAX_BYTES) return undefined;
    try {
      const buf = await fs.readFile(this.abs(p));
      if (buf.includes(0)) return undefined;
      return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf), mode: st.mode & 0o777 };
    } catch (e) { return e.code === 'ENOENT' ? null : undefined; }
  }

  async list() {
    if (this.isRepo) {
      const out = [...new Set((await this.git(['ls-files', '-z', '-co', '--exclude-standard']) || '').split('\0'))];
      const links = (await this.git(['ls-files', '-z', '-s']) || '').split('\0').filter(l => l.startsWith('160000 ')).map(l => l.split('\t')[1]);
      this.repos = [];
      for (const p of [...out.filter(q => q.endsWith('/')).map(q => q.slice(0, -1)), ...links]) {
        if (!this.outside(p) && await this.ownRepo(p)) this.repos.push(p);
      }
      const linked = new Set(links);
      return out.filter(p => !linked.has(p)).filter(p => !this.skipped(p) && !p.endsWith('/'));
    }
    const out = [];
    this.repos = [];
    const walk = async dir => {
      let ents; try { ents = await fs.readdir(this.abs(dir), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (out.length >= MAX_NAMES) { this.incomplete = true; return; }
        const p = dir ? `${dir}/${e.name}` : e.name;
        if (this.skipped(p)) continue;
        if (e.isDirectory() && await this.exists(p + '/.git')) { if (await this.ownRepo(p)) this.repos.push(p); continue; }
        if (e.isDirectory()) await walk(p); else if (e.isFile()) out.push(p);
      }
    };
    await walk('');
    return out;
  }

  objPath(h) { return path.join(this.storeDir, 'objects', h.slice(0, 2), h.slice(2)); }
  async storeObject(text) {
    if (text === null || text === undefined) return null;
    const h = sha(text), f = this.objPath(h);
    try { await fs.access(f); } catch {
      await fs.mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
      await fs.writeFile(f + '.tmp', text, { mode: 0o600 });
      await fs.rename(f + '.tmp', f);
    }
    return h;
  }
  async readObject(h) {
    if (h === null || h === undefined) return null;
    return fs.readFile(this.objPath(h), 'utf8');
  }
  async setBase(p, text, mode) {
    this.others.delete(p);
    if (text === null) { if (this.index.delete(p)) this.obsolete = true; this.dirty = true; return; }
    const h = await this.storeObject(text);
    const old = this.index.get(p);
    if (old && old.sha !== h) this.obsolete = true;
    this.index.set(p, { sha: h, mode: mode ?? (old && old.mode) ?? 0o644 });
    this.dirty = true;
  }
  async base(p) {
    const e = this.index.get(p);
    return e ? this.readObject(e.sha) : null;
  }
  async replace(f, text) {
    await fs.mkdir(this.storeDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(f + '.tmp', text, { mode: 0o600 });
    await fs.rename(f + '.tmp', f);
  }
  async save() {
    if (!this.dirty || this.readOnly || this.dead) return;
    await this.replace(path.join(this.storeDir, 'index.json'), JSON.stringify({
      root: this.root, head: this.head, files: [...this.index], others: [...this.others],
      times: [...this.times], edits: [...this.edits], committed: [...this.committed],
      deferred: [...this.deferred], ignored: [...this.ignored], wasIgnored: [...this.wasIgnored],
      notices: [...this.notices], notes: this.notes, lastMove: this.lastMove,
      decided: this.decided, stats: this.stats, since: this.since, incomplete: this.incomplete,
    }));
    this.dirty = false;
  }
  async saveUndo() {
    if (this.readOnly || this.dead) return;
    while (this.undoStack.length > MAX_UNDO) { this.undoStack.shift(); this.obsolete = true; }
    while (this.redoStack.length > MAX_UNDO) { this.redoStack.shift(); this.obsolete = true; }
    let text = JSON.stringify({ undo: this.undoStack, redo: this.redoStack });
    while (this.undoStack.length > 1 && text.length > MAX_UNDO_BYTES) {
      this.undoStack.shift(); this.obsolete = true;
      text = JSON.stringify({ undo: this.undoStack, redo: this.redoStack });
    }
    if (text.length > MAX_UNDO_BYTES && this.redoStack.length) {
      this.redoStack = []; this.obsolete = true;
      text = JSON.stringify({ undo: this.undoStack, redo: [] });
    }
    if (text.length > MAX_UNDO_BYTES) this.obsolete = true;
    await this.replace(path.join(this.storeDir, 'undo.json'), text.length > MAX_UNDO_BYTES ? '{"undo":[],"redo":[]}' : text);
  }
  async done() { await this.save(); this.emit('change'); }

  // Normalize loaded undo.json (supports both v0.3 legacy arrays and v0.4 SHA batches).
  // Anything not understood is left on disk untouched: the store becomes read-only.
  loadUndoData(raw) {
    const keep = list => {
      const out = list.filter(b => b && Array.isArray(b.records) && b.records.length);
      if (out.length !== list.length) this.readOnly = this.storeSuspect = true;
      return out;
    };
    this.undoStack = []; this.redoStack = [];
    if (Array.isArray(raw)) {
      this.undoStack = keep(raw.map((entry, idx) => Array.isArray(entry)
        ? { id: `legacy-${idx}`, action: 'unknown', time: 0, label: `${entry.length} file${entry.length === 1 ? '' : 's'}`, records: entry }
        : entry));
    } else if (raw && Array.isArray(raw.undo) && Array.isArray(raw.redo)) {
      this.undoStack = keep(raw.undo); this.redoStack = keep(raw.redo);
    } else if (raw !== null) this.readOnly = this.storeSuspect = true; // null: missing or already flagged by readJson
  }

  // ref: for a worktree an agent just made, the commit it started from.
  start({ ref, since } = {}) {
    return this.run(async () => {
      const begun = Date.now();
      const inside = await this.git(['rev-parse', '--is-inside-work-tree']);
      this.isRepo = !!inside && inside.trim() === 'true';
      const head = await this.gitHead();
      // A missing file is a first run. One that is there but unreadable means the store cannot be trusted.
      const readJson = async name => {
        try { return JSON.parse(await fs.readFile(path.join(this.storeDir, name), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') this.readOnly = this.storeSuspect = true; return null; }
      };
      const saved = await readJson('index.json');
      const names = await this.list();
      if (saved && saved.root === this.root && !Array.isArray(saved.files)) this.readOnly = this.storeSuspect = true;
      if (!saved || saved.root !== this.root || !Array.isArray(saved.files)) {
        this.head = head;
        this.since = since || begun;
        let total = 0;
        const limit = this.isRepo ? MAX_TOTAL.repo : MAX_TOTAL.plain;
        for (const p of names) {
          const d = this.index.size < MAX_FILES && total < limit ? await this.read(p) : undefined;
          if (d) { await this.setBase(p, d.text, d.mode); total += d.text.length; }
          else if (d === undefined) { const g = await this.sig(p); if (g) this.others.set(p, g); }
        }
        await this.recordIgnored();
        if (ref) await this.rewind(ref);
        this.dirty = true;
        // Undo history on disk was not read here, so what it holds must stay.
        if (await fs.access(path.join(this.storeDir, 'undo.json')).then(() => true, () => false)) this.storeSuspect = true;
        this.loaded = true;
      } else {
        this.index = new Map(saved.files);
        this.head = saved.head;
        for (const k of ['others', 'times', 'edits', 'committed', 'notices']) this[k] = new Map(saved[k] || []);
        this.ignored = new Set(saved.ignored || []);
        this.deferred = new Set(saved.deferred || []);
        this.wasIgnored = new Set(saved.wasIgnored || []);
        this.notes = Array.isArray(saved.notes) ? saved.notes : [];
        this.lastMove = saved.lastMove || null;
        this.decided = saved.decided || 0;
        this.stats = { ...freshStats(), ...(saved.stats || {}) };
        this.incomplete = this.incomplete || !!saved.incomplete;
        const stDir = await fs.stat(this.storeDir);
        this.since = saved.since || (stDir.birthtimeMs > 0 ? stDir.birthtimeMs : stDir.ctimeMs);
        if (!saved.others) { // written by an older version
          for (const p of names) if (!this.index.has(p) && await this.read(p) === undefined) { const g = await this.sig(p); if (g) this.others.set(p, g); }
          this.dirty = true;
        }
        for (const [p, e] of [...this.index]) { // a lost copy must not turn into a "new" file
          if (await fs.access(this.objPath(e.sha)).then(() => true, () => false)) continue;
          this.index.delete(p); this.others.set(p, await this.sig(p) || ''); this.dirty = true;
        }
        this.loadUndoData(await readJson('undo.json'));
        this.loaded = true;
        await this.prune();
        const was = new Set(this.times.keys());
        this.restoring = true;
        await this.external([...new Set([...this.index.keys(), ...this.others.keys(), ...names])]);
        this.restoring = false;
        await this.recordIgnored();
        this.dirty = true;
        for (const p of was) if (!this.current.has(p)) { this.times.delete(p); this.edits.delete(p); this.deferred.delete(p); }
      }
      await this.done();
    });
  }
  // Put the accepted copies back to a commit, so work done since shows up.
  async rewind(ref) {
    const z = t => (t || '').split('\0').filter(Boolean);
    const changed = z(await this.git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '--relative', '-z', ref]));
    const fresh = z(await this.git(['ls-files', '-z', '-o', '--exclude-standard']));
    for (const p of new Set([...changed, ...fresh])) {
      if (this.skipped(p) || this.others.has(p)) continue;
      const d = await this.read(p);
      if (d === undefined) continue;
      const buf = changed.includes(p) ? await this.gitFile(ref, p) : null;
      let text = null;
      if (buf) {
        if (buf.includes(0) || buf.length > MAX_BYTES) continue;
        try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { continue; }
      }
      await this.setBase(p, text, d ? d.mode : undefined);
      this.note(p, d && d.text);
      if (this.current.has(p)) { this.times.set(p, Date.now()); this.edits.set(p, 1); }
    }
  }
  // Every stored copy that is safe to look at: plain files with a snapshot name, in
  // real folders. Anything else in the store (symlinks, strangers) is left alone.
  async objects() {
    const dir = path.join(this.storeDir, 'objects'), out = [];
    const top = await fs.lstat(dir).catch(() => null);
    if (!top || !top.isDirectory()) return out;
    for (const a of await fs.readdir(dir).catch(() => [])) {
      const sub = path.join(dir, a), st = /^[0-9a-f]{2}$/.test(a) ? await fs.lstat(sub).catch(() => null) : null;
      if (!st || !st.isDirectory()) continue;
      for (const b of await fs.readdir(sub).catch(() => [])) {
        if (!/^[0-9a-f]{38}(\.tmp)?$/.test(b)) continue;
        const file = path.join(sub, b), fst = await fs.lstat(file).catch(() => null);
        if (fst && fst.isFile()) out.push({ sha: a + b.slice(0, 38), file, size: fst.size, tmp: b.length > 38 });
      }
    }
    return out;
  }
  // Copies the accepted baselines need, and copies only undo/redo need.
  refs() {
    const accepted = new Set([...this.index.values()].map(e => e.sha)), history = new Set();
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const batch of stack) {
        for (const r of batch.records || []) {
          for (const k of ['beforeBaseSha', 'beforeCurSha', 'afterBaseSha', 'afterCurSha']) if (r[k] && !accepted.has(r[k])) history.add(r[k]);
        }
      }
    }
    return { accepted, history };
  }
  get safe() { return this.loaded && !this.storeSuspect; }
  // Remove stored copies nothing points to any more (preserving undo & redo refs).
  // Only call inside run(): a copy being written is not yet referenced.
  async prune() {
    const out = { removed: 0, bytes: 0, errors: [] };
    if (!this.safe) return { ...out, skipped: true };
    const { accepted, history } = this.refs();
    for (const o of await this.objects()) {
      if (!o.tmp && (accepted.has(o.sha) || history.has(o.sha))) continue;
      await fs.unlink(o.file).then(() => { out.removed++; out.bytes += o.size; }, e => { if (e.code !== 'ENOENT') out.errors.push(`${o.file}: ${e.message}`); });
    }
    this.obsolete = out.errors.length > 0;
    return out;
  }
  // What the store holds, split by what keeps each copy alive.
  usage() {
    return this.run(async () => {
      const count = () => ({ count: 0, bytes: 0 });
      const u = { accepted: count(), history: count(), unused: count(), skipped: !this.safe };
      const sum = stack => stack.reduce((a, b) => a + (b.records || []).reduce((x, r) => x + (r.n || 1), 0), 0);
      Object.assign(u, {
        batches: this.undoStack.length + this.redoStack.length, decisions: sum(this.undoStack) + sum(this.redoStack),
        notes: this.notes.length, pending: this.current.size, deferred: this.deferred.size, ignored: this.ignored.size,
      });
      if (u.skipped) return u;
      const { accepted, history } = this.refs();
      for (const o of await this.objects()) {
        const k = !o.tmp && accepted.has(o.sha) ? u.accepted : !o.tmp && history.has(o.sha) ? u.history : u.unused;
        k.count++; k.bytes += o.size;
      }
      return u;
    });
  }
  cleanUnused() { return this.run(() => this.prune()); }
  // Forget undo and redo. Pending changes, accepted copies, notes and the rest stay.
  clearHistory() {
    return this.run(async () => {
      if (!this.safe) return { skipped: true, batches: 0, removed: 0, bytes: 0, errors: [] };
      const old = { undo: this.undoStack, redo: this.redoStack, stats: this.stats, decided: this.decided };
      this.undoStack = []; this.redoStack = []; this.stats = freshStats(); this.decided = 0;
      try {
        await this.saveUndo();
        this.dirty = true;
        await this.save();
      } catch (e) { // nothing is deleted unless the empty history is safely on disk
        this.undoStack = old.undo; this.redoStack = old.redo; this.stats = old.stats; this.decided = old.decided;
        throw e;
      }
      this.obsolete = true;
      const r = await this.prune();
      this.emit('change');
      return { batches: old.undo.length + old.redo.length, ...r };
    });
  }

  // Files a branch switch, pull, merge or reset moved. A plain commit leaves
  // files alone, so it must not count as a review (and records the commit metadata).
  async movedByGit() {
    if (!this.isRepo) return new Set();
    const head = await this.gitHead(), old = this.head;
    if (head === old) return new Set();
    this.head = head; this.dirty = true;
    if (!head || !old) return new Set();
    const log = (await this.git(['log', '-g', '-n', '100', '--format=%H%x09%gs', 'HEAD']) || '').split('\n').filter(Boolean).map(l => l.split('\t'));
    const names = async (...a) => (await this.git(['diff', '--name-only', '--no-renames', '--no-ext-diff', '--relative', '-z', ...a]) || '').split('\0').filter(Boolean);
    const dirty = new Set(await names('HEAD'));
    const end = log.findIndex(([h]) => h === old);
    const moves = end < 0 ? [[head, 'unknown']] : log.slice(0, end).reverse();
    const moved = new Set();
    this.moveWhat = (moves[moves.length - 1] || [])[1] || '';
    let from = old;
    for (const [to, subject = ''] of moves) {
      const commit = /^commit\b/.test(subject);
      if (to !== from) {
        for (const p of await names(from, to)) {
          if (commit) {
            moved.delete(p);
            this.committed.set(p, {
              hash: to.slice(0, 7),
              subject: subject.replace(/^commit(?:\s*\([^)]*\))?:\s*/, '').slice(0, 60),
            });
          } else {
            moved.add(p);
            this.committed.delete(p);
          }
        }
      }
      from = to;
    }
    return new Set([...moved].filter(p => !dirty.has(p)));
  }

  // Files changed on disk by something other than this editor.
  // held: files whose contents were read before this ran.
  async external(paths, held = new Map()) {
    const wasEmpty = this.current.size === 0;
    const isKnown = p => this.index.has(p) || this.current.has(p) || this.others.has(p);
    const known = paths.filter(isKnown);
    const fresh = await this.dropIgnored(paths.filter(p => !isKnown(p) && !this.outside(p)));
    const moved = await this.movedByGit();
    let movedCount = 0;
    let touched = false;
    for (const p of new Set([...known, ...fresh, ...[...moved].filter(q => !this.skipped(q))])) {
      if (this.secret(p) && !this.index.has(p)) {
        if (await this.sig(p)) this.notice(p, 'looks like a secret, so it was not read', false);
        continue;
      }
      if (this.others.has(p)) {
        const g = await this.sig(p);
        if (g === this.others.get(p)) continue;
        if (g) this.others.set(p, g); else this.others.delete(p);
        this.dirty = true;
        if (!moved.has(p)) this.notice(p, g ? 'changed, but there is no earlier copy' : 'deleted, but there is no earlier copy', !!g);
        continue;
      }
      if (!isKnown(p) && !moved.has(p)) {
        const st = await fs.lstat(this.abs(p)).catch(() => null);
        if (!st || !st.isFile() || await this.nested(p)) continue;
        // Fallback to ctimeMs on Linux/SSH filesystems where birthtimeMs is 0.
        const born = st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
        if (this.incomplete || (born > 0 && born < this.since) || this.wasHidden(p)) {
          const g = await this.sig(p);
          if (g) this.others.set(p, g);
          this.notice(p, 'was here before tracking', !!g);
          continue;
        }
      }
      const d = held.get(p) || await this.read(p);
      // Checked after reading: what we read may be the user's own save, which userSaved() handles.
      if (this.saving.has(p) && !held.has(p)) continue;
      if (d === undefined) {
        const g = await this.sig(p);
        if (g && !this.index.has(p)) this.others.set(p, g);
        if (g && !moved.has(p)) this.notice(p, await this.why(p), false);
        this.current.delete(p);
        continue;
      }
      if (moved.has(p) || this.ignored.has(p)) {
        const e = this.index.get(p);
        if (moved.has(p) && (d ? !e || e.sha !== sha(d.text) : e)) movedCount++;
        await this.setBase(p, d && d.text, d && d.mode);
        this.current.delete(p); this.times.delete(p); this.edits.delete(p); this.committed.delete(p); this.deferred.delete(p);
        continue;
      }
      const before = this.current.get(p);
      this.note(p, d && d.text);
      if (this.current.has(p) && this.current.get(p) !== before) {
        if (!(before === undefined && this.times.has(p))) this.times.set(p, Date.now());
        if (!this.restoring) {
          this.edits.set(p, (this.edits.get(p) || 0) + 1);
          touched = true;
        }
        this.dirty = true;
      }
      if (!this.current.has(p)) {
        this.times.delete(p); this.edits.delete(p); this.committed.delete(p); this.deferred.delete(p);
      }
    }
    if (touched) this.lastActivity = Date.now();
    if (movedCount) { this.lastMove = { count: movedCount, what: this.moveWhat, time: Date.now() }; this.dirty = true; }
    if (wasEmpty && this.current.size && !this.restoring) {
      this.decided = 0;
      this.stats = freshStats();
      this.dirty = true;
    }
  }
  // Baseline an unreviewable/pre-existing file from its current contents so future edits are tracked.
  adopt(p) {
    return this.run(async () => {
      if (this.secret(p)) return false;
      const d = await this.read(p);
      if (!d) return false;
      this.others.delete(p);
      this.wasIgnored.delete(p);
      this.notices.delete(p);
      await this.setBase(p, d.text, d.mode);
      this.current.delete(p);
      this.dirty = true;
      await this.done();
      return true;
    });
  }
  defer(p, on) {
    return this.run(async () => {
      if (on) this.deferred.add(p); else this.deferred.delete(p);
      this.dirty = true;
      await this.done();
    });
  }
  ignore(p, on) {
    return this.run(async () => {
      if (on) {
        this.ignored.add(p);
        this.deferred.delete(p);
        if (this.current.has(p)) {
          const d = await this.read(p);
          if (d !== undefined) await this.setBase(p, d && d.text, d && d.mode);
          this.current.delete(p); this.times.delete(p); this.edits.delete(p); this.committed.delete(p);
        }
      } else this.ignored.delete(p);
      this.dirty = true;
      await this.done();
    });
  }
  addNote(entry) {
    return this.run(async () => {
      this.notes.push({ id: crypto.randomBytes(6).toString('hex'), time: Date.now(), ...entry });
      if (this.notes.length > 100) this.notes.shift();
      this.dirty = true;
      await this.done();
    });
  }
  removeNote(id) {
    return this.run(async () => {
      this.notes = this.notes.filter(n => n.id !== id);
      this.dirty = true;
      await this.done();
    });
  }
  clearNotes() {
    return this.run(async () => {
      this.notes = [];
      this.dirty = true;
      await this.done();
    });
  }
  dismissNotices() { return this.run(async () => { this.notices.clear(); this.lastMove = null; this.dirty = true; await this.done(); }); }
  note(p, text) {
    const e = this.index.get(p);
    if (e ? text !== null && sha(text) === e.sha : text === null) this.current.delete(p);
    else this.current.set(p, text);
  }
  changed(paths) { return this.run(async () => { await this.external(paths); await this.done(); }); }

  // A clean document changed. Usually the editor reloaded it from disk, but the
  // first keystroke of an edit looks the same, so only trust it if disk agrees.
  // Read at once, not when its turn comes: the user's own save may land first, and what was reloaded would pass for theirs.
  reloaded(p, seen) {
    const reading = this.read(p);
    return this.run(async () => {
      const d = await reading, same = t => t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      if (!d || same(d.text) !== same(seen)) return;
      await this.external([p], new Map([[p, d]]));
      await this.done();
    });
  }

  // The user saved this file in the editor.
  userSaved(p) {
    return this.run(async () => {
      if (!this.index.has(p) && !this.current.has(p) && (this.skipped(p) || await this.nested(p) || !(await this.dropIgnored([p])).length)) { this.saving.delete(p); return; }
      const d = await this.read(p);
      this.saving.delete(p);
      if (!d) return;
      this.others.delete(p); this.notices.delete(p);
      if (!this.current.has(p)) await this.setBase(p, d.text, d.mode);
      else {
        const b = await this.base(p), cur = this.current.get(p);
        if (b !== null) await this.setBase(p, rebase(b, cur ?? '', d.text), undefined);
        this.note(p, d.text);
      }
      await this.done();
    });
  }
  under(p) { return [...new Set([...this.index.keys(), ...this.current.keys()])].filter(k => k === p || k.startsWith(p + '/')); }
  userDeleted(p) {
    return this.run(async () => {
      for (const k of this.under(p)) {
        if (await this.read(k) !== null) continue;
        await this.setBase(k, null); this.current.delete(k); this.times.delete(k); this.edits.delete(k); this.committed.delete(k); this.deferred.delete(k);
      }
      await this.done();
    });
  }
  userRenamed(from, to) {
    return this.run(async () => {
      const keys = [...new Set([...this.under(from), ...this.ignored])].filter(k => k === from || k.startsWith(from + '/'));
      for (const k of keys) {
        const n = to + k.slice(from.length), e = this.index.get(k);
        const time = this.times.get(k), edits = this.edits.get(k), committed = this.committed.get(k);
        const deferred = this.deferred.has(k), ignored = this.ignored.has(k);
        this.index.delete(k); this.current.delete(k); this.times.delete(k); this.edits.delete(k); this.committed.delete(k); this.deferred.delete(k); this.ignored.delete(k); this.dirty = true;
        if (this.skipped(n)) continue;
        if (e) this.index.set(n, e);
        if (ignored) { this.ignored.add(n); continue; }
        const d = await this.read(n);
        if (d !== undefined) this.note(n, d && d.text);
        if (this.current.has(n)) {
          if (time !== undefined) this.times.set(n, time);
          if (edits !== undefined) this.edits.set(n, edits);
          if (committed !== undefined) this.committed.set(n, committed);
          if (deferred) this.deferred.add(n);
        }
      }
      await this.done();
    });
  }

  kind(p) { return this.current.get(p) === null ? 'deleted' : this.index.has(p) ? 'modified' : 'created'; }
  has(p) { return this.current.has(p); }
  async hunks(p) {
    if (!this.current.has(p)) return [];
    const seen = this.reviewed.get(p);
    if (seen && seen.sha === this.index.get(p)?.sha && seen.current === this.current.get(p)) return seen.hunks.map(h => ({ ...h }));
    return diff(await this.base(p) ?? '', this.current.get(p) ?? '');
  }
  // The accepted text of p and what it was read against, or null if either side keeps moving.
  async steadyBase(p) {
    for (let tries = 0; tries < 2 && this.current.has(p); tries++) {
      const sha = this.index.get(p)?.sha, current = this.current.get(p);
      let text;
      try { text = await this.base(p) ?? ''; }
      catch (e) {
        if (e.code !== 'ENOENT' || sha === this.index.get(p)?.sha) throw e; // only a replaced copy may be gone
        continue;
      }
      if (sha === this.index.get(p)?.sha && current === this.current.get(p)) return { sha, current, text };
    }
    return null;
  }
  pendingPaths() { return [...this.current.keys()].sort(); }
  async pending() {
    const out = [], reviewed = new Map();
    for (const p of this.pendingPaths()) {
      const seen = await this.steadyBase(p);
      const baseText = seen ? seen.text : this.current.has(p) ? await this.base(p) ?? '' : '';
      if (!this.current.has(p)) continue; // decided while its copy was read
      const current = seen ? seen.current : this.current.get(p); // the text the copy was read against
      const curText = current ?? '';
      const hs = diff(baseText, curText);
      if (seen) reviewed.set(p, { sha: seen.sha, current, hunks: hs.map(h => ({ ...h })) });
      const totalLines = lineCount(baseText || curText);
      out.push({
        path: p,
        kind: this.kind(p),
        changes: Math.max(1, hs.length),
        time: this.times.get(p) || 0,
        edits: this.edits.get(p) || 1,
        committed: this.committed.get(p) || null,
        deferred: this.deferred.has(p),
        totalLines,
        text: current === null ? baseText : curText,
        hunks: hs,
        added: hs.reduce((a, h) => a + lineCount(h.newText), 0),
        removed: hs.reduce((a, h) => a + lineCount(h.oldText), 0),
      });
    }
    this.reviewed = reviewed;
    return out;
  }

  async write(p, text, mode) {
    const f = this.abs(p), root = await fs.realpath(this.root);
    let dir = path.dirname(f);
    // Check the nearest existing parent before creating folders, so a
    // symlinked folder cannot send a write outside the project.
    for (let d = dir; ; d = path.dirname(d)) {
      const real = await fs.realpath(d).catch(() => null);
      if (real === null) continue;
      if (real !== root && !real.startsWith(root + path.sep)) throw new Error(`${p} is outside the project`);
      break;
    }
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(f, text, mode === undefined ? {} : { mode });
  }

  // Accept or reject one hunk (key), a line selection, or a whole file.
  // Returns a compact SHA-referenced undo record, or null if the change is gone.
  async apply(p, action, keyOrOpt) {
    const d = await this.read(p);
    if (d === undefined) return null;
    this.note(p, d && d.text);
    if (!this.current.has(p)) return null;

    const entry = this.index.get(p);
    const before = { base: await this.base(p), cur: this.current.get(p) };
    const after = { ...before };
    const kind = this.kind(p);
    const prevTime = this.times.get(p) || 0;
    const isSel = !!(keyOrOpt && keyOrOpt.selection);
    const key = isSel ? null : keyOrOpt;
    const h = key && findHunk(diff(before.base ?? '', before.cur ?? ''), key);
    if (key && !h) return null; // not the change that was on screen, also when the whole file is new or gone
    let n = 1, added = 0, removed = 0;

    if (isSel) {
      const { start, end, side = 'modified', seen } = keyOrOpt.selection;
      const baseText = before.base ?? '', curText = before.cur ?? '', plain = t => t.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      if (seen !== undefined && plain(seen) !== plain(side === 'original' ? baseText : curText)) return null; // the selected line numbers belong to older text
      const beforeHs = diff(baseText, curText);
      const res = action === 'accept'
        ? acceptLines(baseText, curText, start, end, side)
        : rejectLines(baseText, curText, start, end, side);
      if (!res.changed) return null;
      if (kind === 'created') {
        if (action === 'accept') after.base = res.baseline;
        else after.cur = res.current === '' ? null : res.current;
      } else if (kind === 'deleted') {
        if (action === 'accept') after.base = res.baseline === '' ? null : res.baseline;
        else after.cur = res.current;
      } else {
        if (action === 'accept') after.base = res.baseline;
        else after.cur = res.current;
      }
      const afterHs = diff(after.base ?? '', after.cur ?? '');
      const bAdd = beforeHs.reduce((a, h) => a + lineCount(h.newText), 0);
      const bRem = beforeHs.reduce((a, h) => a + lineCount(h.oldText), 0);
      const aAdd = afterHs.reduce((a, h) => a + lineCount(h.newText), 0);
      const aRem = afterHs.reduce((a, h) => a + lineCount(h.oldText), 0);
      added = Math.max(0, bAdd - aAdd);
      removed = Math.max(0, bRem - aRem);
      n = Math.max(1, res.changed);
    } else if (key && kind === 'modified') {
      if (action === 'accept') after.base = acceptHunk(before.base, h);
      else after.cur = rejectHunk(before.cur, h);
      added = lineCount(h.newText);
      removed = lineCount(h.oldText);
      n = 1;
    } else {
      const hs = diff(before.base ?? '', before.cur ?? '');
      if (action === 'accept') after.base = before.cur;
      else after.cur = before.base;
      added = hs.reduce((a, h) => a + lineCount(h.newText), 0);
      removed = hs.reduce((a, h) => a + lineCount(h.oldText), 0);
      n = Math.max(1, hs.length);
    }

    if (after.base !== before.base) await this.setBase(p, after.base, d ? d.mode : undefined);
    if (after.cur !== before.cur) await this.put(p, after.cur, before.cur, entry && entry.mode);
    this.note(p, after.cur);

    return {
      path: p,
      action,
      kind,
      prevTime,
      n,
      added,
      removed,
      mode: entry ? entry.mode : d && d.mode,
      beforeBaseSha: await this.storeObject(before.base),
      beforeCurSha: await this.storeObject(before.cur),
      afterBaseSha: await this.storeObject(after.base),
      afterCurSha: await this.storeObject(after.cur),
    };
  }
  // Write only if the file still holds what we think it does.
  async put(p, text, expected, mode) {
    const now = await this.read(p);
    if (now === undefined || (now && now.text) !== expected) throw new Error(`${p} changed while applying. Try again.`);
    if (text === null) await this.remove(this.abs(p)); else await this.write(p, text, now ? undefined : mode);
  }

  applyStatsDelta(records, sign, riskCaught = 0) {
    for (const r of records) {
      const n = r.n || 1;
      const act = r.action || 'accept';
      if (act === 'accept') {
        this.stats.accepted = Math.max(0, this.stats.accepted + sign * n);
        this.stats.addedKept = Math.max(0, this.stats.addedKept + sign * (r.added || 0));
        this.stats.removedKept = Math.max(0, this.stats.removedKept + sign * (r.removed || 0));
      } else {
        this.stats.rejected = Math.max(0, this.stats.rejected + sign * n);
        this.stats.addedReverted = Math.max(0, this.stats.addedReverted + sign * (r.added || 0));
        this.stats.removedReverted = Math.max(0, this.stats.removedReverted + sign * (r.removed || 0));
      }
    }
    if (riskCaught) this.stats.risksCaught = Math.max(0, this.stats.risksCaught + sign * riskCaught);
  }

  batchLabel(action, records) {
    if (action !== 'accept' && action !== 'reject') return `${records.length} file${records.length === 1 ? '' : 's'}`;
    const verb = action === 'accept' ? 'Accepted' : 'Rejected';
    if (records.length === 1) {
      const r = records[0], n = r.n || 1;
      const name = path.posix.basename(r.path);
      return `${verb} ${name} (${n} ${n === 1 ? 'change' : 'changes'})`;
    }
    const total = records.reduce((a, r) => a + (r.n || 1), 0);
    return `${verb} ${records.length} files (${total} ${total === 1 ? 'change' : 'changes'})`;
  }

  decide(action, targets, opts = {}) {
    return this.run(async () => {
      const records = [], errors = [];
      for (const t of targets || this.pendingPaths().map(q => ({ path: q }))) {
        try {
          const arg = t.selection ? { selection: t.selection } : t.key;
          const r = await this.apply(t.path, action, arg);
          if (r) records.push(r);
        } catch (e) { errors.push(e.message); }
      }
      if (records.length) {
        const batch = {
          id: opts.batchId || `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
          action,
          time: Date.now(),
          label: opts.label || this.batchLabel(action, records),
          riskCaught: opts.riskCaught || 0,
          records,
        };
        this.undoStack.push(batch);
        if (this.redoStack.length) this.obsolete = true;
        this.redoStack = [];
        this.decided += records.reduce((a, r) => a + (r.n || 1), 0);
        this.applyStatsDelta(records, 1, batch.riskCaught);
        for (const r of records) {
          if (!this.current.has(r.path)) {
            this.times.delete(r.path);
            this.edits.delete(r.path);
            this.committed.delete(r.path);
            this.deferred.delete(r.path);
          }
        }
        this.dirty = true;
        await this.saveUndo();
      }
      await this.done();
      return { count: records.length, errors, records };
    });
  }

  async resolveRecord(r) {
    if ('beforeBaseSha' in r || 'afterCurSha' in r) {
      return {
        before: { base: await this.readObject(r.beforeBaseSha), cur: await this.readObject(r.beforeCurSha) },
        after: { base: await this.readObject(r.afterBaseSha), cur: await this.readObject(r.afterCurSha) },
      };
    }
    return { before: r.before, after: r.after };
  }

  undo(batchId) {
    return this.run(async () => {
      const idx = batchId !== undefined
        ? this.undoStack.findIndex(b => b.id === batchId)
        : this.undoStack.length - 1;
      if (idx < 0) return { count: 0, errors: [] };
      const batch = this.undoStack[idx];
      const errors = [], undone = [], failed = [];
      // Going back past a later decision would quietly drop it, and undoing that one next would accept this one again.
      // Refuse the whole batch: undoing only part of it would leave the rest with no way back.
      for (const r of new Map(batch.records.map(x => [x.path, x])).values()) {
        const { after } = await this.resolveRecord(r).catch(() => ({})); // a missing copy is reported below
        const now = after && await this.read(r.path);
        if (now !== undefined && (now && now.text) === after.cur && await this.base(r.path) !== after.base) errors.push(`${r.path} has a later decision. Undo that one first.`);
      }
      if (errors.length) return { count: 0, errors, label: batch.label };
      for (const r of [...batch.records].reverse()) {
        try {
          const { before, after } = await this.resolveRecord(r);
          const now = await this.read(r.path);
          if (now === undefined || (now && now.text) !== after.cur) throw new Error(`${r.path} changed since, so it was left alone. Pick an earlier decision from the history list to undo that instead.`);
          if (before.cur !== after.cur) await this.put(r.path, before.cur, after.cur, r.mode);
          await this.setBase(r.path, before.base, r.mode);
          this.note(r.path, before.cur);
          if (this.current.has(r.path)) this.times.set(r.path, r.prevTime || Date.now());
          this.decided = Math.max(0, this.decided - (r.n || 1));
          undone.push(r);
        } catch (e) { failed.push(r); errors.push(e.message); }
      }
      if (!undone.length) return { count: 0, errors, label: batch.label }; // nothing moved: the batch stays where it was
      undone.reverse();
      const risk = batch.riskCaught || 0;
      if (failed.length) {
        failed.reverse();
        // Keep failed records under the original batch id with riskCaught cleared so counts are never applied twice.
        this.undoStack[idx] = { ...batch, riskCaught: 0, label: this.batchLabel(batch.action, failed), records: failed };
        this.redoStack.push({ ...batch, id: `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, label: this.batchLabel(batch.action, undone), records: undone });
      } else {
        this.undoStack.splice(idx, 1);
        this.redoStack.push({ ...batch, records: undone });
      }
      this.obsolete = true;
      this.applyStatsDelta(undone, -1, risk);
      this.dirty = true;
      await this.saveUndo();
      await this.done();
      return { count: undone.length, errors, label: batch.label };
    });
  }

  redo(batchId) {
    return this.run(async () => {
      const idx = batchId !== undefined
        ? this.redoStack.findIndex(b => b.id === batchId)
        : this.redoStack.length - 1;
      if (idx < 0) return { count: 0, errors: [] };
      const batch = this.redoStack[idx];
      const errors = [], redone = [], failed = [];
      for (const r of batch.records) {
        try {
          const { before, after } = await this.resolveRecord(r);
          const now = await this.read(r.path);
          if (now === undefined || (now && now.text) !== before.cur) throw new Error(`${r.path} changed since, so redo skipped it.`);
          if (after.cur !== before.cur) await this.put(r.path, after.cur, before.cur, r.mode);
          await this.setBase(r.path, after.base, r.mode);
          this.note(r.path, after.cur);
          if (!this.current.has(r.path)) {
            this.times.delete(r.path); this.edits.delete(r.path); this.committed.delete(r.path); this.deferred.delete(r.path);
          }
          this.decided += (r.n || 1);
          redone.push(r);
        } catch (e) { failed.push(r); errors.push(e.message); }
      }
      if (!redone.length) return { count: 0, errors, label: batch.label };
      const risk = batch.riskCaught || 0;
      if (failed.length) {
        this.redoStack[idx] = { ...batch, riskCaught: 0, label: this.batchLabel(batch.action, failed), records: failed };
        this.undoStack.push({ ...batch, id: `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, label: this.batchLabel(batch.action, redone), records: redone });
      } else {
        this.redoStack.splice(idx, 1);
        this.undoStack.push({ ...batch, records: redone });
      }
      this.obsolete = true;
      this.applyStatsDelta(redone, 1, risk);
      this.dirty = true;
      await this.saveUndo();
      await this.done();
      return { count: redone.length, errors, label: batch.label };
    });
  }
}

module.exports = { Tracker };
