'use strict';
const vscode = require('vscode');
const path = require('path'), fs = require('fs/promises'), crypto = require('crypto'), os = require('os');
const { Tracker } = require('./tracker');
const { diff, rebase } = require('./diff');
const { flags, riskReport, categorize, groups, formatFeedbackPrompt, SEVERITY_ORDER } = require('./summary');
const { annotateHunks } = require('./symbols');
const { Sidebar } = require('./sidebar');
const { buildExplainPrompt, contextAround, sanitizeExplanation, explainKey } = require('./explain/prompt');
const { DEFAULT_MODEL, resolveModel, abortable, runCursor, loadSdk } = require('./explain/cursor');
const { ExplainCache } = require('./explain/cache');
const { ExplainThreads } = require('./explain/threads');
const { detectSecrets } = require('./explain/secrets');

const SCHEME = 'agent-review';
const { Uri, Range } = vscode;
const noBom = s => s.replace(/^\uFEFF/, '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const MAC = process.platform === 'darwin';
const KEYS = MAC
  ? { accept: '⌥↵', reject: '⌥⇧↵' }
  : { accept: 'Alt+Enter', reject: 'Alt+Shift+Enter' };
const svgGutter = color => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="6" height="16"><rect x="1" y="0" width="3" height="16" rx="1" fill="${color}"/></svg>`;
  return Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
};

class Review {
  constructor(context) {
    this.context = context;
    this.folders = new Map(); // folder path -> { tracker, queue, flush, subs }
    this.summary = [];        // pending files across folders
    this.plain = new Set();   // files the user asked to see without the diff
    this.knownPending = new Set();
    this.baseVersions = new Map(); // uri.fsPath -> last base sha/len
    this.symCache = new Map();     // uri.fsPath -> { key, symbols }
    this.seq = 0;
    this.writing = false;
    this.writeTimer = null;
    this.recapDismissed = false;
    this.lensChanged = new vscode.EventEmitter();
    this.baseChanged = new vscode.EventEmitter();
    this.badgeChanged = new vscode.EventEmitter();
    this.messages = [];       // things worth knowing that are not changes
    this.status = vscode.window.createStatusBarItem('agentReview', vscode.StatusBarAlignment.Left, 100);
    this.status.name = 'Inline Accept';
    this.status.command = 'agentReview.menu';
    this.added = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('diffEditor.insertedLineBackground'),
      overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.addedForeground'),
      gutterIconPath: svgGutter('#3fb950'),
      gutterIconSize: 'contain',
    });
    this.removed = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.deletedForeground'),
      gutterIconPath: svgGutter('#f85149'),
      gutterIconSize: 'contain',
    });
    this.risky = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.warningForeground'),
      gutterIconPath: svgGutter('#d29922'),
      gutterIconSize: 'contain',
    });
    // The change under the cursor: a coloured edge plus Accept / Reject pills.
    this.spots = new Map(); // document uri -> [{ range, md, removedNote }]
    this.focused = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderStyle: 'solid',
      borderWidth: '0 0 0 3px',
      borderColor: new vscode.ThemeColor('agentReview.focusedChangeBorder'),
    });
    const pill = (bg, fg, margin) => ({
      color: new vscode.ThemeColor(fg),
      backgroundColor: new vscode.ThemeColor(bg),
      fontWeight: '600',
      margin,
      // Decoration attachments take no padding or radius; this is the usual way to add them.
      textDecoration: 'none; padding: 0 8px; border-radius: 4px; letter-spacing: .01em;',
    });
    this.pills = vscode.window.createTextEditorDecorationType({
      before: pill('agentReview.acceptBackground', 'agentReview.acceptForeground', '0 0 0 2.5em'),
      after: pill('agentReview.rejectBackground', 'agentReview.rejectForeground', '0 0 0 6px'),
    });
    this.sidebar = new Sidebar(this);
    // "Why?" explanations
    this.threads = new ExplainThreads(vscode);
    this.inflight = new Map();   // threadKey -> promise of a run
    this.running = new Set();    // AbortControllers of runs still going
    this.sdkLoader = () => loadSdk();
    this.sdk = null;
    this.modelChoice = null;     // { sig, choice }
    this.explainCache = null;
  }

  cfg(key, fallback) {
    const val = vscode.workspace.getConfiguration('agentReview').get(key);
    return val === undefined ? fallback : val;
  }

  nextBatchId() {
    return `${Date.now()}-${++this.seq}`;
  }

  markActivity() {
    this.writing = true;
    clearTimeout(this.writeTimer);
    this.writeTimer = setTimeout(() => {
      this.writing = false;
      this.sidebar.update();
    }, 4000);
    if (this.writeTimer && typeof this.writeTimer.unref === 'function') this.writeTimer.unref();
  }

  // ---- folders and file events ----
  get storage() { return (this.context.storageUri || this.context.globalStorageUri).fsPath; }
  async addFolder(folder) {
    if (folder.uri.scheme !== 'file') return;
    const root = folder.uri.fsPath;
    const only = this.cfg('onlyFolders', []) || [];
    if (only.length && !only.includes(path.basename(root))) return;
    // A folder inside one we already cover is covered by it.
    for (const [r, f] of this.folders) { const rel = this.rel(r, root); if (rel && !f.tracker.repos.includes(rel)) return; }
    const home = os.homedir(), broad = [home, ...['Documents', 'Desktop', 'Downloads'].map(d => path.join(home, d))];
    if (root === home || this.rel(root, home) || (broad.includes(root) && !await this.exists(path.join(root, '.git')))) {
      this.messages.push(`${path.basename(root) || root} is too broad to track. Open a project folder instead.`);
      return;
    }
    await this.addRoot(root, {});
  }
  exists(p) { return fs.access(p).then(() => true, () => false); }
  async addRoot(root, { label, parent, worktree }) {
    if (this.folders.has(root)) return;
    const id = crypto.createHash('sha1').update(root).digest('hex').slice(0, 16), storeDir = path.join(this.storage, id);
    const extraSkip = this.cfg('extraSkipDirs', []) || [];
    const tracker = new Tracker({ root, storeDir, remove: p => this.trash(p), extraSkip });
    const f = { tracker, label, parent, worktree, queue: new Set(), timer: null, first: 0, tries: 0, subs: [], children: new Set() };
    this.folders.set(root, f);
    const mine = uri => { const m = this.find(uri); return m && m.root === root ? m.rel : null; };
    const on = uri => { const rel = mine(uri); if (rel && !tracker.outside(rel)) this.enqueue(f, rel); };
    const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.file(root), '**/*'));
    f.subs.push(w, w.onDidChange(on), w.onDidCreate(on), w.onDidDelete(uri => {
      const rel = mine(uri);
      if (!rel || tracker.outside(rel)) return;
      const inside = tracker.under(rel); // a deleted folder is one event
      for (const p of inside.length ? inside : [rel]) this.enqueue(f, p);
    }));
    let begin = {};
    if (worktree && !await this.exists(path.join(storeDir, 'index.json'))) begin = await this.worktreeStart(tracker, parent);
    await tracker.start(begin);
    tracker.on('change', () => this.refresh());

    // Git moves files first and records it afterwards, so look again then.
    const log = ((await tracker.git(['rev-parse', '--git-path', 'logs/HEAD'])) || '').trim();
    if (tracker.isRepo && log) {
      const abs = path.resolve(root, log);
      f.lock = path.join(path.dirname(path.dirname(abs)), 'index.lock');
      const g = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.file(path.dirname(abs)), 'HEAD'));
      f.subs.push(g, g.onDidChange(() => this.enqueue(f)), g.onDidCreate(() => this.enqueue(f)));
      if (!worktree) {
        const common = path.resolve(root, ((await tracker.git(['rev-parse', '--git-common-dir'])) || '').trim());
        const t = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.file(common), 'worktrees/*/HEAD'));
        const look = () => { clearTimeout(f.look); f.look = setTimeout(() => this.worktrees(root).catch(e => this.log(e)), 500); };
        f.subs.push(t, t.onDidCreate(look), t.onDidDelete(look), { dispose: () => clearTimeout(f.look) });
      }
    }
    for (const r of tracker.repos.slice(0, 20)) await this.addRoot(path.join(root, r), { label: r, parent: root });
    if (tracker.repos.length > 20) this.messages.push(`Only the first 20 of ${tracker.repos.length} repositories in ${path.basename(root)} are tracked.`);
    if (tracker.isRepo && !worktree) await this.worktrees(root);
  }
  // A worktree made since tracking began starts from the commit it was made
  // at, so nothing an agent did there is missed. Older ones start from now.
  async worktreeStart(tracker, parent) {
    const st = await fs.stat(path.join(tracker.root, '.git')).catch(() => null);
    const made = st ? (st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs) : 0;
    const p = this.folders.get(parent);
    if (!made || !p || made < p.tracker.since) return {};
    const log = ((await tracker.git(['log', '-g', '--format=%H', 'HEAD'])) || '').trim().split('\n');
    const ref = log[log.length - 1];
    return /^[0-9a-f]{40,64}$/.test(ref) ? { ref, since: made } : {};
  }
  // Agents often work in their own git worktree. Follow the ones that belong
  // to an open project.
  async worktrees(root) {
    const f = this.folders.get(root);
    if (!f || f.worktree) return;
    const real = p => fs.realpath(p).catch(() => null);
    const top = await real(((await f.tracker.git(['rev-parse', '--show-toplevel'])) || '').trim());
    const prefix = ((await f.tracker.git(['rev-parse', '--show-prefix'])) || '').trim();
    const list = ((await f.tracker.git(['worktree', 'list', '--porcelain', '-z'])) || '').split('\0\0').map(b => b.split('\0')).filter(b => /^worktree /.test(b[0] || ''));
    const main = list.length ? await real(list[0][0].slice(9)) : null;
    const want = new Map();
    if (top && main === top) {
      for (const b of list.slice(1, 21)) {
        const at = await real(b[0].slice(9)), dir = at && path.join(at, prefix);
        if (dir && await this.exists(dir)) want.set(dir.replace(/\/$/, ''), path.basename(at));
      }
    }
    for (const [dir, name] of want) {
      if (!this.folders.has(dir)) { await this.addRoot(dir, { label: `worktree ${name}`, parent: root, worktree: true }); f.children.add(dir); }
    }
    for (const dir of [...f.children]) {
      if (want.has(dir)) continue;
      f.children.delete(dir);
      const gone = this.folders.get(dir);
      if (!gone || await this.exists(dir)) continue;
      const n = gone.tracker.current.size, store = gone.tracker.storeDir;
      this.removeFolder(dir);
      if (n) this.messages.push(`${gone.label} was removed with ${plural(n, 'undecided file')}.`);
      if (path.dirname(store) === this.storage) await fs.rm(store, { recursive: true, force: true });
    }
    await this.refresh();
  }
  async syncWorkspaceFolders() {
    const only = this.cfg('onlyFolders', []) || [];
    const extraSkip = new Set(this.cfg('extraSkipDirs', []) || []);
    for (const [root, f] of [...this.folders]) {
      f.tracker.extraSkip = extraSkip;
      if (!f.parent && only.length && !only.includes(path.basename(root))) this.removeFolder(root);
    }
    for (const wf of [...vscode.workspace.workspaceFolders || []].sort((a, b) => a.uri.fsPath.length - b.uri.fsPath.length)) {
      if (!this.folders.has(wf.uri.fsPath)) await this.addFolder(wf);
    }
    await this.refresh();
  }
  // Remote machines often have no Trash; undo still holds the contents there.
  async trash(p) {
    try { await vscode.workspace.fs.delete(Uri.file(p), { useTrash: true }); }
    catch { await fs.unlink(p); }
  }
  removeFolder(root) {
    const f = this.folders.get(root);
    if (!f) return;
    clearTimeout(f.timer);
    f.subs.forEach(s => s.dispose());
    f.tracker.removeAllListeners();
    this.folders.delete(root);
    for (const [r, c] of [...this.folders]) if (c.parent === root) this.removeFolder(r);
  }
  rel(root, p) {
    const r = path.relative(root, p);
    return !r || r.startsWith('..') || path.isAbsolute(r) ? null : r.split(path.sep).join('/');
  }
  enqueue(f, rel) {
    if (rel) f.queue.add(rel);
    f.first = f.first || Date.now();
    clearTimeout(f.timer);
    f.timer = setTimeout(() => this.flush(f), Math.max(0, Math.min(300, f.first + 1500 - Date.now())));
  }
  async flush(f) {
    if (f.lock && f.tries < 20 && await fs.access(f.lock).then(() => true, () => false)) {
      f.tries++;
      f.timer = setTimeout(() => this.flush(f), 300);
      return;
    }
    const paths = [...f.queue];
    f.queue.clear(); f.first = 0; f.tries = 0;
    await f.tracker.changed(paths).catch(e => this.log(e));
  }
  async flushAll() {
    for (const f of this.folders.values()) {
      if (f.queue.size || f.timer) {
        clearTimeout(f.timer); f.timer = null;
        await this.flush(f);
      }
    }
  }
  log(e) { console.error('[agent-review]', e); }
  fail(e) { this.log(e); vscode.window.showErrorMessage(`Inline Accept: ${e.message}`); }

  find(uri) {
    if (!uri || uri.scheme !== 'file') return null;
    let best = null;
    for (const [root, f] of this.folders) {
      const rel = this.rel(root, uri.fsPath);
      if (rel && (!best || root.length > best.root.length)) best = { root, rel, tracker: f.tracker, f };
    }
    return best;
  }
  async user(uri, fn) {
    const m = this.find(uri);
    if (m) await fn(m.tracker, m.rel, m.root);
  }
  async created(uri) {
    const st = await vscode.workspace.fs.stat(uri).then(s => s, () => null);
    if (!st) return;
    const uris = st.type & vscode.FileType.Directory ? await vscode.workspace.findFiles(new vscode.RelativePattern(uri, '**/*'), undefined, 5000) : [uri];
    for (const u of uris) await this.user(u, (t, rel) => t.userSaved(rel));
  }

  async lookupSymbols(uri, textKey) {
    const cached = this.symCache.get(uri.fsPath);
    if (cached && cached.key === textKey) return cached.symbols;
    const openDoc = vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === uri.fsPath);
    if (!openDoc) return null;
    try {
      const syms = await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri);
      if (Array.isArray(syms) && syms.length) {
        this.symCache.set(uri.fsPath, { key: textKey, symbols: syms });
        if (this.symCache.size > 200) this.symCache.delete(this.symCache.keys().next().value);
        return syms;
      }
    } catch { /* fallback to regex symbols */ }
    return null;
  }

  // ---- what to show ----
  refresh() {
    this.refreshing = (this.refreshing || Promise.resolve()).then(() => this.doRefresh()).catch(e => this.log(e));
    return this.refreshing;
  }
  async doRefresh() {
    let all = [], decided = 0;
    const now = Date.now();
    let recentWrite = false;
    for (const [root, f] of this.folders) {
      if (f.tracker.lastActivity && now - f.tracker.lastActivity < 4000) recentWrite = true;
      for (const p of await f.tracker.pending()) {
        const uri = Uri.file(path.join(root, p.path));
        const risk = riskReport(p.path, p.hunks, p.kind, p.totalLines);
        const docSyms = await this.lookupSymbols(uri, `${p.time}:${p.text.length}:${p.changes}`);
        const seen = new Map();
        const annotated = annotateHunks(p.hunks, p.text, docSyms, p.kind).map(h => {
          const ek = explainKey(root, p.path, h.key.oldText, h.key.newText);
          const n = seen.get(ek) || 0;
          seen.set(ek, n + 1);
          return {
            ...h,
            risks: (risk.byHunk[h.index] || []).map(r => ({ level: r.level, label: r.label, line: r.line, category: r.category })),
            explainKey: ek,
            threadKey: `${ek}#${n}`,
          };
        });
        all.push({
          ...p,
          hunks: annotated,
          rawHunks: p.hunks,
          flags: risk.labels,
          riskLevel: risk.level,
          risks: risk.items,
          category: categorize(p.path),
          root,
          label: f.label ? `${f.label}/${p.path}` : p.path,
          where: f.label || '',
          uri,
          tracker: f.tracker,
          id: `${root}\0${p.path}`,
        });
      }
      if (f.tracker.current.size) decided += f.tracker.decided;
    }
    if (recentWrite) this.markActivity();
    this.groups = groups(all);
    all = this.groups.flatMap(g => g.files);
    const old = new Set(this.summary.map(f => f.uri.toString()));
    const newlyPending = all.filter(f => !this.knownPending.has(f.uri.fsPath));
    this.knownPending = new Set(all.map(f => f.uri.fsPath));
    if (all.length) this.recapDismissed = false;
    this.summary = all;
    this.threads.retain(new Map(all.flatMap(f => f.hunks.map(h => [h.threadKey, { uri: f.uri, range: this.explainRange(h) }]))));
    this.decided = all.length ? decided : 0;
    const changes = all.reduce((n, f) => n + f.changes, 0);
    this.total = this.decided + changes;

    const canUndo = [...this.folders.values()].some(f => f.tracker.undoStack.length > 0);
    const canRedo = [...this.folders.values()].some(f => f.tracker.redoStack.length > 0);
    if (all.length) {
      const riskCount = all.filter(f => f.riskLevel === 'critical' || f.riskLevel === 'caution').length;
      const riskTag = riskCount ? ` · $(warning) ${riskCount}` : '';
      this.status.text = `$(diff) ${plural(all.length, 'file')} · ${plural(changes, 'change')}${riskTag}`;
      this.status.tooltip = `Agent changes waiting for review${riskCount ? ` (${plural(riskCount, 'file')} to check)` : ''}. Click for actions.`;
      // Draw the eye when a high-risk change is waiting.
      this.status.backgroundColor = all.some(f => f.riskLevel === 'critical') ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      this.status.show();
    } else this.status.hide();

    await vscode.commands.executeCommand('setContext', 'agentReview.count', all.length);
    await vscode.commands.executeCommand('setContext', 'agentReview.canUndo', canUndo);
    await vscode.commands.executeCommand('setContext', 'agentReview.canRedo', canRedo);
    await this.updateActive();
    this.announce(all.length);
    this.badgeChanged.fire([...new Set([...old, ...all.map(f => f.uri.toString())])].map(u => Uri.parse(u)));
    this.sidebar.update();
    this.lensChanged.fire();

    // Only fire baseChanged for virtual documents whose baseline actually changed.
    for (const d of vscode.workspace.textDocuments) {
      if (d.uri.scheme !== SCHEME) continue;
      const m = this.find(d.uri.with({ scheme: 'file', query: '' }));
      const entry = m && m.tracker.index.get(m.rel);
      const ver = d.uri.query === 'empty' ? 'empty' : (entry ? entry.sha : 'none');
      if (this.baseVersions.get(d.uri.toString()) !== ver) {
        this.baseVersions.set(d.uri.toString(), ver);
        this.baseChanged.fire(d.uri);
      }
    }
    await this.decorateAll();

    // Auto-upgrade an already-open clean active editor when agent edits arrive.
    if (newlyPending.length && this.cfg('autoUpgradeActiveTab', true) && this.cfg('openInlineDiff', true) && !this.advancing) {
      const activeEd = vscode.window.activeTextEditor;
      if (activeEd && activeEd.document && newlyPending.some(f => f.uri.fsPath === activeEd.document.uri.fsPath)) {
        await this.autoOpen(activeEd);
      }
    }
    if (!this.advancing) await this.leaveFinishedDiff();
  }
  // Drives the buttons and keys for the file in front.
  async updateActive() {
    const uri = this.activeUri(), m = uri && this.find(uri);
    const active = !!(m && m.tracker.has(m.rel));
    await vscode.commands.executeCommand('setContext', 'agentReview.active', active);
    await vscode.commands.executeCommand('setContext', 'agentReview.inDiff', !!this.activeDiff());
  }
  // One message when changes first appear, not one per edit.
  announce(count) {
    const first = count > 0 && !this.hadChanges;
    this.hadChanges = count > 0;
    if (!count) clearTimeout(this.announceTimer);
    if (!first || !this.cfg('notify', true)) return;
    this.announceTimer = setTimeout(async () => {
      if (!this.summary.length) return;
      const pick = await vscode.window.showInformationMessage(`An agent changed ${plural(this.summary.length, 'file')}.`, 'Review', 'Accept all');
      if (pick === 'Review') { await vscode.commands.executeCommand('agentReview.sidebar.focus'); await vscode.commands.executeCommand('agentReview.next'); }
      if (pick === 'Accept all') await vscode.commands.executeCommand('agentReview.acceptAll');
    }, 2000);
  }
  decoration(uri) {
    if (uri.scheme !== 'file') return;
    const f = this.summary.find(x => x.uri.fsPath === uri.fsPath);
    if (!f) return;
    if (f.riskLevel === 'critical') return new vscode.FileDecoration('!', 'Agent changes with high-priority check', new vscode.ThemeColor('editorError.foreground'));
    if (f.riskLevel === 'caution') return new vscode.FileDecoration('!', 'Agent changes to double-check', new vscode.ThemeColor('editorWarning.foreground'));
    return new vscode.FileDecoration('●', 'Agent changes to review', new vscode.ThemeColor('charts.purple'));
  }
  baseUri(uri) { return uri.with({ scheme: SCHEME, query: '' }); }
  async baseText(uri) {
    if (uri.query === 'empty') return '';
    const m = this.find(uri.with({ scheme: 'file', query: '' }));
    return m ? noBom(await m.tracker.base(m.rel) ?? '') : '';
  }
  // Changes as they sit in the open document, ignoring unsaved typing.
  async docHunks(doc) {
    const m = this.find(doc.uri);
    if (!m || !m.tracker.has(m.rel)) return [];
    if (!doc.isDirty) return m.tracker.hunks(m.rel);
    const base = noBom(await m.tracker.base(m.rel) ?? ''), cur = noBom(m.tracker.current.get(m.rel) ?? ''), text = doc.getText();
    return diff(rebase(base, cur, text), text);
  }
  hunkRange(doc, h) {
    const last = Math.max(0, doc.lineCount - 1);
    const s = Math.min(h.newStart, last), e = Math.min(Math.max(h.newStart, h.newEnd - 1), last);
    return new Range(s, 0, e, doc.lineAt(e).text.length);
  }
  async lenses(doc) {
    // Deleted-file diffs open agent-review: on both sides; provide lenses on the original side.
    if (doc.uri.scheme === SCHEME) {
      if (doc.uri.query === 'empty') return [];
      const fileUri = doc.uri.with({ scheme: 'file', query: '' });
      const m = this.find(fileUri);
      if (!m || !m.tracker.has(m.rel) || m.tracker.kind(m.rel) !== 'deleted') return [];
      const r = new Range(0, 0, 0, 0);
      return [
        new vscode.CodeLens(r, { title: '$(check) Accept Deletion', tooltip: 'Keep the file deleted', command: 'agentReview.acceptFile', arguments: [fileUri] }),
        new vscode.CodeLens(r, { title: '$(discard) Restore File', tooltip: 'Bring the file back', command: 'agentReview.rejectFile', arguments: [fileUri] }),
        new vscode.CodeLens(r, { title: '$(comment) Reject with Note', tooltip: 'Restore the file and leave a note for the agent', command: 'agentReview.rejectWithNote', arguments: [fileUri] }),
      ];
    }

    const hs = await this.docHunks(doc);
    if (!hs.length) return [];
    const m = this.find(doc.uri);
    const risk = m ? riskReport(m.rel, hs, m.tracker.kind(m.rel)) : { byHunk: {} };
    const out = [];
    hs.forEach((h, i) => {
      const r = new Range(this.hunkRange(doc, h).start, this.hunkRange(doc, h).start);
      const key = { oldText: h.oldText, newText: h.newText, newStart: h.newStart };
      out.push(new vscode.CodeLens(r, { title: `$(check) Accept (${KEYS.accept})`, tooltip: 'Keep this change', command: 'agentReview.acceptChange', arguments: [doc.uri, key] }));
      out.push(new vscode.CodeLens(r, { title: `$(close) Reject (${KEYS.reject})`, tooltip: 'Undo this change in the file', command: 'agentReview.rejectChange', arguments: [doc.uri, key] }));
      out.push(new vscode.CodeLens(r, { title: '$(comment) Note', tooltip: 'Reject this change and leave a note for the agent', command: 'agentReview.rejectWithNote', arguments: [doc.uri, key] }));
      out.push(new vscode.CodeLens(r, { title: '$(sparkle) Why?', tooltip: 'Ask Cursor why this change was made', command: 'agentReview.explainChange', arguments: [doc.uri, key] }));
      const hRisks = risk.byHunk[i] || [];
      const riskLabel = hRisks.length ? `  $(warning) ${hRisks.slice(0, 2).map(x => x.label).join(', ')}` : '';
      out.push(new vscode.CodeLens(r, {
        title: `$(arrow-down) ${i + 1} of ${hs.length}${riskLabel}`,
        tooltip: 'Jump to the next change',
        command: 'agentReview.next',
      }));
    });
    return out;
  }
  async decorateAll() { for (const e of vscode.window.visibleTextEditors) await this.decorate(e); }
  async decorate(editor) {
    const add = [], rem = [], warn = [], spots = [];
    const doc = editor.document;
    if (doc.uri.scheme === 'file') {
      // Editors inside a diff have no view column and already show colours,
      // but they still get the focused-change pills.
      const plain = editor.viewColumn !== undefined;
      const hs = await this.docHunks(doc);
      const m = this.find(doc.uri);
      const risk = m && hs.length ? riskReport(m.rel, hs, m.tracker.kind(m.rel)) : { byHunk: {} };
      hs.forEach((h, i) => {
        const range = this.hunkRange(doc, h);
        const hRisks = risk.byHunk[i] || [];
        const md = this.hunkHover(doc.uri, h, hRisks);
        // Plain editors already hover added lines; elsewhere the focus edge carries the hover.
        spots.push({ range, md, ownHover: !plain || !h.newText });
        if (!plain) return;
        if (h.newText) {
          add.push({ range, hoverMessage: md });
          if (hRisks.some(x => x.level === 'critical' || x.level === 'caution')) warn.push({ range });
        } else {
          rem.push({
            range: new Range(range.start, range.start),
            hoverMessage: md,
            renderOptions: {
              after: {
                contentText: `   − ${plural(h.oldEnd - h.oldStart, 'line')} removed`,
                color: new vscode.ThemeColor('gitDecoration.deletedResourceForeground'),
              },
            },
          });
        }
      });
    }
    this.spots.set(doc.uri.toString(), spots);
    editor.setDecorations(this.added, add);
    editor.setDecorations(this.removed, rem);
    editor.setDecorations(this.risky, warn);
    this.decorateFocus(editor);
  }
  // Hover with real, clickable, coloured buttons for one change.
  hunkHover(uri, h, hRisks) {
    if (typeof vscode.MarkdownString !== 'function') return undefined;
    const md = new vscode.MarkdownString();
    md.isTrusted = { enabledCommands: ['agentReview.acceptChange', 'agentReview.rejectChange', 'agentReview.rejectWithNote', 'agentReview.explainChange', 'agentReview.open'] };
    md.supportHtml = true;
    md.supportThemeIcons = true;
    const key = { oldText: h.oldText, newText: h.newText, newStart: h.newStart };
    const args = encodeURIComponent(JSON.stringify([uri, key]));
    const openArgs = encodeURIComponent(JSON.stringify([uri]));
    // The hover sanitizer keeps only "color:#hex;background-color:#hex;" styles.
    const button = (text, bg, cmd, a) => `[<span style="color:#ffffff;background-color:${bg};">&nbsp;&nbsp;${text}&nbsp;&nbsp;</span>](command:${cmd}?${a})`;
    md.appendMarkdown([
      button(`✓ Accept&nbsp;&nbsp;${KEYS.accept}`, '#1f883d', 'agentReview.acceptChange', args),
      button(`✗ Reject&nbsp;&nbsp;${KEYS.reject}`, '#cf222e', 'agentReview.rejectChange', args),
      `[$(comment) Reject with note](command:agentReview.rejectWithNote?${args})`,
      `[$(sparkle) Why?](command:agentReview.explainChange?${args})`,
      `[$(diff) Inline diff](command:agentReview.open?${openArgs})`,
    ].join('&nbsp;&nbsp; '));
    md.appendMarkdown('\n\n');
    if (hRisks.length) md.appendMarkdown(`$(warning) **Check:** ${hRisks.map(x => `${x.level.toUpperCase()} (${x.label})`).join(', ')}\n\n`);
    if (h.oldText) md.appendCodeblock(h.oldText.slice(0, 4000).replace(/^/gm, '- '), 'diff');
    return md;
  }
  // Marks the change Alt+Enter would act on (same rule as resolveCursorHunk).
  decorateFocus(editor) {
    const spots = (this.cfg('showActionHints', true) && this.spots.get(editor.document.uri.toString())) || [];
    const sel = editor.selection;
    const line = sel && sel.active ? sel.active.line : -1;
    const hit = spots.find(s => line >= s.range.start.line && line <= s.range.end.line);
    if (!hit) {
      editor.setDecorations(this.focused, []);
      editor.setDecorations(this.pills, []);
      return;
    }
    const lines = sel && !sel.isEmpty && sel.start.line !== sel.end.line ? ' lines' : '';
    const first = hit.range.start.line;
    const eol = editor.document.lineAt(first).text.length;
    editor.setDecorations(this.focused, [{ range: hit.range, hoverMessage: hit.ownHover ? hit.md : undefined }]);
    editor.setDecorations(this.pills, [{
      range: new Range(first, eol, first, eol),
      renderOptions: {
        before: { contentText: `${KEYS.accept}  ✓ Accept${lines}` },
        after: { contentText: `${KEYS.reject}  ✗ Reject${lines}` },
      },
    }]);
  }

  // ---- moving around ----
  activeTab() { return vscode.window.tabGroups.activeTabGroup.activeTab; }
  activeDiff() {
    const t = this.activeTab();
    return t && t.input instanceof vscode.TabInputTextDiff && t.input.original.scheme === SCHEME ? t.input : null;
  }
  activeUri() {
    const d = this.activeDiff();
    if (d) return d.modified.scheme === 'file' ? d.modified : d.original.with({ scheme: 'file', query: '' });
    const e = vscode.window.activeTextEditor;
    return e && e.document.uri.scheme === 'file' ? e.document.uri : null;
  }
  // Inspect active cursor/selection across either modified (file:) or original (agent-review:) editor.
  editorCursor(uri, doc) {
    const ed = vscode.window.activeTextEditor;
    if (!ed || !ed.document || !ed.selection) return { hasFocus: false, side: 'modified', line: 0, start: 0, end: 0, isEmpty: true, ed: null };
    if (doc && ed.document === doc) {
      return {
        hasFocus: true, side: 'modified', ed,
        line: ed.selection.active.line,
        start: ed.selection.start.line,
        end: ed.selection.end.line,
        isEmpty: ed.selection.isEmpty,
      };
    }
    if (ed.document.uri.scheme === SCHEME && ed.document.uri.fsPath === uri.fsPath && ed.document.uri.query !== 'empty') {
      return {
        hasFocus: true, side: 'original', ed,
        line: ed.selection.active.line,
        start: ed.selection.start.line,
        end: ed.selection.end.line,
        isEmpty: ed.selection.isEmpty,
      };
    }
    return { hasFocus: false, side: 'modified', line: 0, start: 0, end: 0, isEmpty: true, ed: null };
  }
  async open(uri, selection, options = {}) {
    const m = this.find(uri);
    if (!m || !m.tracker.has(m.rel)) return vscode.window.showTextDocument(uri, options);
    this.plain.delete(uri.fsPath);
    const kind = m.tracker.kind(m.rel);
    if (!selection && kind !== 'deleted') {
      const h = (await m.tracker.hunks(m.rel))[0];
      if (h) selection = new Range(h.newStart, 0, h.newStart, 0);
    }
    const left = kind === 'created' ? this.baseUri(uri).with({ query: 'empty' }) : this.baseUri(uri);
    const right = kind === 'deleted' ? this.baseUri(uri).with({ query: 'empty' }) : uri;
    await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(uri.fsPath)} (agent changes)`, { preview: true, ...options, selection });
  }
  // Opening a file with pending changes shows them in the inline diff.
  async autoOpen(editor) {
    if (!editor || editor.viewColumn === undefined || !this.cfg('openInlineDiff', true)) return;
    const tab = this.activeTab(), doc = editor.document, m = this.find(doc.uri);
    if (!tab || !(tab.input instanceof vscode.TabInputText) || tab.input.uri.toString() !== doc.uri.toString()) return;
    if (!m || !m.tracker.has(m.rel) || doc.isDirty || tab.isPinned || this.plain.has(doc.uri.fsPath)) return;
    const sel = editor.selection.isEmpty && editor.selection.active.line === 0 ? undefined : editor.selection;
    await this.open(doc.uri, sel, { viewColumn: editor.viewColumn, preview: tab.isPreview });
    await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
  }
  // Once every change in a file is decided, go back to the normal editor.
  async leaveFinishedDiff() {
    const d = this.activeDiff(), tab = this.activeTab();
    if (!d) return;
    const uri = this.activeUri(), m = this.find(uri);
    if (!m || m.tracker.has(m.rel)) return;
    const sel = vscode.window.activeTextEditor && vscode.window.activeTextEditor.selection;
    const exists = await fs.access(uri.fsPath).then(() => true, () => false);
    if (exists && d.modified.scheme === 'file') await vscode.window.showTextDocument(uri, { selection: sel, preview: tab.isPreview });
    await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
  }
  orderedSummary() {
    const active = this.summary.filter(f => !f.deferred);
    const deferred = this.summary.filter(f => f.deferred);
    return [...active, ...deferred];
  }
  async go(step) {
    const uri = this.activeUri();
    const doc = uri && vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    const cur = uri ? this.editorCursor(uri, doc) : { hasFocus: false };
    if (doc && cur.hasFocus) {
      const hs = await this.docHunks(doc);
      if (cur.side === 'original') {
        const starts = hs.map(h => h.oldStart);
        const next = step > 0 ? starts.find(s => s > cur.line) : [...starts].reverse().find(s => s < cur.line);
        if (next !== undefined) return this.reveal(cur.ed, next);
      } else {
        const starts = hs.map(h => this.hunkRange(doc, h).start.line);
        const next = step > 0 ? starts.find(s => s > cur.line) : [...starts].reverse().find(s => s < cur.line);
        if (next !== undefined) return this.reveal(cur.ed, next);
      }
    }
    const ordered = this.orderedSummary();
    if (!ordered.length) return vscode.window.setStatusBarMessage('No agent changes to review', 3000);
    const i = uri ? ordered.findIndex(f => f.uri.fsPath === uri.fsPath) : -1;
    const n = ordered.length, f = ordered[i < 0 ? (step > 0 ? 0 : n - 1) : (i + step + n) % n];
    let sel;
    if (step < 0 && f.kind !== 'deleted') {
      const h = (await f.tracker.hunks(f.path)).pop();
      if (h) sel = new Range(h.newStart, 0, h.newStart, 0);
    }
    await this.open(f.uri, sel);
  }
  async nextRisk() {
    const riskyFiles = this.summary
      .filter(f => f.riskLevel)
      .sort((a, b) => (SEVERITY_ORDER[b.riskLevel] || 0) - (SEVERITY_ORDER[a.riskLevel] || 0));
    if (!riskyFiles.length) return vscode.window.setStatusBarMessage('No flagged risks in pending changes', 3000);
    const active = this.activeUri();
    const idx = active ? riskyFiles.findIndex(f => f.uri.fsPath === active.fsPath) : -1;
    const target = riskyFiles[(idx + 1) % riskyFiles.length];
    const firstRisk = target.risks.find(r => r.line > 0) || target.risks[0];
    const line = firstRisk ? firstRisk.line : 0;
    await this.open(target.uri, new Range(line, 0, line, 0));
  }
  reveal(ed, line) {
    if (!ed) return;
    const safeLine = Math.max(0, Math.min(line, Math.max(0, (ed.document.lineCount || 1) - 1)));
    if (typeof vscode.Selection === 'function') ed.selection = new vscode.Selection(safeLine, 0, safeLine, 0);
    if (typeof ed.revealRange === 'function') ed.revealRange(new Range(safeLine, 0, safeLine, 0), vscode.TextEditorRevealType && vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  // After a decision, show the next change: in this file, then the next file.
  async advance(uri, line, act) {
    if (!this.cfg('autoNext', true)) return act();
    const inReview = !!this.activeDiff(), tab = this.activeTab();
    const ordered = this.orderedSummary();
    const at = ordered.findIndex(f => f.uri.fsPath === uri.fsPath);
    this.advancing = true;
    try { await act(); } finally { this.advancing = false; }
    if (!inReview) return;
    const m = this.find(uri);
    if (m && m.tracker.has(m.rel)) {
      const hs = await m.tracker.hunks(m.rel), h = hs.find(x => x.newEnd >= line) || hs[0];
      for (let i = 0; i < 20; i++) { // let the editor reload the file first
        const ed = vscode.window.activeTextEditor, want = noBom(m.tracker.current.get(m.rel) ?? '');
        if (h && ed && ed.document.uri.fsPath === uri.fsPath && (ed.document.isDirty || ed.document.getText().replace(/\r\n/g, '\n') === want.replace(/\r\n/g, '\n'))) {
          return this.reveal(ed, Math.min(h.newStart, ed.document.lineCount - 1));
        }
        await new Promise(r => setTimeout(r, 50));
      }
      return;
    }
    const nextList = this.orderedSummary();
    const next = nextList[at] || nextList[0];
    if (!next) { await this.leaveFinishedDiff(); vscode.window.setStatusBarMessage('$(check) All changes reviewed', 4000); return; }
    await this.open(next.uri);
    await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
  }

  // ---- decisions ----
  async settle(uri) {
    // Unsaved typing is saved first so it is never lost or mistaken for the agent's.
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (doc && doc.isDirty && !await doc.save()) throw new Error(`Could not save ${path.basename(uri.fsPath)}`);
    const m = this.find(uri);
    if (m) { if (doc) await m.tracker.userSaved(m.rel); else await m.tracker.changed([m.rel]); }
    return m;
  }
  async resolveCursorHunk(uri, doc) {
    const cur = this.editorCursor(uri, doc);
    const hs = await this.docHunks(doc);
    if (!hs.length) return { h: null, hs };
    if (!cur.hasFocus) return { h: null, hs };
    let h;
    if (cur.side === 'original') {
      h = hs.find(x => cur.line >= x.oldStart && cur.line <= Math.max(x.oldStart, x.oldEnd - 1));
    } else {
      h = hs.find(x => { const r = this.hunkRange(doc, x); return cur.line >= r.start.line && cur.line <= r.end.line; });
    }
    return { h, hs, cur };
  }
  async change(action, uri, key) {
    uri = uri || this.activeUri();
    if (!uri) return;
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (!key && doc) {
      const { h, hs } = await this.resolveCursorHunk(uri, doc);
      if (!h && hs.length) return vscode.window.setStatusBarMessage('Put the cursor on a change first', 3000);
      key = h;
    }
    const m = doc && doc.isDirty ? await this.settle(uri) : this.find(uri);
    if (!m) return;
    const fMeta = this.summary.find(x => x.uri.fsPath === uri.fsPath);
    const riskCaught = action === 'reject' && fMeta && fMeta.riskLevel ? 1 : 0;
    await this.advance(uri, key ? key.newStart : 0, async () => {
      const r = await m.tracker.decide(action, [{ path: m.rel, key }], { batchId: this.nextBatchId(), riskCaught });
      if (!r.count && !r.errors.length) vscode.window.showInformationMessage('That change has moved or is already gone. Check the file and try again.');
      await this.report(r);
    });
  }
  async selection(action, uri) {
    uri = uri || this.activeUri();
    if (!uri) return;
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    const cur = this.editorCursor(uri, doc);
    if (!cur.hasFocus) return vscode.window.setStatusBarMessage('Select lines inside a change first', 3000);
    if (cur.isEmpty) return this.change(action, uri);
    const m = doc && doc.isDirty ? await this.settle(uri) : this.find(uri);
    if (!m) return;
    await this.advance(uri, cur.start, async () => {
      const r = await m.tracker.decide(action, [{ path: m.rel, selection: { start: cur.start, end: cur.end, side: cur.side } }], {
        batchId: this.nextBatchId(),
        label: `${action === 'accept' ? 'Accepted' : 'Rejected'} selected lines in ${path.basename(uri.fsPath)}`,
      });
      if (!r.count && !r.errors.length) vscode.window.setStatusBarMessage('No pending agent changes inside that selection', 3000);
      await this.report(r);
    });
  }
  // The change a command points at: the given key, or the one under the cursor.
  async targetHunk(uri, key) {
    uri = uri && uri.fsPath ? uri : this.activeUri();
    if (!uri) return null;
    if (uri.scheme === SCHEME) uri = uri.with({ scheme: 'file', query: '' });
    const m = this.find(uri);
    if (!m || !m.tracker.has(m.rel)) return null;
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    let targetKey = key;
    if (!targetKey && doc) {
      const { h } = await this.resolveCursorHunk(uri, doc);
      if (h) targetKey = { oldText: h.oldText, newText: h.newText, newStart: h.newStart };
    }
    const fMeta = this.summary.find(x => x.uri.fsPath === uri.fsPath);
    const hunk = targetKey && fMeta
      ? fMeta.hunks.find(h => h.key.oldText === targetKey.oldText && h.key.newText === targetKey.newText && h.key.newStart === targetKey.newStart)
        || fMeta.hunks.find(h => h.key.newStart === targetKey.newStart)
      : null;
    return { uri, m, fMeta, hunk: hunk || null, key: targetKey };
  }
  async rejectWithNote(uri, key) {
    const t = await this.targetHunk(uri, key);
    if (!t) return;
    const { m, fMeta, hunk } = t, targetKey = t.key;
    uri = t.uri;
    let lineStart = null, lineEnd = null, symbol = '', snippet = '';
    if (targetKey && fMeta) {
      if (hunk) { lineStart = hunk.lineStart; lineEnd = hunk.lineEnd; symbol = hunk.symbol; snippet = hunk.preview; }
    } else if (fMeta && fMeta.hunks[0]) {
      snippet = fMeta.hunks[0].preview;
    }

    const note = typeof vscode.window.showInputBox === 'function'
      ? await vscode.window.showInputBox({
        prompt: `Reason for rejecting ${path.basename(uri.fsPath)}${symbol ? ` (${symbol})` : ''}? (Leave blank to still log it for agent feedback)`,
        placeHolder: 'e.g., Keep the original error handling instead of swallowing exceptions',
      })
      : '';
    if (note === undefined) return; // user cancelled with Escape

    if (targetKey) await this.change('reject', uri, targetKey);
    else await this.file('reject', uri);

    await m.tracker.addNote({
      path: fMeta ? fMeta.label : m.rel,
      lineStart,
      lineEnd,
      symbol,
      note: note.trim(),
      snippet,
    });
    await this.refresh();
    vscode.window.setStatusBarMessage('Rejected and saved note for agent feedback', 3500);
  }
  async copyFeedback() {
    const notes = [];
    for (const f of this.folders.values()) notes.push(...f.tracker.notes);
    notes.sort((a, b) => a.time - b.time);
    if (!notes.length) return vscode.window.setStatusBarMessage('No rejection notes recorded yet', 3000);
    const prompt = formatFeedbackPrompt(notes);
    if (vscode.env && vscode.env.clipboard && typeof vscode.env.clipboard.writeText === 'function') {
      await vscode.env.clipboard.writeText(prompt);
    }
    vscode.window.showInformationMessage(`Copied rejection feedback for ${plural(notes.length, 'item')}. Paste into Claude Code or Antigravity.`);
    return prompt;
  }

  // ---- "Why?" explanations ----
  async cache() {
    if (!this.explainCache) {
      const c = new ExplainCache(path.join(this.storage, 'explanations.json'));
      await c.load();
      this.explainCache = c;
    }
    return this.explainCache;
  }
  hunkByThreadKey(key) {
    for (const f of this.summary) {
      const h = f.hunks.find(x => x.threadKey === key);
      if (h) return { f, h };
    }
    return null;
  }
  explainRange(h) { return new Range(h.lineStart, 0, Math.max(h.lineStart, h.lineEnd), 0); }
  explainContext(t) {
    const h = t.hunk, f = t.fMeta, text = f.text || '';
    const n = Math.max(0, Number(this.cfg('explain.contextLines', 30)) || 0);
    // A pure deletion sits between lines: keep the line after it as context.
    return h.key.newText ? contextAround(text, h.lineStart, h.lineEnd, n) : contextAround(text, h.lineStart, h.lineStart - 1, n);
  }
  explainPrompt(t) {
    const h = t.hunk, f = t.fMeta, ctx = this.explainContext(t);
    return buildExplainPrompt({
      path: f.path, symbol: h.symbol, lineStart: h.lineStart, lineEnd: h.lineEnd,
      kind: f.kind === 'created' ? 'created' : 'modified',
      oldText: h.key.oldText, newText: h.key.newText, before: ctx.before, after: ctx.after,
      riskLabels: (h.risks || []).map(x => x.label),
      commit: f.committed ? `${f.committed.hash} ${f.committed.subject || ''}`.trim() : null,
    });
  }
  wantedModel() {
    return {
      name: this.cfg('explain.model', DEFAULT_MODEL.name) || DEFAULT_MODEL.name,
      effort: this.cfg('explain.effort', DEFAULT_MODEL.effort),
      fast: this.cfg('explain.fast', DEFAULT_MODEL.fast) !== false,
    };
  }
  async modelFor(sdk, signal) {
    const wanted = this.wantedModel(), sig = JSON.stringify(wanted);
    if (this.modelChoice && this.modelChoice.sig === sig) return this.modelChoice.choice;
    const choice = resolveModel(await abortable(sdk.Cursor.models.list(), signal), wanted);
    this.modelChoice = { sig, choice };
    return choice;
  }
  loadCursor() {
    const sdk = this.sdkLoader();
    if (sdk) this.sdk = sdk;
    return sdk;
  }
  async signedIn(sdk) {
    if (process.env.CURSOR_API_KEY) return true;
    try { return (await sdk.Cursor.auth.status()).status === 'logged-in'; } catch { return false; }
  }
  showAnswer(key, uri, range, markdown, by, prompt, cacheKey) {
    const pasted = by === 'pasted';
    const clean = sanitizeExplanation(markdown);
    const title = `Likely why · ${pasted ? 'pasted from your agent' : `inferred by ${by}`}`;
    if (!this.threads.available) return this.showOutside(`## ${title}\n\n${clean}`);
    this.threads.show(key, uri, range, { state: 'ready', title, markdown: clean, author: pasted ? 'Your agent' : by, prompt, cacheKey });
  }
  async showOutside(content) {
    const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content });
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn && vscode.ViewColumn.Beside, preview: true });
  }
  async explainByPaste(key, cacheKey, uri, range, prompt, note) {
    await vscode.env.clipboard.writeText(prompt);
    this.lastPaste = { key, cacheKey, uri, range, prompt };
    if (note) vscode.window.setStatusBarMessage(note, 5000);
    if (!this.threads.available) {
      vscode.window.showInformationMessage("Why? prompt copied. Paste it into your agent's chat, copy its answer, then run 'Inline Accept: Paste Answer for Why?'.");
      return;
    }
    this.threads.show(key, uri, range, {
      state: 'pasting', title: 'Why? · waiting for your agent', author: 'Inline Accept', prompt, cacheKey,
      markdown: "Prompt copied. Paste it into your agent's chat, copy the answer, then click **Paste answer** (clipboard icon above).",
    });
  }
  async explainChange(uri, key, opts = {}) {
    const t = await this.targetHunk(uri, key);
    if (!t) return vscode.window.setStatusBarMessage('No agent change here to explain', 3000);
    if (t.fMeta && t.fMeta.kind === 'deleted') return vscode.window.setStatusBarMessage('Why? works on added or changed lines', 3000);
    if (!t.hunk) return vscode.window.setStatusBarMessage('Put the cursor on a change first', 3000);
    const ck = t.hunk.explainKey, tk = t.hunk.threadKey, range = this.explainRange(t.hunk);
    const hit = !(opts && opts.regenerate) && (await this.cache()).get(ck);
    if (hit) return this.showAnswer(tk, t.uri, range, hit.markdown, hit.provider, undefined, ck);
    const prompt = this.explainPrompt(t);
    if (this.cfg('explain.provider', 'cursor') === 'clipboard') return this.explainByPaste(tk, ck, t.uri, range, prompt);

    const consentKey = 'agentReview.explain.consent.cursor', ws = this.context.workspaceState;
    if (!(ws && ws.get(consentKey))) {
      const pick = await vscode.window.showInformationMessage(
        `Why? sends this change and up to ${this.cfg('explain.contextLines', 30)} nearby lines of ${path.basename(t.uri.fsPath)} to Cursor (${this.wantedModel().name}). The agent cannot change files, but it can read any file your account can read on this computer, inside or outside this folder, and anything it reads goes to Cursor too.`,
        { modal: true }, 'Allow in this workspace', 'Copy prompt instead');
      if (pick === 'Copy prompt instead') return this.explainByPaste(tk, ck, t.uri, range, prompt);
      if (pick !== 'Allow in this workspace') return;
      if (ws) await ws.update(consentKey, true);
    }
    const ctx = this.explainContext(t);
    const secrets = detectSecrets([t.hunk.key.oldText, t.hunk.key.newText, ctx.before, ctx.after].filter(Boolean).join('\n'));
    if (secrets.length) {
      const ok = await vscode.window.showWarningMessage(`This change may contain a secret (${secrets.join(', ')}). Send it to Cursor anyway?`, { modal: true }, 'Send anyway');
      if (ok !== 'Send anyway') return;
    }
    const sdk = this.loadCursor();
    if (!sdk) return this.explainByPaste(tk, ck, t.uri, range, prompt, "Cursor SDK could not load. Paste your agent's answer instead.");
    if (!await this.signedIn(sdk)) {
      const pick = await vscode.window.showInformationMessage('Why? uses Cursor. Sign in first.', 'Sign in', 'Copy prompt instead');
      if (pick === 'Sign in') return this.signIn();
      if (pick === 'Copy prompt instead') return this.explainByPaste(tk, ck, t.uri, range, prompt);
      return;
    }
    if (this.inflight.has(tk)) return this.inflight.get(tk);
    if (this.inflight.size >= 2) return vscode.window.setStatusBarMessage('Two explanations are already running', 3000);
    const p = this.runExplain(sdk, tk, ck, t.uri, range, prompt, t.m.root).finally(() => {
      if (this.inflight.get(tk) === p) this.inflight.delete(tk);
    });
    this.inflight.set(tk, p);
    return p;
  }
  async runExplain(sdk, tk, ck, uri, range, prompt, root) {
    const secs = Number(this.cfg('explain.timeoutSeconds', 120)) || 120;
    const ac = new AbortController();
    let timedOut = false, label = 'Cursor';
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, secs * 1000);
    if (timer && typeof timer.unref === 'function') timer.unref();
    this.running.add(ac);
    const loading = markdown => {
      const meta = this.threads.meta(tk);
      if (!meta || meta.state !== 'loading') return;
      const now = this.hunkByThreadKey(tk);
      this.threads.show(tk, now ? now.f.uri : meta.uri, now ? this.explainRange(now.h) : meta.range, { state: 'loading', title: `Asking ${label}…`, markdown, author: 'Cursor' });
    };
    this.threads.show(tk, uri, range, { state: 'loading', title: 'Asking Cursor…', markdown: '$(loading~spin) Asking Cursor…', author: 'Cursor', prompt, cacheKey: ck });
    this.threads.setAbort(tk, () => ac.abort());
    try {
      const choice = await this.modelFor(sdk, ac.signal);
      label = `Cursor (${choice.label})`;
      loading(`$(loading~spin) Asking ${label}…`);
      const out = await runCursor(sdk, {
        prompt, cwd: root, storeDir: path.join(this.storage, 'cursor-agents'),
        selection: choice.selection, signal: ac.signal, onText: loading,
      });
      const by = out.model && out.model.id && out.model.id !== choice.selection.id ? `Cursor (${out.model.id})` : label;
      const now = this.hunkByThreadKey(tk);
      if (!now) vscode.window.setStatusBarMessage('That change was decided before the answer arrived. The answer is saved.', 5000);
      else this.showAnswer(tk, now.f.uri, this.explainRange(now.h), out.text, by, prompt, ck);
      await (await this.cache()).set(ck, { markdown: out.text, provider: by }).catch(e => this.log(e));
    } catch (e) {
      if (ac.signal.aborted && !timedOut) return; // closed by the person, or the window is closing
      const msg = sanitizeExplanation(timedOut ? `Cursor took longer than ${secs} s.` : (e && e.message) || 'Cursor could not answer.');
      const now = this.hunkByThreadKey(tk);
      if (!now) return;
      if (!this.threads.available) { vscode.window.showWarningMessage(`Why?: ${msg}`); return; }
      this.threads.show(tk, now.f.uri, this.explainRange(now.h), {
        state: 'error', title: 'Why? · no answer', author: 'Inline Accept', prompt, cacheKey: ck,
        markdown: `**No answer.** ${msg}\n\nUse Regenerate to try again, or Copy to get the prompt for another agent.`,
      });
    } finally {
      clearTimeout(timer);
      this.running.delete(ac);
    }
  }
  async explainAgain(thread) {
    const meta = thread && this.threads.meta(thread);
    const now = meta && this.hunkByThreadKey(meta.key);
    if (!now) return vscode.window.setStatusBarMessage('That change is no longer waiting for review', 3000);
    return this.explainChange(now.f.uri, now.h.key, { regenerate: true });
  }
  async explainCopy(thread) {
    const meta = thread && this.threads.meta(thread);
    const text = meta && (meta.state === 'ready' ? meta.markdown : meta.prompt);
    if (!text) return;
    await vscode.env.clipboard.writeText(text);
    vscode.window.setStatusBarMessage(meta.state === 'ready' ? 'Explanation copied' : 'Prompt copied', 3000);
  }
  async explainPaste(thread) {
    const meta = (thread && this.threads.meta(thread)) || this.lastPaste;
    if (!meta) return vscode.window.setStatusBarMessage('Ask Why? on a change first', 3000);
    const text = String((await vscode.env.clipboard.readText()) || '');
    if (!text.trim() || (meta.prompt && text.trim() === meta.prompt.trim())) return vscode.window.setStatusBarMessage("Copy your agent's answer first", 3000);
    const markdown = sanitizeExplanation(text).trim();
    const ck = meta.cacheKey || meta.key;
    const now = this.hunkByThreadKey(meta.key);
    this.showAnswer(meta.key, now ? now.f.uri : meta.uri, now ? this.explainRange(now.h) : meta.range, markdown, 'pasted', meta.prompt, ck);
    await (await this.cache()).set(ck, { markdown, provider: 'pasted' }).catch(e => this.log(e));
  }
  explainClose(thread) {
    const meta = thread && this.threads.meta(thread);
    if (meta) {
      this.inflight.delete(meta.key);
      this.threads.close(meta.key);
    }
  }
  async signIn() {
    const sdk = this.loadCursor();
    if (!sdk) return vscode.window.showWarningMessage('Inline Accept: the Cursor SDK could not load on this machine.');
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Signing in to Cursor. Finish in your browser.', cancellable: true }, (_p, token) => {
        const ac = new AbortController();
        if (token && typeof token.onCancellationRequested === 'function') token.onCancellationRequested(() => ac.abort());
        return sdk.Cursor.auth.login({ openBrowser: url => { vscode.env.openExternal(vscode.Uri.parse(url)); }, signal: ac.signal });
      });
    } catch (e) {
      return vscode.window.showWarningMessage(`Inline Accept: Cursor sign-in did not finish: ${e.message}`);
    }
    this.modelChoice = null;
    vscode.window.showInformationMessage('Signed in to Cursor');
  }
  async disposeExplain() {
    this.threads.dispose();
    for (const ac of this.running) ac.abort();
    const agent = this.sdk && this.sdk.Agent;
    if (agent && typeof agent.disposeLocalStores === 'function') await agent.disposeLocalStores().catch(() => {});
  }
  async files(action, list, opts = {}) {
    if (!list.length) return;
    const groupsMap = new Map();
    for (const f of list) {
      const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === f.uri.toString());
      if (doc && doc.isDirty) await this.settle(f.uri);
      groupsMap.set(f.tracker, [...groupsMap.get(f.tracker) || [], { path: f.path, risk: f.riskLevel ? 1 : 0 }]);
    }
    const batchId = opts.batchId || this.nextBatchId();
    for (const [t, targets] of groupsMap) {
      const riskCaught = action === 'reject' ? targets.reduce((a, x) => a + x.risk, 0) : 0;
      const r = await t.decide(action, targets, { batchId, label: opts.label, riskCaught });
      await this.report(r);
    }
  }
  async file(action, uri) {
    uri = uri && uri.fsPath ? uri : this.activeUri();
    if (uri && uri.scheme === SCHEME) uri = uri.with({ scheme: 'file', query: '' });
    const m = this.find(uri);
    if (m && m.tracker.has(m.rel)) {
      const fMeta = this.summary.find(x => x.uri.fsPath === uri.fsPath);
      await this.advance(uri, 0, () => this.files(action, [{ uri, path: m.rel, tracker: m.tracker, riskLevel: fMeta && fMeta.riskLevel }]));
    }
  }
  async batchAction(action, ids, label) {
    const idSet = new Set(ids || []);
    const list = this.summary.filter(f => idSet.has(f.id));
    if (!list.length) return;
    if (action === 'reject' && list.length > 1) {
      const n = list.reduce((a, f) => a + f.changes, 0);
      const ok = await vscode.window.showWarningMessage(
        `Reject ${plural(n, 'change')} in ${plural(list.length, 'file')}?`,
        { modal: true, detail: 'Files return to their last accepted contents. New files are moved to Trash where available. You can undo this afterwards.' },
        'Reject batch',
      );
      if (ok !== 'Reject batch') return;
    }
    await this.files(action, list, { label });
  }
  async all(action) {
    await this.flushAll();
    await this.refresh();
    const list = [...this.summary];
    if (!list.length) return;
    if (action === 'reject') {
      const n = list.reduce((a, f) => a + f.changes, 0);
      const ok = await vscode.window.showWarningMessage(`Reject ${plural(n, 'change')} in ${plural(list.length, 'file')}?`,
        { modal: true, detail: 'Files go back to their last accepted contents. New files are deleted (moved to the Trash where there is one). You can undo this afterwards.' }, 'Reject all');
      if (ok !== 'Reject all') return;
    }
    const label = `${action === 'accept' ? 'Accepted' : 'Rejected'} all (${plural(list.length, 'file')})`;
    await this.files(action, list, { label });
  }
  async report(r) {
    if (r.errors.length) vscode.window.showWarningMessage(`Inline Accept: ${r.errors.slice(0, 3).join(' ')}`);
    await this.refresh();
  }
  async undo(batchId) {
    let targetId = batchId;
    if (!targetId) {
      let latest = null;
      for (const f of this.folders.values()) {
        const top = f.tracker.undoStack[f.tracker.undoStack.length - 1];
        if (!top) continue;
        if (!latest || top.time > latest.time || (top.time === latest.time && String(top.id) > String(latest.id))) latest = top;
      }
      if (!latest) return vscode.window.setStatusBarMessage('Nothing to undo', 3000);
      targetId = latest.id;
    }
    const errors = [];
    let count = 0;
    for (const f of this.folders.values()) {
      if (f.tracker.undoStack.some(b => b.id === targetId)) {
        const r = await f.tracker.undo(targetId);
        count += r.count;
        errors.push(...r.errors);
      }
    }
    await this.report({ count, errors });
  }
  async redo(batchId) {
    let targetId = batchId;
    if (!targetId) {
      let latest = null;
      for (const f of this.folders.values()) {
        const top = f.tracker.redoStack[f.tracker.redoStack.length - 1];
        if (!top) continue;
        if (!latest || top.time > latest.time || (top.time === latest.time && String(top.id) > String(latest.id))) latest = top;
      }
      if (!latest) return vscode.window.setStatusBarMessage('Nothing to redo', 3000);
      targetId = latest.id;
    }
    const errors = [];
    let count = 0;
    for (const f of this.folders.values()) {
      if (f.tracker.redoStack.some(b => b.id === targetId)) {
        const r = await f.tracker.redo(targetId);
        count += r.count;
        errors.push(...r.errors);
      }
    }
    await this.report({ count, errors });
  }
  async defer(uri, on) {
    uri = uri && uri.fsPath ? uri : this.activeUri();
    if (uri && uri.scheme === SCHEME) uri = uri.with({ scheme: 'file', query: '' });
    const m = this.find(uri);
    if (!m || !m.tracker.has(m.rel)) return;
    const next = on === undefined ? !m.tracker.deferred.has(m.rel) : !!on;
    await m.tracker.defer(m.rel, next);
    await this.refresh();
  }
  async adopt(root, rel) {
    const f = this.folders.get(root);
    if (!f) return;
    const ok = await f.tracker.adopt(rel);
    await this.refresh();
    if (ok) vscode.window.showInformationMessage(`Now tracking ${path.basename(rel)} from its current contents.`);
  }
  async ignore(uri, on) {
    const m = this.find(uri);
    if (!m) return;
    await m.tracker.ignore(m.rel, on);
    await this.refresh();
    if (on) vscode.window.showInformationMessage(`Changes to ${path.basename(uri.fsPath)} are now accepted without review.`);
  }
  async dismiss() {
    this.messages = [];
    for (const f of this.folders.values()) await f.tracker.dismissNotices();
    await this.refresh();
  }
  async toggleSideBySide() {
    const cfg = vscode.workspace.getConfiguration('diffEditor');
    const cur = !!cfg.get('renderSideBySide');
    await cfg.update('renderSideBySide', !cur, vscode.ConfigurationTarget.Global);
    vscode.window.setStatusBarMessage(`Diff view: ${!cur ? 'Side-by-side' : 'Inline'}`, 2500);
  }
  async walkthrough() {
    if (!this.summary.length) return vscode.window.setStatusBarMessage('No agent changes to walk through', 3000);
    await vscode.commands.executeCommand('agentReview.sidebar.focus');
    const prioritized = [...this.summary].sort((a, b) => (SEVERITY_ORDER[b.riskLevel] || 0) - (SEVERITY_ORDER[a.riskLevel] || 0));
    await this.open(prioritized[0].uri);
    vscode.window.setStatusBarMessage(`Guided review: ${plural(this.summary.length, 'file')} (risks prioritized first)`, 4000);
  }
  async allInOne() {
    const list = this.summary.slice(0, 100).map(f => [f.uri,
      f.kind === 'created' ? this.baseUri(f.uri).with({ query: 'empty' }) : this.baseUri(f.uri),
      f.kind === 'deleted' ? this.baseUri(f.uri).with({ query: 'empty' }) : f.uri]);
    if (list.length) await vscode.commands.executeCommand('vscode.changes', 'Agent changes', list);
  }
  buildHistory() {
    const merged = new Map();
    for (const f of this.folders.values()) {
      for (const b of f.tracker.undoStack) {
        const cur = merged.get(b.id);
        const count = (b.records || []).reduce((a, r) => a + (r.n || 1), 0);
        if (!cur) merged.set(b.id, { id: b.id, action: b.action, time: b.time || 0, label: b.label, count });
        else cur.count += count;
      }
    }
    return [...merged.values()].sort((a, b) => b.time - a.time || String(b.id).localeCompare(String(a.id))).slice(0, 25);
  }
  buildStats() {
    const s = { accepted: 0, rejected: 0, addedKept: 0, addedReverted: 0, removedKept: 0, removedReverted: 0, risksCaught: 0 };
    for (const f of this.folders.values()) {
      const t = f.tracker.stats || {};
      for (const k of Object.keys(s)) s[k] += (t[k] || 0);
    }
    return s;
  }
  // What the sidebar shows. Plain data only.
  state() {
    const notices = this.messages.map(text => ({ text })), ignored = [], notes = [];
    for (const [root, f] of this.folders) {
      const name = p => f.label ? `${f.label}/${p}` : p;
      for (const [p, n] of f.tracker.notices) {
        notices.push({ text: `${name(p)}: ${n.reason}`, id: `${root}\0${p}`, canAdopt: !!n.canAdopt });
      }
      if (f.tracker.lastMove) {
        notices.push({ text: `Git moved ${plural(f.tracker.lastMove.count, 'file')}${f.label ? ` in ${f.label}` : ''} (${f.tracker.lastMove.what.slice(0, 60)}). These were not added to the review.` });
      }
      if (f.tracker.incomplete) notices.push({ text: `${path.basename(root)} has too many files to cover fully.` });
      for (const p of f.tracker.ignored) ignored.push({ id: `${root}\0${p}`, name: name(p) });
      for (const n of f.tracker.notes) notes.push({ ...n, root });
    }
    notes.sort((a, b) => b.time - a.time);
    const active = this.activeUri();
    const history = this.buildHistory();
    const redoBatches = [];
    for (const f of this.folders.values()) redoBatches.push(...f.tracker.redoStack);
    redoBatches.sort((a, b) => b.time - a.time);
    const stats = this.buildStats();
    const recap = !this.summary.length && !this.recapDismissed && (stats.accepted + stats.rejected > 0)
      ? { ...stats, notesCount: notes.length }
      : null;

    return {
      decided: this.decided || 0,
      total: this.total || 0,
      stats,
      writing: this.writing,
      recap,
      tracking: this.folders.size > 0,
      notices: notices.slice(0, 50),
      ignored,
      notes: notes.slice(0, 30),
      canUndo: history.length > 0,
      canRedo: redoBatches.length > 0,
      lastUndoLabel: history[0] ? history[0].label : '',
      lastRedoLabel: redoBatches[0] ? redoBatches[0].label : '',
      history,
      groups: (this.groups || []).map(g => ({
        time: g.time,
        added: g.added || 0,
        removed: g.removed || 0,
        changes: g.changes || 0,
        files: g.files.map(f => ({
          id: f.id,
          name: path.basename(f.path),
          path: f.path,
          dir: path.dirname(f.path) === '.' ? '' : path.dirname(f.path),
          where: f.where,
          kind: f.kind,
          category: f.category,
          added: f.added,
          removed: f.removed,
          changes: f.changes,
          edits: f.edits || 1,
          committed: f.committed || null,
          deferred: !!f.deferred,
          flags: f.flags,
          riskLevel: f.riskLevel,
          hunks: (f.hunks || []).map(h => ({
            index: h.index,
            symbol: h.symbol,
            lineStart: h.lineStart,
            lineEnd: h.lineEnd,
            added: h.added,
            removed: h.removed,
            preview: h.preview,
            risks: h.risks,
            explained: !!(this.explainCache && this.explainCache.get(h.explainKey)),
          })),
          active: !!active && active.fsPath === f.uri.fsPath,
        })),
      })),
    };
  }
  // The only things the sidebar may ask for.
  async act(msg) {
    const f = this.summary.find(x => x.id === msg.id);
    switch (msg.type) {
      case 'open': return f && this.open(f.uri);
      case 'openHunk': {
        if (!f) return;
        const h = f.hunks[msg.index];
        const line = h ? h.lineStart : 0;
        return this.open(f.uri, new Range(line, 0, line, 0));
      }
      case 'acceptHunk': {
        if (!f) return;
        const h = f.hunks[msg.index];
        return h && this.change('accept', f.uri, h.key);
      }
      case 'rejectHunk': {
        if (!f) return;
        const h = f.hunks[msg.index];
        return h && this.change('reject', f.uri, h.key);
      }
      case 'rejectHunkNote': {
        if (!f) return;
        const h = f.hunks[msg.index];
        return h && this.rejectWithNote(f.uri, h.key);
      }
      case 'explainHunk': {
        const h = f && f.hunks[msg.index];
        if (!h) return;
        await this.open(f.uri, new Range(h.lineStart, 0, h.lineStart, 0));
        return this.explainChange(f.uri, h.key);
      }
      case 'accept': return f && this.file('accept', f.uri);
      case 'reject': return f && this.file('reject', f.uri);
      case 'rejectNote': return f && this.rejectWithNote(f.uri);
      case 'defer': return f && this.defer(f.uri);
      case 'acceptGroup': return this.batchAction('accept', msg.ids, msg.label);
      case 'rejectGroup': return this.batchAction('reject', msg.ids, msg.label);
      case 'ignore': return f && this.ignore(f.uri, true);
      case 'unignore': {
        const [root, p] = String(msg.id).split('\0'), t = this.folders.get(root);
        return t && t.tracker.ignored.has(p) && this.ignore(Uri.file(path.join(root, p)), false);
      }
      case 'adopt': {
        const [root, p] = String(msg.id).split('\0');
        return root && p && this.adopt(root, p);
      }
      case 'acceptAll': return this.all('accept');
      case 'rejectAll': return this.all('reject');
      case 'undo': return this.undo(msg.batchId);
      case 'redo': return this.redo(msg.batchId);
      case 'next': return this.go(1);
      case 'nextRisk': return this.nextRisk();
      case 'copyFeedback': return this.copyFeedback();
      case 'removeNote': {
        for (const folder of this.folders.values()) await folder.tracker.removeNote(msg.id);
        return this.refresh();
      }
      case 'clearNotes': {
        for (const folder of this.folders.values()) await folder.tracker.clearNotes();
        return this.refresh();
      }
      case 'dismissRecap': {
        this.recapDismissed = true;
        return this.sidebar.update();
      }
      case 'allInOne': return this.allInOne();
      case 'collapse': return vscode.commands.executeCommand('diffEditor.toggleCollapseUnchangedRegions');
      case 'toggleSideBySide': return this.toggleSideBySide();
      case 'walkthrough': return this.walkthrough();
      case 'dismiss': return this.dismiss();
    }
  }
  async menu() {
    const items = [
      { label: '$(arrow-right) Review next change', run: () => this.go(1) },
      { label: '$(warning) Jump to next risky change', run: () => this.nextRisk() },
      { label: '$(list-unordered) Open the review list', run: () => vscode.commands.executeCommand('agentReview.sidebar.focus') },
      { label: '$(check-all) Accept all', run: () => this.all('accept') },
      { label: '$(discard) Reject all', run: () => this.all('reject') },
      { label: '$(history) Undo last accept or reject', run: () => this.undo() },
      { label: '$(redo) Redo last undo', run: () => this.redo() },
      { label: '$(copy) Copy rejection feedback for agent', run: () => this.copyFeedback() },
      { label: '$(split-horizontal) Toggle inline / side-by-side diff', run: () => this.toggleSideBySide() },
      { label: 'Files', kind: vscode.QuickPickItemKind.Separator },
      ...this.summary.map(f => ({
        label: f.label,
        description: `${plural(f.changes, 'change')}  +${f.added} −${f.removed}${f.riskLevel ? `  [${f.riskLevel.toUpperCase()}]` : ''}`,
        run: () => this.open(f.uri),
      })),
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Agent changes' });
    if (pick) await pick.run();
  }
}

async function activate(context) {
  const r = new Review(context), w = vscode.workspace, sub = (...d) => context.subscriptions.push(...d);
  const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { r.log(e); vscode.window.showErrorMessage(`Inline Accept: ${e.message}`); } };
  const commands = {
    open: (u) => r.open(u && u.uri || u || r.activeUri()),
    openPlain: async u => { u = u || r.activeUri(); if (u) { r.plain.add(u.fsPath); await vscode.window.showTextDocument(u); } },
    next: () => r.go(1),
    previous: () => r.go(-1),
    menu: () => r.menu(),
    undo: id => r.undo(typeof id === 'string' ? id : undefined),
    redo: id => r.redo(typeof id === 'string' ? id : undefined),
    acceptChange: (u, k) => r.change('accept', u, k),
    rejectChange: (u, k) => r.change('reject', u, k),
    acceptSelection: u => r.selection('accept', u),
    rejectSelection: u => r.selection('reject', u),
    rejectWithNote: (u, k) => r.rejectWithNote(u, k),
    copyFeedback: () => r.copyFeedback(),
    nextRisk: () => r.nextRisk(),
    deferFile: u => r.defer(u),
    toggleSideBySide: () => r.toggleSideBySide(),
    walkthrough: () => r.walkthrough(),
    acceptFile: u => r.file('accept', u),
    rejectFile: u => r.file('reject', u),
    ignoreFile: u => { u = u || r.activeUri(); return u && r.ignore(u, true); },
    allInOne: () => r.allInOne(),
    acceptAll: () => r.all('accept'),
    rejectAll: () => r.all('reject'),
    explainChange: (u, k, o) => r.explainChange(u, k, o),
    explainRegenerate: th => r.explainAgain(th),
    explainCopy: th => r.explainCopy(th),
    explainPaste: th => r.explainPaste(th),
    explainClose: th => r.explainClose(th),
    explainSignIn: () => r.signIn(),
  };
  for (const [k, fn] of Object.entries(commands)) sub(vscode.commands.registerCommand(`agentReview.${k}`, safe(fn)));
  sub(
    r.status, r.added, r.removed, r.risky, r.lensChanged, r.baseChanged, r.badgeChanged,
    vscode.window.registerWebviewViewProvider('agentReview.sidebar', r.sidebar),
    vscode.window.registerFileDecorationProvider({ onDidChangeFileDecorations: r.badgeChanged.event, provideFileDecoration: u => r.decoration(u) }),
    vscode.window.onDidChangeWindowState(safe(async e => { if (e.focused) for (const [root, f] of [...r.folders]) if (!f.worktree) await r.worktrees(root); })),
    w.registerTextDocumentContentProvider(SCHEME, { onDidChange: r.baseChanged.event, provideTextDocumentContent: u => r.baseText(u) }),
    vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, { scheme: SCHEME }], { onDidChangeCodeLenses: r.lensChanged.event, provideCodeLenses: d => r.lenses(d) }),
    w.onWillSaveTextDocument(e => {
      r.user(e.document.uri, (t, rel) => {
        t.saving.add(rel);
        // If the save fails there is no saved event, so stop waiting and look.
        setTimeout(() => { const m = r.find(e.document.uri); if (t.saving.delete(rel) && m) r.enqueue(m.f, rel); }, 5000);
      }).catch(err => r.log(err));
    }),
    w.onDidSaveTextDocument(safe(d => r.user(d.uri, (t, rel) => t.userSaved(rel)))),
    w.onDidSaveNotebookDocument(safe(d => r.user(d.uri, (t, rel) => t.userSaved(rel)))),
    // A clean document that changes was reloaded from disk: record it now, so
    // a quick save by the user cannot hide it.
    w.onDidChangeTextDocument(safe(async e => {
      if (e.document.uri.scheme !== 'file') return;
      if (!e.document.isDirty && e.contentChanges.length) { const text = e.document.getText(); await r.user(e.document.uri, (t, rel) => t.reloaded(rel, text)); }
      else { r.lensChanged.fire(); for (const ed of vscode.window.visibleTextEditors) if (ed.document === e.document) await r.decorate(ed); }
    })),
    w.onDidCreateFiles(safe(async e => { for (const u of e.files) await r.created(u); })),
    w.onDidDeleteFiles(safe(async e => { for (const u of e.files) await r.user(u, (t, rel) => t.userDeleted(rel)); })),
    w.onDidRenameFiles(safe(async e => {
      for (const f of e.files) {
        await r.user(f.oldUri, (t, rel, root) => { const to = r.rel(root, f.newUri.fsPath); return to ? t.userRenamed(rel, to) : t.userDeleted(rel); });
      }
    })),
    vscode.window.tabGroups.onDidChangeTabs(safe(async () => { await r.updateActive(); r.sidebar.update(); })),
    vscode.window.onDidChangeVisibleTextEditors(safe(() => r.decorateAll())),
    ...(typeof vscode.window.onDidChangeTextEditorSelection === 'function'
      ? [vscode.window.onDidChangeTextEditorSelection(e => { try { r.decorateFocus(e.textEditor); } catch (err) { r.log(err); } })]
      : []),
    vscode.window.onDidChangeActiveTextEditor(safe(async e => { r.lensChanged.fire(); await r.updateActive(); r.sidebar.update(); await r.autoOpen(e); await r.leaveFinishedDiff(); })),
    w.onDidChangeWorkspaceFolders(safe(async e => {
      for (const f of e.removed) r.removeFolder(f.uri.fsPath);
      for (const f of e.added) await r.addFolder(f);
      await r.refresh();
    })),
    ...(typeof w.onDidChangeConfiguration === 'function'
      ? [w.onDidChangeConfiguration(safe(async e => { if (e.affectsConfiguration('agentReview')) { await r.syncWorkspaceFolders(); await r.decorateAll(); } }))]
      : []),
    { dispose: () => { clearTimeout(r.announceTimer); clearTimeout(r.writeTimer); for (const k of [...r.folders.keys()]) r.removeFolder(k); } },
    { dispose: () => r.disposeExplain() },
  );
  for (const f of [...w.workspaceFolders || []].sort((a, b) => a.uri.fsPath.length - b.uri.fsPath.length)) await safe(() => r.addFolder(f))();
  await r.refresh();
  // Saved Why? answers mark their changes in the review list from the start.
  r.cache().then(() => r.sidebar.update(), e => r.log(e));
  return r;
}

module.exports = { activate, deactivate() {} };
