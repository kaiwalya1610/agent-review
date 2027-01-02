'use strict';
const vscode = require('vscode');
const path = require('path'), fs = require('fs/promises'), crypto = require('crypto'), os = require('os');
const { Tracker } = require('./tracker');
const { diff, rebase, hunkKey, hunkKeys, findHunk } = require('./diff');
const { flags, riskReport, categorize, groups, formatFeedbackPrompt, SEVERITY_ORDER } = require('./summary');
const { annotateHunks } = require('./symbols');
const { readJournal, whyFor, codeStrip, WHY_INSTRUCTIONS } = require('./why');
const { LEARNING_KEY, learn, rematch, recent, learningState } = require('./learning');
const { Sidebar } = require('./sidebar');
const { atOf, hunkState, buildHistory, buildStats, projectGroups } = require('./review-state');
const { changeIds, titleOf, analyzeChange, buildIndex, relatedChanges, riskFindings, guidedOrder, overview, reviewMarkdown } = require('./insights');
const { localExplanation } = require('./explain/local');
const { approvalKey, changeTarget, changeRequest, endpointScope, explain, testProvider } = require('./explain/automatic');
const { findCli, findAllClis } = require('./explain/cli');
const {
  PROVIDERS_KEY,
  ENDPOINT_KEY,
  MODEL_KEY,
  WORKSPACE_ENDPOINT_KEY,
  PROVIDER_META,
  OPENAI_PRESETS,
  isProviderId,
  isCliId,
  normalizeOrder,
  readProviderConfig,
  serializeProviderConfig,
  activeDefaultLabel,
} = require('./explain/providers');
const { buildExplainPrompt, contextAround } = require('./explain/prompt');
const BRIEF = require('./briefing');
const { findTestCommand, runTests } = require('./test-run');
const { describeChange, countLines, validateExampleImport, copyExampleJson } = require('./walkthrough/blocks');
const { sourceStops, matchesSource } = require('./walkthrough/stops');
const { askProject, pinFirst, readLines, sourceTexts, listFiles, readInto, usedBy, filesRead, secretPaths, SKIP_DIRS } = require('./walkthrough/project');
const { PlaybackController } = require('./walkthrough/playback');
const { discoverCandidates, redactText, redactSelection, buildWalkthroughRequest, buildScopePreview, generateWalkthrough, validateEndpointUrl, attachReason, MAX_EVIDENCE_LINES, MAX_EVIDENCE_BYTES, MAX_PROMPT_BYTES } = require('./walkthrough/agent');
const { WalkthroughSession } = require('./walkthrough/session');
const voice = require('./walkthrough/voice');
const { createStory } = require('./story/session');
const { writer, readScript, readScriptOrRequest } = require('./story/prompts');
const { readResults, profileFor, mentionedFiles } = require('./story/data');
const { createSpeech } = require('./story/voice');
const { openPanel } = require('./story/panel');
const { locate } = require('./story/pins');
const { researcher, readResearch, readSources, toPicks, RESEARCH_MS } = require('./story/research');
const { createShelf, ID: STORY_ID } = require('./story/saved');
const { STYLES, DEFAULT_MODEL, MOST_SPEND, UNPRICED, openRouterImageModels, openRouterPicture } = require('./story/pictures');
const { locate: locateParts, choose: choosePicture } = require('./story/look');
const { createStock, register } = require('./story/openverse');
const { captureHunkTarget, captureSelectionTarget, captureFeatureTarget, createLedger, isWithinRoot, canonicalRoot } = require('./walkthrough/evidence');

const SCHEME = 'agent-review';
const PIN_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10 V15" stroke="#8a6a00" stroke-width="1.6"/><path d="M5.5 1.5 H10.5 L9.8 6 L12.5 9.5 H3.5 L6.2 6 Z" fill="#ffc400" stroke="#8a6a00"/></svg>';
const VOICE_KEY = 'agentReview.voice.openRouterKey';
const SEARCH_KEY = 'agentReview.openverse.key'; // { id, secret } as one secret
const PICTURES_CONSENT = 'agentReview.picturesConsent.v2'; // a new number when what is sent changes, so the reader is asked again
const UNPRICED_LOOK = .01; // dollars, for a locate or a choice that failed and so named no price
const NOT_ASKED = new Error('not asked'); // stops a choice without counting as a failure, or being remembered as "nothing fits"
const spend = (story, cost) => { story.spent = (story.spent || 0) + cost; }; // added after the wait: diagrams and objects are made side by side
const VOICE_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const STORY_CONTEXT_LINES = 60;
const STORY_RESULT_BYTES = 20_000;
const STORY_MAP_BYTES = 24_000; // smaller than a walkthrough's, because the results travel too
const { Uri, Range } = vscode;
const noBom = s => s.replace(/^\uFEFF/, '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const size = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const MAC = process.platform === 'darwin';
const KEYS = MAC
  ? { accept: '⌥↵', reject: '⌥⇧↵' }
  : { accept: 'Alt+Enter', reject: 'Alt+Shift+Enter' };
const freshSession = () => ({ files: new Set(), flagged: new Set(), openChecks: [], testFiles: new Set(), learned: new Set(), unread: new Set(), asked: new Set() });
const freshGuide = () => ({ active: false, order: [], cid: null, view: null, done: false, returnStack: [] });
const STALE = 'That change was updated or already decided — showing the latest';
const WHOLE_FILE = { oldStart: 0, oldEnd: 0, newStart: 0, newEnd: 0, oldText: '', newText: '' };
const merits = answer => answer?.requiresExplanation === true && !!answer.sections?.[0];
const noIcons = s => String(s).replace(/\$+(?=\()/g, '');
const headline = s => noIcons(s).replace(/\s+/g, ' ').slice(0, 60);
// Model and journal text for a hover trusted with commands and HTML: appendText escapes the markdown,
// and the zero-width space stops anything that could still open a tag, an autolink (also a bare URL) or an entity.
const inert = s => noIcons(s).replace(/[<&]|:(?=\/\/)|www\./gi, '$&\u200b');
const svgGutter = color => {
  return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="6" height="16"><rect x="1" y="0" width="3" height="16" rx="1" fill="${color}"/></svg>`);
};
const svgUri = svg => Uri.parse(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);

class Review {
  constructor(context) {
    this.context = context;
    this.folders = new Map(); // folder path -> { tracker, queue, flush, subs }
    this.summary = [];        // pending files across folders
    this.summaryByPath = new Map(); // uri.fsPath -> its entry in summary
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
    // Review state kept in memory only: nothing below is saved.
    this.changes = [];        // every pending change, flat; see reconcile()
    this.byCid = new Map();
    this.insights = new Map(); // cid -> { analysis, findings, related }
    this.seen = new Set(); this.deferredCids = new Set(); this.updated = new Set(); this.checked = new Set(); // checked: `${cid}|${key}`
    this.viewed = new Map();  // file id -> [{ cid, lineStart, lineEnd }] of changes looked at
    this.riskCounts = new Map();
    this.session = freshSession();
    this.guide = freshGuide();
    this.focusCid = null;
    this.showUpdated = null;  // the change whose card still shows UPDATED after it was marked seen
    this.deciding = new Set(); // change ids being decided right now
    this.wt = new WalkthroughSession();

    this.player = null;
    this.importDraft = null;
    this.draftRequest = null;
    this.activeTour = null;
    this.story = null; // the last story told, kept until the next question so that its tab can be opened again
    this.storyTab = null;
    this.voice = voice;
    this.voiceModels = null; // OpenRouter's speech models, fetched when the reader opens that choice
    this.imageModels = null; // and its image models, for pictures in stories
    this.genAbort = null;
    this.explanations = new Map();
    this.picks = new WeakMap(); // cached answer -> (question index -> ever answered right)
    this.read = new Set();      // changes whose card was on screen in the sidebar
    const saved = context.workspaceState?.get?.(LEARNING_KEY) || [];
    this.learning = recent(saved, Date.now());
    if (this.learning.length !== saved.length) this.saveLearning(this.learning);
    this.recorded = new Map();  // cid -> its ledger entry id, so a later reject can take it out
    this.reading = null;        // { cid, at, followed }: the change being read beside the code
    this.readingThread = null;
    this.aiTestResults = new Map();
    this.aiTestAborts = new Map();
    this.aiNotice = '';
    this.prefetchJob = null; // { key, ac, promise }: the next change being explained ahead of time
    this.brief = null;       // { cids, status, payload, provider, … }: the last briefing and the changes it was written about
    this.briefJob = null;    // { ac, cids }: the briefing being written
    this.briefSettle = 10 * 1000; // an agent pauses between edits, so a batch counts as finished only after this much quiet
    this.testCommand = null; // { root, command, runs } for the project with the most changes
    this.testRun = null;     // { status, cids, changed }: changed once the code on disk is no longer what was tested
    this.verdicts = new Map(); // cid -> accept or reject, for changes that left the review since the last batch began
    this.paneMode = 'inbox';
    this.tourNavigating = false;
    this.runtime = null;
    this.runtimeError = null;
    this.lock = Promise.resolve(); // one multi-project operation at a time
    this.cleanupIdle = 60 * 1000;      // quiet time before unused copies are removed
    this.cleanupGap = 15 * 60 * 1000;  // least time between two cleanups of one project
    this.status = vscode.window.createStatusBarItem('agentReview', vscode.StatusBarAlignment.Left, 100);
    this.status.name = 'Vetted';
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
    // Lines a story explained, looking like a tour stop with a pin in the margin.
    this.pinMark = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: 'rgba(255, 196, 0, 0.14)',
      borderStyle: 'solid',
      borderWidth: '0 0 0 3px',
      borderColor: 'rgba(255, 176, 0, 0.95)',
      overviewRulerColor: 'rgba(255, 176, 0, 0.95)',
    });
    this.pinHead = vscode.window.createTextEditorDecorationType({ gutterIconPath: svgUri(PIN_ICON), gutterIconSize: 'contain' });
    this.pinned = new Map(); // pin of the open story -> { uri, thread }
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
  }

  // Operations that touch several projects (one batch id) or erase history run one
  // at a time. Never call exclusive from inside exclusive.
  exclusive(fn) {
    const p = this.lock.then(fn);
    this.lock = p.catch(() => {});
    return p;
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
  // Only "not found" counts as gone. A permission error or an unmounted drive is not proof, so the data stays.
  absent(p) { return fs.lstat(p).then(() => false, e => e.code === 'ENOENT' || e.code === 'ENOTDIR'); }
  // Gone, and its parent is still there: a vanished drive takes the parent with it.
  async missing(p) { return await this.absent(p) && await fs.lstat(path.dirname(p)).then(() => true, () => false); }
  // Delete one project's store, but only a real folder of ours that is named like one.
  async dropStore(dir) {
    const st = await fs.lstat(dir).catch(() => null);
    if (st && st.isDirectory() && path.dirname(dir) === this.storage && /^[0-9a-f]{16}$/.test(path.basename(dir))) await fs.rm(dir, { recursive: true, force: true });
  }
  async addRoot(root, { label, parent, worktree }) {
    if (this.folders.has(root)) return;
    const id = crypto.createHash('sha1').update(root).digest('hex').slice(0, 16), storeDir = path.join(this.storage, id);
    const extraSkip = this.cfg('extraSkipDirs', []) || [];
    const tracker = new Tracker({ root, storeDir, remove: p => this.trash(p), extraSkip });
    const f = { tracker, label, parent, worktree, queue: new Set(), timer: null, first: 0, tries: 0, subs: [], children: new Set(), cleanTimer: null, lastClean: 0 };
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
    const why = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.file(root), '.vetted/why.jsonl'));
    const reread = () => { clearTimeout(f.reread); f.reread = setTimeout(() => this.refresh(), 300); };
    f.subs.push(why, why.onDidChange(reread), why.onDidCreate(reread), why.onDidDelete(reread), { dispose: () => clearTimeout(f.reread) });
    let begin = {};
    if (worktree && !await this.exists(path.join(storeDir, 'index.json'))) begin = await this.worktreeStart(tracker, parent);
    await tracker.start(begin);
    tracker.on('change', () => { this.refresh(); this.scheduleCleanup(f); });
    this.scheduleCleanup(f);
    if (tracker.readOnly) this.messages.push(`${label || path.basename(root)}: saved review data could not be read, so Vetted will not save or delete anything for it. Decisions here are not remembered after a restart; use Reset Review History to start this project fresh.`);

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
        if (dir && await this.exists(dir)) want.set(dir.replace(/\/$/, ''), { name: path.basename(at), raw: b[0].slice(9) });
      }
    }
    for (const [dir, { name, raw }] of want) {
      if (!this.folders.has(dir)) { await this.addRoot(dir, { label: `worktree ${name}`, parent: root, worktree: true }); f.children.add(dir); }
      if (this.folders.has(dir)) this.folders.get(dir).listedAs = raw;
    }
    // git still lists a worktree whose drive is unplugged; one it no longer lists was removed on purpose.
    const listed = new Set(list.map(b => b[0].slice(9)));
    for (const dir of [...f.children]) {
      if (want.has(dir)) continue;
      const gone = this.folders.get(dir);
      if (!gone) { f.children.delete(dir); continue; }
      const removed = gone.listedAs && list.length && !listed.has(gone.listedAs) ? await this.absent(dir) : await this.missing(dir);
      if (!removed) continue; // still there, or not provably gone: keep following it
      f.children.delete(dir);
      const n = gone.tracker.current.size, store = gone.tracker.storeDir;
      this.removeFolder(dir);
      if (n) this.messages.push(`${gone.label} was removed with ${plural(n, 'undecided file')}.`);
      await gone.tracker.run(() => {}); // let a save in progress finish first
      await this.dropStore(store);
    }
    await this.refresh();
  }
  // Stores whose folder is gone (a deleted worktree, a cleaned-up temp dir)
  // are never opened again, so drop them.
  async sweepStores() {
    for (const id of await fs.readdir(this.storage).catch(() => [])) {
      const dir = path.join(this.storage, id);
      const saved = await fs.readFile(path.join(dir, 'index.json'), 'utf8').then(JSON.parse).catch(() => null);
      if (!saved || typeof saved.root !== 'string' || !await this.missing(saved.root)) continue;
      // It may only be a drive that is not mounted now: those places, and a folder with nothing left in it
      // (what an unmounted mount point looks like), prove nothing. Keeping a dead store only costs space.
      if (/^\/(Volumes|media|mnt|run\/media)\//.test(saved.root)) continue;
      if ((await fs.readdir(path.dirname(saved.root)).catch(() => [])).length) await this.dropStore(dir);
    }
  }
  // Once a project has been quiet for a while, drop copies nothing needs. Repeated
  // changes share one timer, and a project is cleaned at most once per gap.
  scheduleCleanup(f, wait = this.cleanupIdle) {
    if (!f.tracker.obsolete || !this.cfg('autoCleanup', true)) return;
    clearTimeout(f.cleanTimer);
    f.cleanTimer = setTimeout(() => this.autoClean(f), wait);
    f.cleanTimer.unref();
  }
  async autoClean(f) {
    const left = f.lastClean + this.cleanupGap - Date.now();
    if (left > 0) return this.scheduleCleanup(f, left);
    if (!f.tracker.obsolete || !this.cfg('autoCleanup', true)) return;
    f.lastClean = Date.now();
    await f.tracker.cleanUnused().catch(e => this.log(e));
  }

  // ---- review storage ----
  // Runs one tracker action on every project here and adds up the results.
  async everywhere(fn) {
    const out = { removed: 0, bytes: 0, errors: [], skipped: 0, batches: 0 };
    for (const [root, f] of [...this.folders]) {
      let r;
      try { r = await fn(f.tracker); } catch (e) { out.errors.push(`${f.label || path.basename(root)}: ${e.message}`); continue; }
      out.removed += r.removed; out.bytes += r.bytes; out.errors.push(...r.errors); out.batches += r.batches || 0;
      if (r.skipped) out.skipped++;
    }
    return out;
  }
  async storageUsage() {
    const u = { accepted: { count: 0, bytes: 0 }, history: { count: 0, bytes: 0 }, unused: { count: 0, bytes: 0 }, batches: 0, decisions: 0, notes: 0, pending: 0, skipped: 0 };
    for (const f of [...this.folders.values()]) {
      const x = await f.tracker.usage();
      for (const k of ['accepted', 'history', 'unused']) { u[k].count += x[k].count; u[k].bytes += x[k].bytes; }
      for (const k of ['batches', 'decisions', 'notes', 'pending']) u[k] += x[k];
      if (x.skipped) u.skipped++;
    }
    return u;
  }
  reclaimed(r, what) {
    const skipped = r.skipped ? ` ${plural(r.skipped, 'project')} skipped: saved review data could not be read.` : '';
    const fail = r.errors.length ? `; ${plural(r.errors.length, 'problem')} (first: ${r.errors[0]})` : '';
    vscode.window.showInformationMessage(`Vetted: ${what}Reclaimed ${size(r.bytes)}${fail}.${skipped}`);
  }
  async cleanUnused() {
    this.reclaimed(await this.exclusive(() => this.everywhere(t => t.cleanUnused())), 'Cleaned unused snapshots. ');
  }
  async clearHistory() {
    const u = await this.storageUsage();
    const ok = await vscode.window.showWarningMessage(
      `Clear decision history (${plural(u.decisions, 'decision')})?`,
      { modal: true, detail: `Removes undo and redo history. Pending changes, accepted baselines, deferred and ignored files, and feedback notes are kept. Frees about ${size(u.history.bytes + u.unused.bytes)}. This cannot be undone.` },
      'Clear history',
    );
    if (ok !== 'Clear history') return;
    this.saveLearning([]); // one list covers every open project
    const r = await this.exclusive(() => this.everywhere(t => t.clearHistory()));
    await this.refresh();
    this.reclaimed(r, `Cleared ${plural(r.batches, 'batch')} of history. `);
  }
  async clearNotes() {
    const u = await this.storageUsage();
    const ok = await vscode.window.showWarningMessage(
      `Clear ${plural(u.notes, 'feedback note')}?`,
      { modal: true, detail: 'Removes the rejection notes kept for agent feedback. This cannot be undone.' },
      'Clear notes',
    );
    if (ok !== 'Clear notes') return;
    await this.exclusive(async () => { for (const f of this.folders.values()) await f.tracker.clearNotes(); });
    await this.refresh();
  }
  async manageStorage() {
    if (!this.folders.size) return vscode.window.setStatusBarMessage('Vetted: no project is being tracked', 3000);
    const u = await this.storageUsage(), auto = !!this.cfg('autoCleanup', true), Sep = vscode.QuickPickItemKind.Separator;
    const line = label => ({ label, kind: Sep });
    const info = (label, description) => ({ label, description });
    const items = [
      info('Accepted snapshots', `${size(u.accepted.bytes)} · ${plural(u.accepted.count, 'file')}`),
      info('Undo/redo history', `${size(u.history.bytes)} · ${plural(u.history.count, 'file')}`),
      info('Unused snapshots', `${size(u.unused.bytes)} · ${plural(u.unused.count, 'file')}`),
      info(`${plural(u.decisions, 'decision')} · ${plural(u.notes, 'feedback note')}`),
      info(`${plural(u.pending, 'pending change')} protected`),
      info('Automatic cleanup', auto ? 'on' : 'off'),
      ...(u.skipped ? [info(`${plural(u.skipped, 'project')} skipped`, 'saved review data could not be read, so nothing there is touched')] : []),
      line('Actions'),
      { label: '$(trash) Clean unused snapshots', description: `frees about ${size(u.unused.bytes)}`, run: () => this.cleanUnused() },
      { label: '$(history) Clear decision history…', description: `frees about ${size(u.history.bytes + u.unused.bytes)}`, run: () => this.clearHistory() },
      { label: '$(comment) Clear feedback notes…', description: plural(u.notes, 'note'), run: () => this.clearNotes() },
      { label: `$(${auto ? 'bell-slash' : 'bell'}) Turn automatic cleanup ${auto ? 'off' : 'on'}`, run: () => vscode.workspace.getConfiguration('agentReview').update('autoCleanup', !auto, vscode.ConfigurationTarget.Global) },
      line('Advanced'),
      { label: '$(warning) Reset review history…', run: () => this.resetHistory() },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'Review Storage — current workspace' });
    if (pick && pick.run) await pick.run();
  }
  // Forget everything known about a project: what is on disk now becomes the
  // accepted copy, and undo history and notes start empty.
  async resetHistory() {
    let roots = [...this.folders].filter(([, f]) => !f.parent).map(([r]) => r);
    if (!roots.length) return vscode.window.setStatusBarMessage('Vetted: no project is being tracked', 3000);
    if (roots.length > 1) {
      const pick = await vscode.window.showQuickPick([
        { label: 'All projects', roots },
        ...roots.map(r => ({ label: path.basename(r), description: r, roots: [r] })),
      ], { title: 'Reset review history for' });
      if (!pick) return;
      roots = pick.roots;
    }
    const family = r => [r, ...[...this.folders].filter(([, c]) => c.parent === r).flatMap(([k]) => family(k))];
    const all = roots.flatMap(family).map(r => this.folders.get(r));
    const n = all.reduce((s, f) => s + f.tracker.current.size, 0);
    const name = roots.length === 1 ? path.basename(roots[0]) : plural(roots.length, 'project');
    const ok = await vscode.window.showWarningMessage(
      `Reset review history for ${name}?`,
      { modal: true, detail: `${n ? `${plural(n, 'undecided file')} will be marked as accepted and leave the review (their contents on disk are unchanged). ` : ''}Deferred and ignored files, undo history and feedback notes are cleared. This cannot be undone. "Clear decision history" in Manage Review Storage keeps pending changes.` },
      'Reset',
    );
    if (ok !== 'Reset') return;
    this.forgetLearning(roots.flatMap(family));
    await this.exclusive(async () => {
      for (const r of roots) this.removeFolder(r);
      for (const f of all) {
        await f.tracker.run(() => {}); // let a save in progress finish first
        await this.dropStore(f.tracker.storeDir);
      }
      for (const r of roots) await this.addRoot(r, {});
      await this.refresh();
    });
    this.envChanged({ kind: 'reset' });
    vscode.window.setStatusBarMessage(`Vetted: review history reset for ${name}`, 4000);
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
    f.dead = f.tracker.dead = true; // queued work for a closed folder must not reach its store
    clearTimeout(f.timer);
    clearTimeout(f.cleanTimer);
    f.subs.forEach(s => s.dispose());
    f.tracker.removeAllListeners();
    this.folders.delete(root);
    if (this.activeTour?.stops.some(st => st.ev.root === canonicalRoot(root))) {
      this.clearTour();
      this.wt.end();
      this.paneMode = 'inbox';
      this.sidebar.postWalkthrough(this.wt.project());
    }
    this.envChanged({ kind: 'rootRemoved', root });
    for (const [r, c] of [...this.folders]) if (c.parent === root) this.removeFolder(r);
  }
  rel(root, p) {
    const r = path.relative(root, p);
    return !r || r.startsWith('..') || path.isAbsolute(r) ? null : r.split(path.sep).join('/');
  }
  enqueue(f, rel) {
    if (f.dead) return;
    if (rel) f.queue.add(rel);
    f.first = f.first || Date.now();
    clearTimeout(f.timer);
    f.timer = setTimeout(() => this.flush(f), Math.max(0, Math.min(300, f.first + 1500 - Date.now())));
  }
  async flush(f) {
    if (f.dead) return;
    if (f.lock && f.tries < 20 && await fs.access(f.lock).then(() => true, () => false)) {
      if (f.dead) return;
      f.tries++;
      f.timer = setTimeout(() => this.flush(f), 300);
      return;
    }
    if (f.dead) return;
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
  fail(e) { this.log(e); vscode.window.showErrorMessage(`Vetted: ${e.message}`); }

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
    if (!m) return;
    if (this.testRun) this.testRun.changed = true;
    await fn(m.tracker, m.rel, m.root);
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
  // Requests made before a pass starts share it: it reads the state as it is when it runs.
  refresh() {
    if (this.refreshQueued) return this.refreshing;
    this.refreshQueued = true;
    this.refreshing = (this.refreshing || Promise.resolve()).then(() => {
      this.refreshQueued = false;
      return this.doRefresh();
    }).catch(e => this.log(e));
    return this.refreshing;
  }
  async doRefresh() {
    let all = [], decided = 0;
    const guided = this.guide.active; // deciding the last change ends the guide below, but the keyboard is still in the sidebar
    const now = Date.now();
    let recentWrite = false;
    for (const [root, f] of this.folders) {
      if (f.tracker.lastActivity && now - f.tracker.lastActivity < 4000) recentWrite = true;
      f.journal = await readJournal(path.join(root, '.vetted', 'why.jsonl'), f.journal);
      for (const p of await f.tracker.pending()) {
        const uri = Uri.file(path.join(root, p.path));
        const risk = riskReport(p.path, p.hunks, p.kind, p.totalLines);
        const docSyms = await this.lookupSymbols(uri, `${p.time}:${p.text.length}:${p.changes}`);
        // A pending file with no hunks (an empty new file) still gets one change, decided as a whole file.
        const whole = !p.hunks.length, raw = whole ? [WHOLE_FILE] : p.hunks;
        const cids = changeIds(root, p.path, raw);
        const annotated = annotateHunks(raw, p.text, docSyms, p.kind).map(h => {
          const cid = cids[h.index], ins = this.insight(cid, p, raw[h.index], h);
          const found = (risk.byHunk[h.index] || []).map(r => ({ level: r.level, label: r.label, line: r.line, category: r.category, trigger: r.snippet || '', why: `Added code mentions ${r.label}.`, verify: `Is ${r.label} needed here, and is it handled safely?` }));
          // Cached prompts hold a line offset in the hunk; the line shown is where the hunk is now.
          return { ...h, cid, risks: [...found, ...ins.findings.map(({ level, label, off, category, trigger, why, verify }) => ({ level, label, line: raw[h.index].newStart + off, category, trigger, why, verify }))] };
        });
        all.push({
          ...p,
          hunks: annotated,
          rawHunks: raw,
          whole,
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
    this.reconcile(all);
    this.summary = all;
    if (this.changes.length > 1) await this.lookForTests();
    this.summaryByPath = new Map([...all].reverse().map(f => [f.uri.fsPath, f])); // the first match wins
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
    if (newlyPending.length && this.cfg('autoUpgradeActiveTab', true) && this.cfg('openInlineDiff', true) && !this.advancing && !this.inExplore()) {
      const activeEd = vscode.window.activeTextEditor;
      if (activeEd && activeEd.document && newlyPending.some(f => f.uri.fsPath === activeEd.document.uri.fsPath)) {
        await this.autoOpen(activeEd);
      }
    }
    if (!this.advancing && !this.inExplore()) await this.leaveFinishedDiff(guided);
  }
  // ---- changes, insights and review state (memory only) ----
  // Analysis and risk prompts are worked out once per change id and dropped when it is gone.
  // The cache is keyed by a position-free id, so it keeps nothing tied to a line: risk lines are
  // offsets from the hunk start, and titles, lines and related labels are made from the hunk as it is now.
  insight(cid, p, hunk, h) {
    let i = this.insights.get(cid);
    if (!i || i.kind !== p.kind || i.symbol !== h.symbol) { // same id in a renamed function reads differently
      const analysis = analyzeChange({ path: p.path, kind: p.kind, hunk, symbol: h.symbol });
      const findings = riskFindings({ path: p.path, kind: p.kind, hunk, hunkIndex: h.index, analysis }).map(({ line, ...f }) => ({ ...f, off: line - hunk.newStart }));
      i = { kind: p.kind, symbol: h.symbol, analysis, findings, related: null };
      this.insights.set(cid, i);
    }
    return i;
  }
  // Rebuilds the flat change list from the pending files, then settles what was
  // decided, updated or looked at since last time. Runs inside doRefresh: never await refresh here.
  reconcile(all) {
    const prev = this.byCid, byCid = new Map(), changes = [];
    // When fewer identical changes are left in a file, the ones that stay now carry ids of changes
    // that were decided, so whatever was known about those ids no longer applies. This holds
    // however the decision was made (card, row, CodeLens, keyboard).
    const twins = ids => { const m = new Map(); for (const id of ids) { const t = id.slice(0, id.indexOf(':')); if (!m.has(t)) m.set(t, []); m.get(t).push(id); } return m; };
    const was = twins(prev.keys());
    for (const [t, ids] of twins(all.flatMap(f => f.hunks.map(h => h.cid)))) {
      if (ids.length >= (was.get(t) || ids).length) continue;
      for (const cid of ids) {
        for (const set of [this.seen, this.updated, this.deferredCids, this.read, this.recorded, this.session.asked]) set.delete(cid);
        for (const k of this.checked) if (k.startsWith(`${cid}|`)) this.checked.delete(k);
      }
      const affected = all.find(f => f.hunks.some(h => ids.includes(h.cid)));
      if (affected) this.envChanged({ kind: 'twin', root: affected.root, rel: affected.path });
    }
    const worst = (m, r) => (SEVERITY_ORDER[r.level] || 0) > (SEVERITY_ORDER[m] || 0) ? r.level : m;
    all.forEach((f, fileIndex) => f.hunks.forEach(h => {
      const c = {
        id: h.cid, cid: h.cid, fileId: f.id, uri: f.uri, root: f.root, path: f.path, label: f.label, kind: f.kind,
        hunk: f.rawHunks[h.index], ann: h, symbol: h.symbol, riskLevel: h.risks.reduce(worst, null), fileRisk: f.riskLevel,
        deferred: !!f.deferred || this.deferredCids.has(h.cid), fileIndex, hunkIndex: h.index, whole: f.whole, analysis: this.insights.get(h.cid).analysis,
      };
      changes.push(c); byCid.set(c.cid, c);
    }));
    if (!prev.size && changes.length && !this.replaying) { this.session = freshSession(); this.verdicts.clear(); this.testRun = this.testRun?.status === 'running' ? this.testRun : null; }
    for (const cid of byCid.keys()) this.verdicts.delete(cid); // waiting again after an undo
    const fresh = changes.filter(c => !prev.has(c.cid)), touched = new Set(fresh.map(c => c.fileId));
    // A change that left without a new one beside it was decided: note what stays open.
    for (const c of prev.values()) {
      if (byCid.has(c.cid) || touched.has(c.fileId)) continue;
      const s = this.session;
      s.files.add(c.label);
      if (categorize(c.path) === 'test') s.testFiles.add(c.path);
      if (!this.seen.has(c.cid) || !c.ann.risks.length) continue;
      // Accepted again after an undo: its checks are listed already, and only newly ticked ones leave.
      if (s.asked.has(c.cid)) {
        s.openChecks = s.openChecks.filter(o => o.cid !== c.cid || !this.checked.has(`${c.cid}|${o.key}`));
        continue;
      }
      s.asked.add(c.cid);
      const open = (key, line, text) => { if (text && !this.checked.has(`${c.cid}|${key}`)) s.openChecks.push({ cid: c.cid, key, path: c.label, file: path.join(c.root, c.path), line, text }); };
      c.ann.risks.forEach((r, i) => open(`r${i}`, r.line, r.verify));
      this.insights.get(c.cid).analysis.checks.forEach((t, i) => open(`c${i}`, c.ann.lineStart, t));
    }
    // A new change over the place of one that was looked at and then went away was edited since.
    for (const c of fresh) {
      if ((this.viewed.get(c.fileId) || []).some(v => !byCid.has(v.cid) && v.lineStart <= c.ann.lineEnd && c.ann.lineStart <= v.lineEnd)) this.updated.add(c.cid);
    }
    for (const [id, list] of this.viewed) { const keep = list.filter(v => byCid.has(v.cid)); if (keep.length) this.viewed.set(id, keep); else this.viewed.delete(id); }
    for (const set of [this.seen, this.updated, this.deferredCids]) for (const x of set) if (!byCid.has(x)) set.delete(x);
    for (const k of this.checked) if (!byCid.has(k.split('|')[0])) this.checked.delete(k);
    for (const k of this.insights.keys()) if (!byCid.has(k)) this.insights.delete(k);
    this.changes = changes; this.byCid = byCid;
    // Decided, edited or moved: what is open beside the code no longer describes it.
    const reading = this.reading?.cid && byCid.get(this.reading.cid);
    if (!changes.length) this.closeReading();
    else if (this.reading?.cid && (!reading || atOf(reading) !== this.reading.at)) this.pauseReading();
    // Order, lines and symbols all show in related lists.
    const linkKey = JSON.stringify(changes.map(c => [c.cid, c.hunk.newStart, c.kind, c.symbol]));
    if (linkKey !== this.linkKey) { this.linkKey = linkKey; for (const i of this.insights.values()) i.related = null; }
    this.riskCounts = new Map();
    for (const c of changes) for (const r of c.ann.risks) { const k = `${r.label}\0${r.why}`; this.riskCounts.set(k, (this.riskCounts.get(k) || 0) + 1); }
    const ovKey = changes.map(c => `${c.cid}|${c.kind}|${c.symbol}|${c.riskLevel}`).join();
    if (ovKey !== this.overviewKey) {
      this.overviewKey = ovKey;
      const ov = overview(changes);
      const testPaths = new Set(ov.testFiles.paths);
      ov.testFiles = { count: ov.testFiles.count, ids: changes.filter(c => testPaths.has(c.path)).map(c => c.cid) };
      this.overviewData = ov;
    }
    this.syncGuide();
  }
  // Keep the guided order and position valid after the changes moved under it.
  syncGuide() {
    const g = this.guide, ok = c => this.byCid.has(c);
    g.returnStack = g.returnStack.filter(ok);
    if (!ok(g.view)) g.view = null;
    if (!ok(this.focusCid)) this.focusCid = null;
    if (!g.order.length) return; // a hidden guided review keeps its order, so it is kept valid too
    if (!this.changes.length) { this.guide = freshGuide(); return; }
    const old = g.order, at = old.indexOf(g.cid), keep = old.filter(ok), kept = new Set(keep), fresh = guidedOrder(this.changes.filter(c => !g.only || g.only.has(c.fileId))).filter(c => !kept.has(c)); // a review of selected files stays on them
    g.order = [...keep, ...fresh];
    const next = ok(g.cid) ? (g.done ? fresh[0] : g.cid) : old.slice(at + 1).find(ok) || fresh[0];
    if (next) { g.cid = next; g.done = false; }
    else { g.done = true; if (!ok(g.cid)) g.cid = g.order.at(-1); }
  }
  markSeen(cid) {
    const c = this.byCid.get(cid);
    if (!c) return;
    this.seen.add(cid); this.updated.delete(cid);
    this.viewed.set(c.fileId, [...(this.viewed.get(c.fileId) || []).filter(v => v.cid !== cid), { cid, lineStart: c.ann.lineStart, lineEnd: c.ann.lineEnd }]);
    if (c.ann.risks.length) this.session.flagged.add(cid);
    if (cid === this.shownCid()) this.follow(cid);
  }
  related(cid) {
    if (this.relKey !== this.linkKey) { this.relIndex = buildIndex(this.changes); this.relKey = this.linkKey; }
    const r = relatedChanges(this.relIndex, cid);
    return {
      items: r.items.filter(it => this.byCid.has(it.id)).map(it => ({ cid: it.id, label: `${path.basename(it.path)}:${it.line + 1}`, relation: it.relation, exact: it.exact, uses: it.uses, symbol: it.symbol })),
      testsInDiff: r.testsInDiff || categorize(this.byCid.get(cid).path) === 'test', // a test needs no note that tests are missing
    };
  }
  // Which changed files use each other: an arrow goes from the file that uses something to the file that defines it.
  changeMap() {
    const nodes = new Map(), edges = new Map();
    for (const cid of guidedOrder(this.changes).slice(0, 1000)) {
      const c = this.byCid.get(cid);
      if (!nodes.has(c.fileId)) nodes.set(c.fileId, { id: c.fileId, label: path.basename(c.path), level: c.riskLevel });
      for (const it of this.related(cid).items) {
        const o = this.byCid.get(it.cid);
        if (o.fileId === c.fileId) continue;
        const [from, to] = it.uses ? [c.fileId, o.fileId] : [o.fileId, c.fileId], key = [from, to].sort().join('|');
        if (!edges.get(key)?.exact) edges.set(key, { from, to, exact: it.exact });
      }
    }
    const kept = [...edges.values()].filter(e => nodes.has(e.from) && nodes.has(e.to));
    const linked = new Set(kept.flatMap(e => [e.from, e.to]));
    return { nodes: [...nodes.values()].filter(n => linked.has(n.id)), edges: kept };
  }
  // Everything the sidebar's change card shows for one pending change.
  card(cid) {
    const c = this.byCid.get(cid), g = this.guide;
    if (!c) return null;
    const ins = this.insights.get(cid), a = ins.analysis, cat = categorize(c.path);
    if (!ins.related) {
      ins.related = this.related(cid);
      ins.local = localExplanation({ kind: c.kind, path: c.path, symbol: c.symbol, hunk: c.hunk, analysis: a, related: ins.related, risks: c.ann.risks, checks: a.checks });
    }
    // A whole file can contain many unrelated declarations. The first one isn't the review scope.
    const symbol = c.kind === 'created' || c.kind === 'deleted' ? '' : c.symbol;
    return {
      code: codeStrip(c.hunk), why: this.whyOf(c),
      cid, at: atOf(c), fileId: c.fileId, path: c.path, label: c.label, symbol, title: titleOf(symbol, c.hunk, c.kind, cat), lines: titleOf('', c.hunk, c.kind, cat),
      change: a.change, what: a.what, before: a.before, after: a.after, behavior: a.behavior, structural: a.structural,
      visual: describeChange({ kind: c.kind, hunk: c.hunk, analysis: a }), counts: { before: countLines(c.hunk.oldText), after: countLines(c.hunk.newText) }, // before and after above are only the first lines
      related: ins.related, local: ins.local,
      checks: a.checks.map((text, i) => ({ key: `c${i}`, text, checked: this.checked.has(`${cid}|c${i}`) })),
      risks: c.ann.risks.map((r, i) => ({ key: `r${i}`, level: r.level, label: r.label, trigger: r.trigger, line: r.line, why: r.why, verify: r.verify, checked: this.checked.has(`${cid}|r${i}`), count: this.riskCounts.get(`${r.label}\0${r.why}`) || 1 })),
      state: { ...hunkState(c, this.seen, this.updated), updated: this.updated.has(cid) || this.showUpdated === cid },
      position: g.active ? { index: Math.max(0, g.order.indexOf(cid)), total: g.order.length } : null,
      canBack: g.returnStack.length > 0,
    };
  }
  // The change whose card is on screen: the guided one, or the one the cursor is in.
  shownCid() {
    const g = this.guide;
    return g.active ? (g.done ? null : g.view || g.cid) : this.focusCid;
  }
  // The pending change the cursor is in, from the lists built at the last refresh.
  cursorCid(editor) {
    const doc = editor.document, sel = editor.selection, orig = doc.uri.scheme === SCHEME;
    if (!sel || !sel.active || (doc.uri.scheme !== 'file' && !orig) || doc.uri.query === 'empty') return null;
    const f = this.summary.find(x => x.uri.fsPath === doc.uri.fsPath);
    const line = sel.active.line;
    const h = f && f.hunks.find(x => orig ? line >= x.oldStart && line <= Math.max(x.oldStart, x.oldEnd - 1) : line >= x.lineStart && line <= x.lineEnd);
    return h ? h.cid : null;
  }
  inExplore() {
    return this.paneMode === 'explore' || (this.wt && (this.wt.mode === 'explore' || this.wt.mode === 'tour' || this.wt.mode === 'change'));
  }
  onSelection(editor) {
    this.decorateFocus(editor);
    clearTimeout(this.focusTimer);
    if (this.inExplore() || this.tourNavigating) return;
    this.focusTimer = setTimeout(() => this.syncFocus(editor), 150);
    if (this.focusTimer && this.focusTimer.unref) this.focusTimer.unref();
  }
  // Cursor moved into another change: show its card without redrawing the whole sidebar.
  syncFocus(editor) {
    if (this.inExplore() || this.tourNavigating) return;
    const cid = this.cursorCid(editor);
    if (!cid) return;
    // The guided position stays where it is, and only the change on screen counts as looked at.
    if (this.guide.active) return cid === this.shownCid() ? this.markSeen(cid) : undefined;
    if (cid === this.focusCid) return;
    this.guide.returnStack = []; // the cursor moved on by itself: "back" no longer leads anywhere sensible
    this.focusCid = cid;
    this.sidebar.postFocus(this.card(cid));
    this.markSeen(cid);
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
      if (pick === 'Review') {
        await vscode.commands.executeCommand('agentReview.sidebar.focus');
        if (this.changes.length < 2) await vscode.commands.executeCommand('agentReview.next'); // a batch starts at its briefing
      }
      if (pick === 'Accept all') await vscode.commands.executeCommand('agentReview.acceptAll');
    }, 2000);
  }
  decoration(uri) {
    if (uri.scheme !== 'file') return;
    const f = this.summaryByPath.get(uri.fsPath);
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
    const keys = hunkKeys(hs), own = this.explanations.size ? this.changesIn(doc.uri) : [];
    hs.forEach((h, i) => {
      const r = new Range(this.hunkRange(doc, h).start, this.hunkRange(doc, h).start);
      const key = keys[i];
      out.push(new vscode.CodeLens(r, { title: `$(check) Accept (${KEYS.accept})`, tooltip: 'Keep this change', command: 'agentReview.acceptChange', arguments: [doc.uri, key] }));
      out.push(new vscode.CodeLens(r, { title: `$(close) Reject (${KEYS.reject})`, tooltip: 'Undo this change in the file', command: 'agentReview.rejectChange', arguments: [doc.uri, key] }));
      out.push(new vscode.CodeLens(r, { title: '$(comment) Note', tooltip: 'Reject this change and leave a note for the agent', command: 'agentReview.rejectWithNote', arguments: [doc.uri, key] }));
      const c = this.explanations.size ? this.changeAt(own, key) : null, answer = c && this.answerFor(c), known = merits(answer);
      out.push(new vscode.CodeLens(r, { title: `$(sparkle) ${known ? headline(answer.sections[0].title) || 'Why?' : 'Why?'}`, tooltip: 'Show what this change does, with an interactive example and any enabled AI explanation.', command: 'agentReview.visualizeChange', arguments: [doc.uri, key] }));
      if (known) out.push(new vscode.CodeLens(r, { title: '$(book) Read here', tooltip: 'Read the explanation under this change', command: 'agentReview.readHere', arguments: [c.cid, atOf(c)] }));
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
      const keys = hunkKeys(hs), own = hs.length ? this.changesIn(doc.uri) : [];
      hs.forEach((h, i) => {
        const range = this.hunkRange(doc, h);
        const hRisks = risk.byHunk[i] || [];
        const md = this.hunkHover(doc.uri, h, hRisks, keys[i], own);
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
    this.paintPins(editor);
  }
  // Hover with real, clickable, coloured buttons for one change.
  hunkHover(uri, h, hRisks, key = hunkKey(h, [h]), own = this.changesIn(uri)) {
    if (typeof vscode.MarkdownString !== 'function') return undefined;
    const md = new vscode.MarkdownString();
    md.isTrusted = { enabledCommands: ['agentReview.acceptChange', 'agentReview.rejectChange', 'agentReview.rejectWithNote', 'agentReview.visualizeChange', 'agentReview.explainChange', 'agentReview.open'] };
    md.supportHtml = true;
    md.supportThemeIcons = true;
    const args = encodeURIComponent(JSON.stringify([uri, key]));
    const openArgs = encodeURIComponent(JSON.stringify([uri]));
    // The hover sanitizer keeps only "color:#hex;background-color:#hex;" styles.
    const button = (text, bg, cmd, a) => `[<span style="color:#ffffff;background-color:${bg};">&nbsp;&nbsp;${text}&nbsp;&nbsp;</span>](command:${cmd}?${a})`;
    md.appendMarkdown([
      button(`✓ Accept&nbsp;&nbsp;${KEYS.accept}`, '#1f883d', 'agentReview.acceptChange', args),
      button(`✗ Reject&nbsp;&nbsp;${KEYS.reject}`, '#cf222e', 'agentReview.rejectChange', args),
      `[$(comment) Reject with note](command:agentReview.rejectWithNote?${args})`,
      `[$(sparkle) Why?](command:agentReview.visualizeChange?${args})`,
      `[$(comment-discussion) Ask in chat](command:agentReview.explainChange?${args})`,
      `[$(diff) Inline diff](command:agentReview.open?${openArgs})`,
    ].join('&nbsp;&nbsp; '));
    md.appendMarkdown('\n\n');
    if (hRisks.length) md.appendMarkdown(`$(warning) **Check:** ${hRisks.map(x => `${x.level.toUpperCase()} (${x.label})`).join(', ')}\n\n`);
    const c = this.explanations.size || this.find(uri)?.f.journal?.entries.length ? this.changeAt(own, key) : null;
    if (c) {
      const why = this.whyOf(c), answer = this.answerFor(c);
      if (why) { md.appendMarkdown('**Why, from your agent**\n\n'); md.appendText(inert(why)); md.appendMarkdown('\n\n'); }
      if (merits(answer)) {
        for (const text of [answer.sections[0].title, answer.sections[0].text]) { md.appendText(inert(text)); md.appendMarkdown('\n\n'); }
      }
    }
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
    const side = doc && ed.document === doc ? 'modified'
      : ed.document.uri.scheme === SCHEME && ed.document.uri.fsPath === uri.fsPath && ed.document.uri.query !== 'empty' ? 'original'
      : null;
    if (!side) return { hasFocus: false, side: 'modified', line: 0, start: 0, end: 0, isEmpty: true, ed: null };
    const s = ed.selection;
    // A non-empty selection ending at column 0 stops before that line.
    const end = !s.isEmpty && s.end.character === 0 && s.end.line > s.start.line ? s.end.line - 1 : s.end.line;
    return { hasFocus: true, side, ed, line: s.active.line, start: s.start.line, end, isEmpty: s.isEmpty };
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
    if (this.inExplore() || this.tourNavigating) return;
    if (!editor || editor.viewColumn === undefined || !this.cfg('openInlineDiff', true)) return;
    const tab = this.activeTab(), doc = editor.document, m = this.find(doc.uri);
    if (!tab || !(tab.input instanceof vscode.TabInputText) || tab.input.uri.toString() !== doc.uri.toString()) return;
    if (!m || !m.tracker.has(m.rel) || doc.isDirty || tab.isPinned || this.plain.has(doc.uri.fsPath)) return;
    const sel = editor.selection.isEmpty && editor.selection.active.line === 0 ? undefined : editor.selection;
    await this.open(doc.uri, sel, { viewColumn: editor.viewColumn, preview: tab.isPreview, preserveFocus: !!this.guide.active });
    await vscode.window.tabGroups.close(tab, true).then(undefined, () => {});
  }
  // Once every change in a file is decided, go back to the normal editor.
  async leaveFinishedDiff(guided = this.guide.active) {
    if (this.inExplore() || this.tourNavigating) return;
    const d = this.activeDiff(), tab = this.activeTab();
    if (!d) return;
    const uri = this.activeUri(), m = this.find(uri);
    if (!m || m.tracker.has(m.rel)) return;
    const sel = vscode.window.activeTextEditor && vscode.window.activeTextEditor.selection;
    const exists = await fs.access(uri.fsPath).then(() => true, () => false);
    // During a guided review the sidebar keeps the keyboard, so its keys never land in the file.
    if (exists && d.modified.scheme === 'file') await vscode.window.showTextDocument(uri, { selection: sel, preview: tab.isPreview, preserveFocus: !!guided });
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
  // Cycles through the changes that carry a risk, worst first.
  async nextRisk() {
    const level = c => SEVERITY_ORDER[c.riskLevel || c.fileRisk] || 0;
    const risky = this.changes.filter(level).sort((a, b) => level(b) - level(a) || a.fileIndex - b.fileIndex || a.hunkIndex - b.hunkIndex);
    if (!risky.length) return vscode.window.setStatusBarMessage('No flagged risks in pending changes', 3000);
    const ed = vscode.window.activeTextEditor, here = this.shownCid() || (ed && this.cursorCid(ed));
    const c = risky[(risky.findIndex(x => x.cid === here) + 1) % risky.length], g = this.guide;
    if (g.active) {
      Object.assign(g, { cid: c.cid, view: null, done: false, returnStack: [] });
      return this.showGuided();
    }
    const r = c.ann.risks.find(x => x.line > 0) || c.ann.risks[0];
    await this.focusChange(c, r && r.line);
  }
  reveal(ed, line) {
    if (!ed) return;
    const safeLine = Math.max(0, Math.min(line, Math.max(0, (ed.document.lineCount || 1) - 1)));
    if (typeof vscode.Selection === 'function') ed.selection = new vscode.Selection(safeLine, 0, safeLine, 0);
    if (typeof ed.revealRange === 'function') ed.revealRange(new Range(safeLine, 0, safeLine, 0), vscode.TextEditorRevealType && vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  // After a decision, show the next change: in this file, then the next file.
  async advance(uri, line, act) {
    // A guided review or active Explore/tour decides where to go next itself.
    if (!this.cfg('autoNext', true) || this.inExplore() || (this.guide.active && this.deciding.size)) return act();
    // Only a diff of this very file is followed: a decision made from the sidebar on another file leaves the tab alone.
    const here = this.activeUri(), inReview = !!this.activeDiff() && !!here && here.fsPath === uri.fsPath, tab = this.activeTab();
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
      key = h && hunkKey(h, hs);
    }
    const m = doc && doc.isDirty ? await this.settle(uri) : this.find(uri);
    if (!m) return;
    const fMeta = this.summary.find(x => x.uri.fsPath === uri.fsPath);
    const one = key && fMeta && this.changes.find(c => c.fileId === fMeta.id && c.hunk.newStart === key.newStart);
    const risky = one ? one.riskLevel || (fMeta.changes === 1 && fMeta.riskLevel) : fMeta && fMeta.riskLevel;
    const riskCaught = action === 'reject' && risky ? 1 : 0;
    let done = 0;
    const own = this.changes.filter(c => c.fileId === fMeta?.id);
    const target = key ? findHunk(own.map(c => c.ann.key), key) : null;
    const covered = this.noted(key ? own.filter(c => c.ann.key === target) : own);
    await this.advance(uri, key ? key.newStart : 0, async () => {
      const r = await m.tracker.decide(action, [{ path: m.rel, key }], { batchId: this.nextBatchId(), riskCaught });
      done = r.count;
      if (r.count) this.record(action, covered);
      if (!r.count && !r.errors.length) vscode.window.showInformationMessage('That change has moved or is already gone. Check the file and try again.');
      await this.report(r);
    });
    return done;
  }
  async selection(action, uri) {
    uri = uri || this.activeUri();
    if (!uri) return;
    const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    const cur = this.editorCursor(uri, doc);
    if (!cur.hasFocus) return vscode.window.setStatusBarMessage('Select lines inside a change first', 3000);
    if (cur.isEmpty) return this.change(action, uri);
    const seen = cur.side === 'original' ? cur.ed.document.getText() : doc && doc.getText(); // before saving, which may move the lines on either side
    const dirty = doc && doc.isDirty;
    const m = dirty ? await this.settle(uri) : this.find(uri);
    if (!m) return;
    if (dirty) await this.refresh(); // saving may have moved the changes
    const own = this.noted(this.changes.filter(c => c.uri.fsPath === uri.fsPath));
    await this.advance(uri, cur.start, async () => {
      const r = await m.tracker.decide(action, [{ path: m.rel, selection: { start: cur.start, end: cur.end, side: cur.side, seen } }], {
        batchId: this.nextBatchId(),
        label: `${action === 'accept' ? 'Accepted' : 'Rejected'} selected lines in ${path.basename(uri.fsPath)}`,
      });
      if (!r.count && !r.errors.length) vscode.window.setStatusBarMessage('No pending agent changes inside that selection', 3000);
      if (r.count) {
        // A change counts only when nothing pending is left where it was, on the side this decision leaves unmoved.
        const [start, end] = action === 'accept' ? ['newStart', 'newEnd'] : ['oldStart', 'oldEnd'];
        const left = await m.tracker.hunks(m.rel);
        this.record(action, own.filter(({ c }) => !left.some(h => h[start] <= c.hunk[end] && c.hunk[start] <= h[end])));
      }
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
      const { h, hs } = await this.resolveCursorHunk(uri, doc);
      if (h) targetKey = hunkKey(h, hs);
    }
    const fMeta = this.summary.find(x => x.uri.fsPath === uri.fsPath);
    const found = targetKey && fMeta && findHunk(fMeta.hunks.map(h => h.key), targetKey);
    const hunk = found && fMeta.hunks.find(h => h.key === found);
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

    // The change may have been edited or decided while the note was typed: then nothing was rejected, so there is no note to keep.
    if (targetKey) { if (!await this.change('reject', uri, targetKey)) return; }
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

  // ---- The briefing: what a whole batch does, on one card ----
  // Plain data for the card, or null when a single change can speak for itself.
  briefing() {
    if (this.changes.length < 2) return null;
    const key = BRIEF.batchKey(this.changes), b = this.brief;
    if (this.localBrief?.key !== key) this.localBrief = { key, payload: BRIEF.localBriefing(this.changes) };
    // An answer stays while its changes are decided one by one; its steps are ticked off instead.
    const told = b?.status === 'ready' && this.changes.some(c => b.cids.has(c.cid)), { title, flows, rest, peek } = told ? b.payload : this.localBrief.payload;
    const live = cids => cids.filter(cid => this.byCid.has(cid));
    // What became of a step with nothing left to decide. An edited change is a new change, not a decided one.
    const fate = cids => {
      if (!cids.length || live(cids).length) return '';
      const how = cids.map(cid => this.verdicts.get(cid));
      return how.includes('reject') ? 'rejected' : how.every(v => v === 'accept') ? 'accepted' : 'edited since';
    };
    const shown = new Set(flows.flatMap(f => f.steps.flatMap(s => s.cids))), other = this.changes.filter(c => !shown.has(c.cid) && (!told || b.cids.has(c.cid)));
    const place = c => ({ cid: c.cid, at: atOf(c), where: `${path.basename(c.path)}:${c.ann.lineStart + 1}`, symbol: c.symbol, level: c.riskLevel, seen: this.seen.has(c.cid) });
    const places = cids => ({ count: cids.length, places: cids.slice(0, 8).map(cid => place(this.byCid.get(cid))) });
    const run = this.testRun;
    return {
      key, told, title, total: this.changes.length,
      flows: flows.map(f => ({
        name: f.name, count: new Set(live(f.steps.flatMap(s => s.cids))).size,
        steps: f.steps.map(({ cids, ...s }) => ({ ...s, ...places(live(cids)), done: fate(cids) })),
      })),
      rest: { text: rest, ...places(other.filter(c => !told || b.named.has(c.cid)).map(c => c.cid)) },
      unseen: places(told ? other.filter(c => !b.named.has(c.cid)).map(c => c.cid) : []), // the model's words must not cover these
      peek: BRIEF.peeks(peek, this.changes).filter(p => this.byCid.has(p.cid)).map(p => ({ ...place(this.byCid.get(p.cid)), say: p.say })),
      fresh: told ? this.changes.filter(c => !b.cids.has(c.cid)).length : 0,
      loading: !!this.briefJob,
      ...(told ? { provider: b.provider, fallbackFrom: b.fallbackFrom, read: b.read, of: b.cids.size } : {}),
      ...(!this.briefJob && b && b.status !== 'ready' ? { status: b.status, message: b.message, offer: b.provider, available: b.available } : {}),
      tests: this.testCommand && { command: this.testCommand.command, runs: this.testCommand.runs, status: run?.status || '',
        old: !!run && (run.changed || this.changes.some(c => !run.cids.has(c.cid)) || [...run.cids].some(cid => !this.byCid.has(cid) && this.verdicts.get(cid) !== 'accept')) },
    };
  }
  // Asks for a briefing once the agent has gone quiet and enough is new. The sidebar calls this whenever it draws.
  // Never twice about the same changes: a failure waits for the reader or for new changes.
  scheduleBriefing() {
    clearTimeout(this.briefTimer);
    if (this.changes.length < 2 || this.inExplore() || !this.sidebar.view?.visible || !this.cfg('explain.automatic', true)) return;
    const covered = this.briefJob?.cids || this.brief?.tried || this.brief?.cids;
    if (covered && this.changes.filter(c => !covered.has(c.cid)).length * 4 < covered.size) return; // a small addition is counted on the card and left to the reader
    const last = Math.max(0, ...[...this.folders.values()].map(f => f.tracker.lastActivity || 0));
    this.briefTimer = setTimeout(() => this.requestBriefing().catch(e => this.log(e)), Math.max(600, last + this.briefSettle - Date.now()));
    this.briefTimer.unref?.();
  }
  async requestBriefing(interactive = false) {
    clearTimeout(this.briefTimer);
    if (this.changes.length < 2) return;
    this.briefJob?.ac.abort();
    const { ids, named, read, data } = BRIEF.briefingInput(this.changes), asked = new Map(this.byCid);
    const job = this.briefJob = { ac: new AbortController(), cids: new Set(asked.keys()) };
    this.sidebar.update();
    const result = ids.size
      ? await explain(vscode, this.context, this.explanationConfig(), { mode: 'feature', question: 'What does this batch of changes do?', evidence: [] }, job.ac.signal, interactive, {
        deep: true, timeoutMs: 120_000, round: { instructions: BRIEF.INSTRUCTIONS, validate: raw => BRIEF.readBriefing(raw, ids, asked), data, repair: true },
      })
      : { status: 'local', message: 'These changes are in files that are never sent.' };
    if (this.briefJob !== job) return;
    this.briefJob = null;
    // Better the last good answer with new changes counted on it than an error in its place.
    if (result.status !== 'ready' && this.brief?.status === 'ready' && this.changes.some(c => this.brief.cids.has(c.cid))) {
      this.brief.tried = job.cids;
      vscode.window.setStatusBarMessage(`Vetted: ${result.message || 'the briefing was not updated'}`, 6000);
    } else this.brief = { ...result, cids: job.cids, named, read };
    this.sidebar.update();
  }
  dropBriefing() {
    clearTimeout(this.briefTimer);
    this.briefJob?.ac.abort();
    this.briefJob = this.brief = null;
  }
  async lookForTests() {
    const count = new Map();
    for (const c of this.changes) count.set(c.root, (count.get(c.root) || 0) + 1);
    const [root] = [...count].sort((a, b) => b[1] - a[1])[0];
    this.testCommand = await findTestCommand(root, String(this.cfg('testCommand', '') || ''));
  }
  // Only ever on a click: the command and what it runs are the project's own, and the agent may have written them.
  async runTests() {
    if (!this.testCommand || this.testRun?.status === 'running') return;
    if (!vscode.workspace.isTrusted) return vscode.window.setStatusBarMessage('Trust this workspace to run its tests', 4000);
    const run = this.testRun = { status: 'running', cids: new Set(this.byCid.keys()), changed: false };
    this.sidebar.update();
    try {
      const code = await runTests(vscode, this.testCommand);
      run.status = code === undefined ? 'stopped' : code === 0 ? 'passed' : 'failed';
    } catch (e) { run.status = 'stopped'; this.fail(e); } // the button has to come back
    this.sidebar.update();
  }

  // ---- "Why?" explanations ----
  explainContext(t) {
    const h = t.hunk, f = t.fMeta, text = f.text || '';
    const n = Math.max(0, Number(this.cfg('explain.contextLines', 5)) || 0);
    // A pure deletion sits between lines: keep the line after it as context.
    return h.key.newText ? contextAround(text, h.lineStart, h.lineEnd, n) : contextAround(text, h.lineStart, h.lineStart - 1, n);
  }
  explainPrompt(t) {
    const h = t.hunk, f = t.fMeta, ctx = this.explainContext(t);
    return buildExplainPrompt({
      instructions: this.cfg('explain.prompt', ''),
      path: f.path, symbol: h.symbol, lineStart: h.lineStart, lineEnd: h.lineEnd,
      kind: f.kind === 'created' ? 'created' : 'modified',
      oldText: h.key.oldText, newText: h.key.newText, before: ctx.before, after: ctx.after,
      riskLabels: (h.risks || []).map(x => x.label),
      commit: f.committed ? `${f.committed.hash} ${f.committed.subject || ''}`.trim() : null,
      otherFiles: this.summary.map(x => x.path).filter(p => p !== f.path).slice(0, 15),
    });
  }
  async explainChange(uri, key) {
    const t = await this.targetHunk(uri, key);
    if (!t) return vscode.window.setStatusBarMessage('No agent change here to explain', 3000);
    if (t.fMeta && t.fMeta.kind === 'deleted') return vscode.window.setStatusBarMessage('Why? works on added or changed lines', 3000);
    if (!t.hunk) return vscode.window.setStatusBarMessage('Put the cursor on a change first', 3000);
    const prompt = this.explainPrompt(t);
    try {
      const cmds = typeof vscode.commands.getCommands === 'function' ? await vscode.commands.getCommands(true) : null;
      if (!cmds || cmds.includes('workbench.action.chat.open')) {
        await vscode.commands.executeCommand('workbench.action.chat.open', { query: prompt, isPartialQuery: true });
        return prompt;
      }
    } catch { /* fall through to clipboard */ }
    await vscode.env.clipboard.writeText(prompt);
    vscode.window.setStatusBarMessage("Why? prompt copied — paste it into your agent's chat", 5000);
    return prompt;
  }
  // ---- "Why?" as a local picture ----
  // Which of these changes? One is itself; several are asked about, and a cancel is nothing.
  async pickChange(list) {
    if (list.length < 2) return list[0];
    const items = list.map(c => ({ label: c.symbol || 'Change', description: titleOf('', c.hunk, c.kind, categorize(c.path)), detail: c.ann.preview, c }));
    const pick = await vscode.window.showQuickPick(items, { title: 'Which change?' });
    return pick && pick.c;
  }
  // By id and where the card or row saw it: a change that moved or was taken over by an identical one is refused.
  async visualizeChange(cid, at) {
    const c = cid && await this.resolveChange(cid);
    if (!c) return;
    if (at !== undefined && atOf(c) !== at) return this.refuse();
    return this.visualize(c);
  }
  // The command from a CodeLens, hover or menu: the change under the key or cursor, else one of the file's own.
  async visualizeAt(uri, key) {
    const t = await this.targetHunk(uri, key), own = t && t.fMeta ? this.changes.filter(c => c.fileId === t.fMeta.id) : [];
    if (!own.length) return vscode.window.setStatusBarMessage('No agent change here to show', 3000);
    const c = (t.hunk && own.find(x => x.cid === t.hunk.cid)) || await this.pickChange(own);
    if (c) return this.visualizeChange(c.cid, atOf(c));
  }
  async visualizeFile(id) {
    await this.flushAll(); await this.refresh();
    const c = await this.pickChange(this.changes.filter(x => x.fileId === id));
    if (c) return this.visualizeChange(c.cid, atOf(c));
  }
  // Open the change without taking the keyboard, put its card up and move the reader to the picture.
  // In a guided review it is shown like a related change: Back returns, and the order and decisions stay as they are.
  async visualize(c) {
    const g = this.guide;
    if (g.active && g.done) this.guideExit(); // a finished walk has no card to put it in
    await vscode.commands.executeCommand('agentReview.sidebar.focus');
    if (g.active) {
      const here = this.shownCid();
      if (c.cid === here) await this.showGuided(); else await this.openRelated(c.cid, here);
    } else {
      await this.openAt(c);
      this.showUpdated = null; this.focusCid = c.cid;
      this.markSeen(c.cid);
    }
    this.sidebar.reveal(c.cid);
  }
  async showSource(cid, at, side) {
    if (side !== 'old' && side !== 'new') return;
    const c = await this.resolveChange(cid);
    if (!c) return;
    if (at !== undefined && atOf(c) !== at) return this.refuse();
    const line = describeChange({ kind: c.kind, hunk: c.hunk, analysis: c.analysis }).lines[side === 'old' ? 'before' : 'after'];
    if (line == null) return;
    // The file itself or its accepted copy, not the diff: "Show exact diff" is the other button. The file is marked plain so the inline diff does not take it back.
    if (side === 'new') this.plain.add(c.uri.fsPath);
    await vscode.window.showTextDocument(side === 'new' ? c.uri : this.baseUri(c.uri), { selection: new Range(line - 1, 0, line - 1, 0), preserveFocus: true, preview: true });
  }
  files(action, list, opts) { return this.exclusive(() => this.applyFiles(action, list, opts)); }
  async applyFiles(action, list, opts = {}) {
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
      const paths = new Set(targets.map(x => x.path));
      const covered = this.noted(this.changes.filter(c => paths.has(c.path) && this.find(c.uri)?.tracker === t));
      const r = await t.decide(action, targets, { batchId, label: opts.label, riskCaught });
      this.record(action, covered.filter(x => !t.has(x.c.path)));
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
  // key: the batch the reader was looking at. When something else came in, nothing is decided and the card shows it first.
  async all(action, key) {
    await this.flushAll();
    await this.refresh();
    const list = [...this.summary];
    if (!list.length) return;
    if (key !== undefined && key !== BRIEF.batchKey(this.changes)) return vscode.window.setStatusBarMessage('The changes were just updated. Take another look, then accept.', 6000);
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
    if (r.count && this.reading) this.pauseReading();
    if (r.errors.length) vscode.window.showWarningMessage(`Vetted: ${r.errors.slice(0, 3).join(' ')}`);
    await this.refresh();
  }
  undo(batchId) { return this.replay(() => this.undoBatch(batchId)); }
  async undoBatch(batchId) {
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
    this.envChanged({ kind: 'undo' });
  }
  redo(batchId) { return this.replay(() => this.redoBatch(batchId)); }
  // What an undo or redo brings back belongs to the review just done, not to a new one.
  replay(run) {
    return this.exclusive(() => {
      this.replaying = true;
      return run().finally(() => { this.replaying = false; });
    });
  }
  async redoBatch(batchId) {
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
    this.envChanged({ kind: 'redo' });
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
  // ---- what was understood ----
  whyOf(c) { return whyFor(this.folders.get(c.root)?.journal?.entries || [], c); }
  explanationKey(c, cfg = this.explanationConfig()) { return [c.cid, atOf(c), cfg.cacheKey].join('|'); }
  // Only what is already cached: nothing here ever asks a provider.
  answerFor(c) {
    const answer = this.explanations.size ? this.explanations.get(this.explanationKey(c)) : null;
    return answer?.status === 'ready' ? answer : null;
  }
  changesIn(uri) { return this.changes.filter(c => c.uri.fsPath === uri.fsPath && !c.whole); }
  // The pending change behind a hunk as an editor sees it.
  // own is changesIn(uri) and key the hunk's key, both made once per document.
  changeAt(own, key) {
    const found = findHunk(own.map(c => c.ann.key), key);
    return own.find(c => c.ann.key === found);
  }
  // Noted before a decision, while the changes and their answers are still here.
  noted(changes) {
    return changes.map(c => ({ c, answer: this.lastAnswer(c.cid), seen: this.seen.has(c.cid) || this.read.has(c.cid) }));
  }
  // An earlier decision moves the lines. The old text is not shown again, but what was answered on it still counts.
  lastAnswer(cid) {
    const own = [...this.explanations.values()].filter(a => a.cid === cid && a.status === 'ready');
    return own.findLast(a => this.picks.has(a)) || own.at(-1);
  }
  // Every accept and reject ends here, whatever started it.
  record(action, list) {
    for (const { c } of list) this.verdicts.set(c.cid, action);
    if (action === 'accept') return this.accepted(list);
    const dropped = new Set();
    for (const { c } of list) {
      this.session.unread.delete(c.cid);
      dropped.add(this.recorded.get(c.cid));
    }
    if (this.learning.some(e => dropped.has(e.id))) this.saveLearning(this.learning.filter(e => !dropped.has(e.id)));
  }
  accepted(list) {
    const before = this.learning;
    for (const { c, answer, seen } of list) {
      if (!seen) { this.session.unread.add(c.cid); continue; }
      this.session.unread.delete(c.cid);
      this.read.add(c.cid); // an undo brings the same change back
      if (answer?.requiresExplanation !== true || !answer.quiz?.length) continue;
      const { id, list: next } = learn(this.learning, { root: c.root, path: c.path, title: answer.sections[0].title, quiz: answer.quiz, right: this.picks.get(answer) || new Map() }, Date.now());
      this.session.learned.add(id);
      this.recorded.set(c.cid, id);
      this.learning = next;
    }
    if (this.learning !== before) this.saveLearning(this.learning);
  }
  saveLearning(list) {
    this.learning = list;
    this.context.workspaceState?.update(LEARNING_KEY, list);
  }
  // Forgets the given projects, and any that are no longer tracked.
  forgetLearning(roots) { this.saveLearning(this.learning.filter(e => this.folders.has(e.root) && !roots.includes(e.root))); }
  // The host grades: the page only says what was picked, and for which position of the change.
  gradePick({ cid, at, index, pick }) {
    const c = this.byCid.get(cid);
    if (!c || atOf(c) !== at) return;
    const answer = this.answerFor(c), question = answer?.quiz?.[index];
    if (!question) return;
    const picks = this.picks.get(answer) || new Map();
    this.picks.set(answer, picks.set(index, picks.get(index) || pick === question.correct));
    this.read.add(cid);
  }
  rematch(id, pick) {
    this.saveLearning(rematch(recent(this.learning, Date.now()), id, pick));
    this.sidebar.update();
  }
  async openLearned(id) {
    const entry = this.learning.find(e => e.id === id);
    if (!entry) return;
    const file = path.join(entry.root, entry.path);
    if (!await this.exists(file)) return vscode.window.setStatusBarMessage(`${entry.path} is no longer on disk`, 3000);
    await vscode.window.showTextDocument(Uri.file(file));
  }
  async copyWhyInstructions() {
    await vscode.env.clipboard.writeText(WHY_INSTRUCTIONS);
    vscode.window.setStatusBarMessage('Copied. Paste it into your agent\'s instructions.', 4000);
  }

  // ---- reading beside the code ----
  comments() {
    if (!this.tourComments) {
      this.tourComments = vscode.comments.createCommentController('vetted.walkthrough', 'Vetted walkthrough');
      this.context.subscriptions.push(this.tourComments);
    }
    return this.tourComments;
  }
  // reveal: asked from the sidebar, where the change may be scrolled out of sight.
  async readHere(cid, at, reveal) {
    const c = this.byCid.get(cid);
    if (!c || atOf(c) !== at) return this.refuse();
    this.closeReading();
    this.reading = { cid, at };
    if (reveal || !vscode.window.visibleTextEditors.some(e => e.document.uri.fsPath === c.uri.fsPath)) await this.openAt(c);
    if (this.reading?.cid !== cid) return; // decided, edited or closed while it opened
    this.showReading();
    if (!this.readingThread) vscode.window.setStatusBarMessage(this.answerFor(c) ? 'This change needs no explanation' : 'It opens here when the explanation is ready', 3000);
  }
  // Reading moves with the reader once started.
  follow(cid) {
    if (!this.reading || cid === this.reading.cid) return;
    this.reading = { cid, at: atOf(this.byCid.get(cid)), followed: true };
    this.showReading();
  }
  showReading() {
    this.readingThread?.dispose();
    this.readingThread = null;
    const c = this.byCid.get(this.reading.cid), answer = this.answerFor(c), why = this.whyOf(c);
    if (this.reading.followed && !answer) return; // it may turn out to be minor
    // A minor change is passed over; asked for by name, its reason can still be read.
    if (answer?.requiresExplanation === false && this.reading.followed) return this.pauseReading();
    if (answer?.requiresExplanation === false && !why) return this.closeReading();
    const sections = merits(answer) ? answer.sections : [];
    if (!vscode.comments || (!why && !sections.length)) return; // waits for the answer
    const steps = sections.length && answer.steps?.length ? answer.steps.map((s, i) => `${i + 1}. ${s}`).join('\n') : '';
    // Command links cannot hold parentheses, and the key carries code.
    const args = encodeURIComponent(JSON.stringify([c.uri, c.ann.key])).replace(/\(/g, '%28').replace(/\)/g, '%29');
    const controls = new vscode.MarkdownString(`[$(sparkle) Quiz in sidebar](command:agentReview.visualizeChange?${args})  |  [$(close) Close](command:agentReview.closeReading)`, true);
    controls.isTrusted = { enabledCommands: ['agentReview.visualizeChange', 'agentReview.closeReading'] };
    // String bodies are shown as plain text: journal and model words are never markdown here.
    const comment = (name, body) => ({ body, mode: vscode.CommentMode.Preview, author: { name } });
    const deleted = c.kind === 'deleted', line = Math.max(0, deleted ? c.hunk.oldEnd - 1 : c.ann.lineEnd);
    const thread = this.readingThread = this.comments().createCommentThread(deleted ? this.baseUri(c.uri) : c.uri, new Range(line, 0, line, 0), [
      ...(why ? [comment('Why, from your agent', why)] : []),
      ...sections.map(s => comment(noIcons(s.title), s.text)),
      ...(steps ? [comment('Step through it', steps)] : []),
      comment('Vetted', controls),
    ]);
    thread.label = `Reading ${c.label}`;
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
  }
  // The thread goes, the habit stays: the next change shown opens its own.
  pauseReading() {
    this.closeReading();
    this.reading = { followed: true };
  }
  closeReading() {
    this.reading = null;
    this.readingThread?.dispose();
    this.readingThread = null;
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
  // ---- guided review ----
  // Moving through changes from the sidebar leaves the keyboard there: its keys would otherwise type into the file.
  async openAt(c, line = c.ann.lineStart) {
    await this.open(c.uri, c.kind === 'deleted' ? undefined : new Range(line, 0, line, 0), { preserveFocus: true });
  }
  // Show a change the user picked outside the guided walk: open it and put its card up.
  async focusChange(c, line) {
    await this.openAt(c, line);
    if (this.guide.active) return this.markSeen(c.cid);
    this.showUpdated = null;
    this.focusCid = c.cid;
    this.sidebar.postFocus(this.card(c.cid));
    this.markSeen(c.cid);
  }
  // Show the guided change (or the related one opened from it) and move the editor there.
  async showGuided() {
    const cid = this.shownCid(), c = this.byCid.get(cid);
    this.showUpdated = c && this.updated.has(cid) ? cid : null; // the card says UPDATED this once, though the list now says SEEN
    if (c) await this.openAt(c);
    if (c) this.markSeen(cid);
    this.sidebar.update();
  }
  // fileIds limits the review to those files.
  async walkthrough(fileIds) {
    await this.flushAll();
    await this.refresh();
    if (!this.changes.length) return vscode.window.setStatusBarMessage('No agent changes to walk through', 3000);
    const g = this.guide;
    if (fileIds) {
      const only = new Set(fileIds), order = guidedOrder(this.changes.filter(c => only.has(c.fileId)));
      if (!order.length) return;
      this.guide = { ...freshGuide(), active: true, order, cid: order[0], only };
    } else if (g.done || !g.order.length) { const order = guidedOrder(this.changes); this.guide = { ...freshGuide(), active: true, order, cid: order[0] }; }
    else g.active = true; // a review that was hidden carries on where it was
    await vscode.commands.executeCommand('agentReview.sidebar.focus');
    await this.showGuided();
  }
  async guideStep(step) {
    const g = this.guide;
    if (!g.active) return;
    g.returnStack = []; g.view = null;
    if (g.done) { if (step < 0) g.done = false; }
    else {
      const i = g.order.indexOf(g.cid) + step;
      if (i >= g.order.length) g.done = true; else g.cid = g.order[Math.max(0, i)];
    }
    await this.showGuided();
  }
  // Hides the guided card. Unless it was finished, the order and position are kept for "Resume guided review".
  guideExit() {
    const g = this.guide;
    this.closeReading();
    this.showUpdated = null;
    if (g.done) this.guide = freshGuide();
    else Object.assign(g, { active: false, view: null, returnStack: [] });
    this.sidebar.update();
  }
  // Defer one change: guided review moves it to the end and goes on.
  async deferChange(cid, at) {
    const g = this.guide, c = this.peek(cid);
    if (!c) return;
    if (at !== undefined && atOf(c) !== at) return this.refuse();
    this.deferredCids.add(cid);
    if (g.order.length) {
      const i = g.order.indexOf(cid), rest = g.order.filter(x => x !== cid);
      g.order = [...rest, cid]; g.view = null;
      if (g.cid === cid) { if (rest[i] === undefined) g.done = true; else g.cid = rest[i]; }
    }
    await this.refresh();
    if (g.active) await this.showGuided();
  }
  async openRelated(cid, from) {
    const c = this.peek(cid), g = this.guide;
    if (!c) return;
    if (from && from !== cid && this.byCid.has(from) && g.returnStack.at(-1) !== from) {
      g.returnStack.push(from);
      if (g.returnStack.length > 20) g.returnStack.shift();
    }
    if (!g.active) return this.focusChange(c);
    g.view = cid;
    await this.showGuided();
  }
  async back() {
    const g = this.guide, c = this.byCid.get(g.returnStack.pop());
    if (!c) return this.sidebar.update();
    if (!g.active) return this.focusChange(c);
    g.view = c.cid === g.cid ? null : c.cid;
    await this.showGuided();
  }
  toggleCheck(cid, key) {
    if (!this.byCid.has(cid)) return;
    const k = `${cid}|${key}`;
    if (!this.checked.delete(k)) this.checked.add(k);
    this.sidebar.postFocus(this.card(cid));
  }
  // The change a card or row points at, as of now. A stale id decides nothing: it is
  // refused and the sidebar shows the latest.
  async resolveChange(cid) {
    await this.flushAll();
    await this.refresh();
    const c = this.byCid.get(cid);
    if (!c) await this.refuse();
    return c;
  }
  async refuse() {
    vscode.window.setStatusBarMessage(STALE, 4000);
    if (this.guide.active) await this.showGuided(); else this.sidebar.update();
  }
  peek(cid) {
    const c = this.byCid.get(cid);
    if (!c) vscode.window.setStatusBarMessage(STALE, 4000);
    return c;
  }
  // Accept, reject or reject-with-note one change by id.
  // `at` is where the card or row saw the change; if the id now belongs to another identical change, nothing is decided.
  // Reconcile resets what was known about an id when an identical change takes it over.
  async decide(action, cid, note, at) {
    if (this.deciding.has(cid)) return; // a second press while the first is still being decided
    this.deciding.add(cid);
    try {
      const c = await this.resolveChange(cid);
      if (!c) return;
      if (at !== undefined && atOf(c) !== at) return await this.refuse();
      if (c.whole) { if (note) await this.rejectWithNote(c.uri); else await this.file(action, c.uri); } // no hunks: the file is the change
      else if (note) await this.rejectWithNote(c.uri, c.ann.key); else await this.change(action, c.uri, c.ann.key);
      if (this.guide.active) await this.showGuided();
    } finally { this.deciding.delete(cid); }
  }
  async copySummary() {
    const notes = [];
    for (const f of this.folders.values()) notes.push(...f.tracker.notes);
    notes.sort((a, b) => a.time - b.time);
    const st = this.buildStats(), s = this.session;
    const md = reviewMarkdown({ filesReviewed: s.files.size, accepted: st.accepted, rejected: st.rejected, notes, flaggedInspected: s.flagged.size, openChecks: s.openChecks, testFilesChanged: [...s.testFiles] });
    await vscode.env.clipboard.writeText(md);
    vscode.window.showInformationMessage('Copied review summary');
    return md;
  }
  async reviewChecks() {
    const list = this.session.openChecks;
    if (!list.length) return vscode.window.setStatusBarMessage('No suggested checks left open', 3000);
    const pick = await vscode.window.showQuickPick(list.map(c => ({ label: c.text, description: `${c.path}:${c.line + 1}`, c })), { title: 'Suggested checks still open' });
    if (!pick) return;
    if (!await this.exists(pick.c.file)) {
      list.splice(list.indexOf(pick.c), 1); // nothing left to look at
      this.sidebar.update();
      return vscode.window.setStatusBarMessage(`${pick.c.path} is no longer on disk`, 3000);
    }
    await vscode.window.showTextDocument(Uri.file(pick.c.file), { selection: new Range(pick.c.line, 0, pick.c.line, 0) });
    // Opening it is not checking it: the check closes only when the reviewer says so.
    if (await vscode.window.showInformationMessage(pick.c.text, 'Mark checked') !== 'Mark checked') return;
    const i = list.indexOf(pick.c);
    if (i >= 0) list.splice(i, 1);
    this.sidebar.update();
  }
  async moreActions() {
    const Sep = vscode.QuickPickItemKind.Separator;
    const items = [
      { label: '$(history) Undo last accept or reject', run: () => this.undo() },
      { label: '$(redo) Redo last undo', run: () => this.redo() },
      { label: '$(copy) Copy rejection feedback for agent', run: () => this.copyFeedback() },
      { label: '$(markdown) Copy review summary', run: () => this.copySummary() },
      { label: '$(files) Show all files in one view', run: () => this.allInOne() },
      { label: '$(split-horizontal) Toggle inline / side-by-side diff', run: () => this.toggleSideBySide() },
      { label: `$(text-size) Text size (${this.fontSize()} px)…`, run: () => this.pickFontSize() },
      { label: '$(database) Manage review storage…', run: () => this.manageStorage() },
      { label: 'Bulk', kind: Sep },
      { label: '$(check-all) Accept all…', run: () => this.all('accept') },
      { label: '$(warning) Reject all…', run: () => this.all('reject') },
      { label: '$(warning) Reset review history…', run: () => this.resetHistory() },
    ];
    const pick = await vscode.window.showQuickPick(items, { title: 'More actions' });
    if (pick) await pick.run();
  }
  async allInOne() {
    const list = this.summary.slice(0, 100).map(f => [f.uri,
      f.kind === 'created' ? this.baseUri(f.uri).with({ query: 'empty' }) : this.baseUri(f.uri),
      f.kind === 'deleted' ? this.baseUri(f.uri).with({ query: 'empty' }) : f.uri]);
    if (list.length) await vscode.commands.executeCommand('vscode.changes', 'Agent changes', list);
  }
  buildStats() { return buildStats(this.folders); }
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
    const history = buildHistory(this.folders);
    const redoBatches = [];
    for (const f of this.folders.values()) redoBatches.push(...f.tracker.redoStack);
    redoBatches.sort((a, b) => b.time - a.time);
    const stats = this.buildStats();
    const s = this.session;
    const recap = !this.summary.length && !this.recapDismissed && (stats.accepted + stats.rejected > 0)
      ? {
        filesReviewed: s.files.size, accepted: stats.accepted, rejected: stats.rejected, notesCount: notes.length,
        flaggedInspected: s.flagged.size, openChecks: s.openChecks.length, testFilesChanged: s.testFiles.size,
        addedKept: stats.addedKept, addedReverted: stats.addedReverted, risksCaught: stats.risksCaught,
        learned: this.learning.filter(e => s.learned.has(e.id)).map(({ title, path, got }) => ({ title, path, got })), unread: s.unread.size,
      }
      : null;
    const g = this.guide, shown = this.shownCid();

    return {
      decided: this.decided || 0,
      total: this.total || 0,
      totals: { files: this.summary.length, changes: this.summary.reduce((n, f) => n + f.changes, 0), added: this.summary.reduce((n, f) => n + f.added, 0), removed: this.summary.reduce((n, f) => n + f.removed, 0) },
      overview: this.overviewData || null,
      guide: { active: g.active, index: Math.max(0, g.order.indexOf(g.cid)), total: g.active ? g.order.length : this.changes.length, cid: g.active ? g.cid : null, done: g.active && g.done, resume: !g.active && g.order.length > 0 },
      card: shown ? this.card(shown) : null,
      brief: this.briefing(),
      autoCleanup: !!this.cfg('autoCleanup', true),
      stats,
      writing: this.writing,
      recap,
      learning: learningState(this.learning, Date.now()),
      tracking: this.folders.size > 0,
      notices: notices.slice(0, 50),
      ignored,
      notes: notes.slice(0, 30),
      canUndo: history.length > 0,
      canRedo: redoBatches.length > 0,
      lastUndoLabel: history[0] ? history[0].label : '',
      lastRedoLabel: redoBatches[0] ? redoBatches[0].label : '',
      history,
      groups: projectGroups(this.groups || [], this.byCid, active?.fsPath, this.seen, this.updated),
    };
  }
  // The only things the sidebar may ask for.
  async act(msg) {
    const f = this.summary.find(x => x.id === msg.id);
    // Hunk rows and cards name a change by id; only the old keyboard path sends an index.
    const cid = msg.cid || (f && f.hunks[msg.index] && f.hunks[msg.index].cid);
    switch (msg.type) {
      case 'open': return f && this.open(f.uri);
      case 'openHunk': case 'openChange': { const c = cid && this.peek(cid); return c && this.focusChange(c); }
      case 'changeAccept': this.read.add(cid); // pressed on the card itself
      case 'acceptHunk': return cid && this.decide('accept', cid, false, msg.at);
      case 'quiz': return this.gradePick(msg);
      case 'rematch': return this.rematch(msg.id, msg.pick);
      case 'openLearned': return this.openLearned(msg.id);
      case 'readHere': return this.readHere(msg.cid, msg.at, true);
      case 'copyWhyInstructions': return this.copyWhyInstructions();
      case 'rejectHunk': case 'changeReject': return cid && this.decide('reject', cid, false, msg.at);
      case 'rejectHunkNote': case 'changeNote': return cid && this.decide('reject', cid, true, msg.at);
      case 'visualizeChange': return this.visualizeChange(msg.cid, msg.at);
      case 'visualizeFile': return this.visualizeFile(msg.id);
      case 'showSource': return this.showSource(msg.cid, msg.at, msg.side);
      case 'explainHunk': case 'changeExplain': {
        const c = cid && this.peek(cid);
        if (!c) return;
        await this.openAt(c);
        return this.explainChange(c.uri, c.ann.key);
      }
      case 'changeDefer': return this.deferChange(msg.cid, msg.at);
      case 'openRelated': return this.openRelated(msg.cid, msg.from);
      case 'back': return this.back();
      case 'toggleCheck': return this.toggleCheck(msg.cid, msg.key);
      case 'guidedStart': return this.walkthrough();
      case 'guidedNext': return this.guideStep(1);
      case 'guidedPrev': return this.guideStep(-1);
      case 'guidedExit': return this.guideExit();
      case 'moreActions': return this.moreActions();
      case 'copySummary': return this.copySummary();
      case 'reviewChecks': return this.reviewChecks();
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
      case 'acceptAll': return this.all('accept', msg.key);
      case 'brief': return this.requestBriefing(true);
      case 'runTests': return this.runTests();
      case 'showTests': return vscode.commands.executeCommand('workbench.action.terminal.focus');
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
      case 'reviewSelected': return this.walkthrough(msg.ids ?? []);
      case 'deferSelected': {
        for (const id of msg.ids ?? []) { const x = this.summary.find(s => s.id === id); if (x) await this.defer(x.uri, true); }
        return;
      }
      case 'dismiss': return this.dismiss();
      case 'manageStorage': return this.manageStorage();
      case 'clearHistory': return this.clearHistory();
      case 'cleanUnused': return this.cleanUnused();
    }
  }
  // One place for environment changes: abort a tour in flight and post the stale state once. A story, being written or told, outlives an edit.
  envChanged(change) {
    if (!this.wt) return false;
    const story = this.wt.view?.story || (this.genAbort && this.draftRequest?.format === 'story');
    if (story && !['trustLost', 'rootRemoved', 'denied'].includes(change.kind)) return false;
    const wasStale = this.wt.status === 'stale';
    if (!this.wt.onEnvironmentChange(change)) return false;
    if (this.genAbort) { this.genAbort.abort(); this.genAbort = null; }
    if (!wasStale) this.sidebar.postWalkthrough(this.wt.project());
    return true;
  }
  // ---- Explore & walkthrough session (T2) ----
  saveReviewOrigin(extra = {}) {
    const g = this.guide;
    this.wt.saveOrigin({
      guide: { active: g.active, order: g.order, cid: g.cid, view: g.view, done: g.done, returnStack: g.returnStack, only: g.only },
      focusCid: this.focusCid,
      filters: extra.filters || null,
      expanded: extra.expanded || [],
      scrollAnchor: extra.scrollAnchor || 0,
      controlId: extra.controlId || null,
    });
  }
  enterExplore(opts = {}) {
    if (opts.fresh) {
      this.clearTour();
      this.player?.dispose();
      this.player = null;
      this.searchId = null;
      this.genAbort?.abort();
      this.genAbort = null;
      this.draftRequest = null;
      this.lastAsked = null;
    }
    this.cancelExplanation();
    this.closeReading();
    clearTimeout(this.focusTimer);
    if (!this.inExplore()) this.saveReviewOrigin(opts.origin);
    this.paneMode = 'explore';
    this.wt.roots = new Set([...this.folders.keys()].map(canonicalRoot));
    const proj = opts.fresh
      ? this.wt.start({ mode: opts.mode || 'explore', target: opts.target || null, evidence: opts.evidence || [] })
      : this.wt.setMode(opts.mode || 'explore');
    this.sidebar.postWalkthrough(proj);
    return proj;
  }
  // Going to another pane is not ending: the question, a request in flight and the stop reached wait for the reader.
  leaveExplore() {
    this.hideTour();
    this.paneMode = 'inbox';
    this.wt.setMode('inbox');
  }
  async returnToExplore() {
    this.enterExplore();
    if (this.activeTour) await this.openTour();
  }
  async resumeReview({ end = false } = {}) {
    if (end) {
      this.clearTour();
      this.closeStory();
      this.searchId = null;
      this.genAbort?.abort();
      this.genAbort = null;
      this.draftRequest = null;
      this.lastAsked = null;
      this.wt.end();
    }
    const origin = this.wt.origin;
    this.leaveExplore();
    await this.flushAll();
    await this.refresh();
    if (!origin) { this.sidebar.postWalkthrough(this.wt.project()); return this.sidebar.update(); }
    // Restore guided review or focus only after re-resolving against current pending changes.
    if (origin.guide && origin.guide.active) {
      const ok = cid => cid && this.byCid.has(cid);
      const keepOrder = (origin.guide.order || []).filter(ok);
      const kept = new Set(keepOrder);
      const fresh = guidedOrder(this.changes.filter(c => !origin.guide.only || origin.guide.only.has(c.fileId))).filter(c => !kept.has(c));
      const order = [...keepOrder, ...fresh];
      const origView = origin.guide.view;
      const origCid = origin.guide.cid;
      const lostTarget = (origView && !ok(origView)) || (origCid && !ok(origCid));
      this.guide = {
        active: order.length > 0,
        order,
        cid: ok(origCid) ? origCid : (order[0] || null),
        view: ok(origView) ? origView : null,
        done: order.length === 0,
        returnStack: (origin.guide.returnStack || []).filter(ok),
        only: origin.guide.only,
      };
      if (lostTarget) vscode.window.setStatusBarMessage(STALE, 4000);
      this.sidebar.postWalkthrough(this.wt.project());
      this.sidebar.update();
      return;
    }
    const targetCid = origin.focusCid;
    if (targetCid && this.byCid.has(targetCid)) {
      this.focusCid = targetCid;
      this.sidebar.postWalkthrough(this.wt.project());
      this.sidebar.update();
      this.sidebar.postFocus(this.card(targetCid));
      return;
    }
    if (targetCid) vscode.window.setStatusBarMessage(STALE, 4000);
    this.focusCid = null;
    this.sidebar.postWalkthrough(this.wt.project());
    this.sidebar.update();
  }
  async exploreFeature(opts = {}) {
    this.enterExplore({ fresh: true, mode: 'explore' });
    await vscode.commands.executeCommand('agentReview.sidebar.focus');
    return this.wt.project();
  }
  ensureRuntime(bundleLoader) {
    if (this.runtime) return this.runtime;
    try {
      const mod = bundleLoader ? bundleLoader() : require('../dist/walkthrough.cjs');
      if (!mod || typeof mod.createEmbeddedRuntime !== 'function') {
        throw new Error('Embedded walkthrough bundle is incompatible');
      }
      this.runtime = mod.createEmbeddedRuntime({
        context: this.context,
        windowId: this.wt.windowId,
      });
      this.runtimeError = null;
      return this.runtime;
    } catch (e) {
      this.runtimeError = e && e.message ? e.message : String(e);
      this.log(`Walkthrough runtime unavailable: ${this.runtimeError}`);
      return null;
    }
  }
  async exploreSelection() {
    // Capture editor, side and exact UTF-16 selection BEFORE moving focus to the sidebar.
    const ed = vscode.window.activeTextEditor;
    if (!ed || !ed.document || ed.selection.isEmpty) {
      vscode.window.setStatusBarMessage('Open a file and select code to explore', 3000);
      return null;
    }
    const doc = ed.document, u = doc.uri;
    const isOrig = u.scheme === SCHEME;
    const fileUri = isOrig ? u.with({ scheme: 'file', query: '' }) : u;
    const m = this.find(fileUri);
    const root = m ? m.root : ((vscode.workspace.workspaceFolders || []).map(f => f.uri.fsPath).find(r => isWithinRoot(r, fileUri.fsPath)) || null);
    if (!root || !isWithinRoot(root, fileUri.fsPath)) {
      vscode.window.setStatusBarMessage('Selection is outside the workspace', 3000);
      return null;
    }
    const rel = m ? m.rel : this.rel(root, fileUri.fsPath);
    if (!rel) return null;
    const target = captureSelectionTarget({
      root, rel, side: isOrig ? 'old' : 'new', version: doc.version || 0,
      text: doc.getText(), start: ed.selection.start, end: ed.selection.end,
      isDirty: !!doc.isDirty,
    });
    target.sent = redactSelection(doc.getText(), target.start, target.end);
    const proj = this.enterExplore({ fresh: true, mode: 'explore', target });
    const rt = this.ensureRuntime();
    if (rt && typeof rt.startManualSelectionStop === 'function') {
      this.tourNavigating = true;
      try {
        await rt.startManualSelectionStop({
          path: target.rel, startLine: target.startLine, endLine: target.endLine,
          title: target.label, uri: isOrig ? this.baseUri(fileUri).toString() : fileUri.toString(),
        });
      } catch (e) { this.log(e); } finally { this.tourNavigating = false; }
    }
    await vscode.commands.executeCommand('agentReview.sidebar.focus');
    return proj;
  }
  explanationConfig() {
    return readProviderConfig(this.context.globalState, this.context.workspaceState, this.folders.keys());
  }
  async persistProviderConfig(cfg) {
    await this.context.globalState?.update(PROVIDERS_KEY, serializeProviderConfig(cfg));
    this.resetExplanations();
  }
  // Cached and pending answers belong to the old provider setup: drop them and tell the page to ask again.
  resetExplanations() {
    this.explanations.clear();
    this.cancelExplanation();
    this.dropBriefing();
    this.sidebar.postExplanationReset();
    this.redrawAnswers();
    this.sidebar.update();
  }
  // Lenses and hovers show cached answers, so they are redrawn when the cache changes.
  redrawAnswers() {
    this.lensChanged.fire();
    this.decorateAll().catch(e => this.log(e));
  }
  fontSize() {
    const raw = Number(this.cfg('fontSize', 14));
    return Number.isFinite(raw) ? Math.min(20, Math.max(11, Math.round(raw))) : 14;
  }
  async setFontSize(value) {
    const next = Math.min(20, Math.max(11, Math.round(Number(value) || 14)));
    await vscode.workspace.getConfiguration('agentReview').update('fontSize', next, vscode.ConfigurationTarget.Global);
    if (typeof this.sidebar.postFontSize === 'function') this.sidebar.postFontSize(next);
    return next;
  }
  async pickFontSize() {
    const cur = this.fontSize();
    const choices = [12, 13, 14, 15, 16, 18, 20].map(px => ({
      label: `${px} px${px === 14 ? ' (default)' : ''}`,
      description: px === cur ? 'current' : undefined,
      value: px,
    }));
    const pick = await vscode.window.showQuickPick(choices, { title: 'Vetted sidebar text size' });
    if (pick) await this.setFontSize(pick.value);
  }
  async getAiState() {
    const cfg = this.explanationConfig();
    const customPaths = {};
    for (const id of ['agy', 'codex', 'claude']) customPaths[id] = cfg.providers[id]?.binaryPath || '';
    const cliMap = findAllClis(undefined, customPaths, cfg.order);
    let hasKey = false;
    if (cfg.endpoint && this.context.secrets) {
      try { hasKey = !!(await this.context.secrets.get('agentReview.key:' + cfg.endpoint)); } catch { hasKey = false; }
    }
    let editorModels = [];
    try {
      const models = await vscode.lm?.selectChatModels();
      const access = this.context.languageModelAccessInformation;
      editorModels = (models || []).map(m => ({
        id: m.id || '',
        name: m.name || m.id || '',
        allowed: access?.canSendRequest(m) === true,
      }));
    } catch { editorModels = []; }
    const providers = cfg.order.map(id => {
      const meta = PROVIDER_META[id];
      const pCfg = cfg.providers[id] || {};
      const test = this.aiTestResults.get(id) || null;
      if (isCliId(id)) {
        const hit = cliMap[id];
        const installed = !!hit;
        const statusText = !installed ? 'Not found' : (pCfg.enabled ? 'Ready' : 'Installed');
        return {
          id, label: meta.label, kind: meta.kind, isolation: meta.isolation,
          enabled: !!pCfg.enabled, installed, available: installed,
          model: pCfg.model || '', defaultModel: meta.defaultModel, deepModel: meta.deepModel,
          binaryPath: pCfg.binaryPath || '', detectedPath: hit?.path || '',
          statusText, test,
        };
      }
      if (id === 'openai') {
        const available = !!(cfg.configured && cfg.authorized);
        const statusText = !cfg.configured ? 'Needs setup' : (!cfg.authorized ? 'Not authorized' : (pCfg.enabled ? 'Ready' : 'Configured'));
        return {
          id, label: meta.label, kind: meta.kind, isolation: meta.isolation,
          enabled: !!pCfg.enabled, installed: cfg.configured, available,
          endpoint: cfg.endpoint, model: cfg.model, configured: cfg.configured,
          hasKey, authorized: cfg.authorized, presets: OPENAI_PRESETS,
          statusText, test,
        };
      }
      const allowedCount = editorModels.filter(m => m.allowed).length;
      const available = allowedCount > 0;
      const statusText = !editorModels.length ? 'No editor model' : (available ? (pCfg.enabled ? 'Ready' : 'Available') : 'Needs permission');
      return {
        id, label: meta.label, kind: meta.kind, isolation: meta.isolation,
        enabled: !!pCfg.enabled, installed: editorModels.length > 0, available,
        model: pCfg.model || '', editorModels: editorModels.slice(0, 8),
        statusText, test,
      };
    });
    const workspaceName = [...this.folders.keys()].map(f => path.basename(f)).join(', ');
    const routerKey = !!await this.voiceKey(); // one key for the voice and the pictures
    return {
      kind: 'ai',
      trusted: !!vscode.workspace.isTrusted,
      autoExplain: this.cfg('explain.automatic', true),
      fontSize: this.fontSize(),
      fallback: cfg.fallback,
      order: cfg.order,
      chain: cfg.chain,
      defaultLabel: activeDefaultLabel(cfg),
      providers,
      voice: {
        enabled: this.cfg('voice.enabled', false),
        autoplay: this.cfg('voice.autoplay', false),
        engine: this.cfg('voice.engine', 'local'),
        localVoice: this.cfg('voice.localVoice', ''),
        localVoices: await voice.localVoices(),
        model: this.cfg('voice.openRouterModel', ''),
        voice: this.cfg('voice.openRouterVoice', ''),
        models: this.voiceModels,
        hasKey: routerKey,
        speed: this.voiceSpeed(),
        speeds: VOICE_SPEEDS,
        playing: !!this.voiceSample,
      },
      images: {
        enabled: this.cfg('images.enabled', false) === true,
        sounds: this.storySounds(),
        hasSearchKey: !!await this.searchKey().catch(() => null),
        searchError: this.searchError || '',
        ...this.imageSettings(),
        models: this.imageModels,
        styles: [{ id: 'auto', label: 'Let the writer choose' }, ...Object.entries(STYLES).map(([id, { label }]) => ({ id, label }))],
        hasKey: routerKey,
      },
      notice: this.aiNotice || '',
      workspaceName,
    };
  }
  async postAiState() {
    if (typeof this.sidebar.postAi === 'function') this.sidebar.postAi(await this.getAiState());
  }
  async openAiPane() {
    try { await vscode.commands.executeCommand('agentReview.sidebar.focus'); } catch { /* ignore in tests */ }
    if (typeof this.sidebar.postOpenPane === 'function') this.sidebar.postOpenPane('ai');
    await this.postAiState();
    return true;
  }
  // The coding-agent CLI is approved once per machine ('declined' when the user said no); it still needs a trusted workspace.
  async setCliApproval(value, cid) {
    await this.context.globalState?.update(approvalKey, value);
    const cfg = this.explanationConfig();
    if (isCliId(value)) {
      cfg.providers[value].enabled = true;
      cfg.order = normalizeOrder([value, ...cfg.order]);
      await this.persistProviderConfig(cfg);
    } else if (value === 'declined' && cfg.hasSaved) {
      for (const id of ['agy', 'codex', 'claude']) cfg.providers[id].enabled = false;
      await this.persistProviderConfig(cfg);
    } else this.resetExplanations();
    if (this.inExplore()) {
      if (this.draftRequest && (value !== 'declined' || this.wt.status === 'preview')) return this.answerQuestion(this.draftRequest);
      return;
    }
    const at = cid || this.shownCid();
    if (at) this.requestExplanation(at, false, true);
    await this.postAiState();
  }
  async enableAI(cid) {
    if (!vscode.workspace.isTrusted) {
      vscode.window.setStatusBarMessage('Trust this workspace to use AI', 4000);
      return this.openAiPane();
    }
    if (cid) this.lastAiCid = cid;
    return this.openAiPane();
  }
  async handleAi(msg) {
    if (!msg || typeof msg.action !== 'string') return;
    this.aiNotice = this.searchError = '';
    const cfg = this.explanationConfig();
    switch (msg.action) {
      case 'refresh':
        return this.postAiState();
      case 'setFallback':
        cfg.fallback = !!msg.enabled;
        await this.persistProviderConfig(cfg);
        return this.postAiState();
      case 'setAutoExplain':
        await vscode.workspace.getConfiguration('agentReview').update('explain.automatic', !!msg.enabled, vscode.ConfigurationTarget.Global);
        if (!msg.enabled) this.cancelExplanation();
        this.sidebar.update();
        return this.postAiState();
      case 'setVoice':
        if (msg.name !== 'enabled' && msg.name !== 'autoplay') return;
        await vscode.workspace.getConfiguration('agentReview').update(`voice.${msg.name}`, !!msg.on, vscode.ConfigurationTarget.Global);
        return this.postAiState();
      case 'setVoiceSpeed':
        if (!VOICE_SPEEDS.includes(msg.speed)) return;
        await vscode.workspace.getConfiguration('agentReview').update('voice.speed', msg.speed, vscode.ConfigurationTarget.Global);
        return this.postAiState();
      case 'saveVoice':
        await this.saveVoice(msg);
        return this.postAiState();
      case 'playVoice':
        if (await this.saveVoice(msg)) return this.playVoiceSample();
        return this.postAiState();
      case 'loadVoiceModels':
        // Without the list, the model and voice are typed in.
        this.voiceModels = await this.voice.openRouterModels().catch(err => { this.log(`Voice models: ${err.message}`); return []; });
        return this.postAiState();
      case 'stopVoice':
        this.voiceSample = null;
        this.voice.stop();
        return this.postAiState();
      case 'saveImages':
        await this.saveImages(msg);
        return this.postAiState();
      case 'loadImageModels':
        await this.listImageModels();
        return this.postAiState();
      case 'setSounds':
        await vscode.workspace.getConfiguration('agentReview').update('story.sounds', !!msg.on, vscode.ConfigurationTarget.Global);
        return this.postAiState();
      case 'getSearches':
        await this.getSearches(msg.email);
        return this.postAiState();
      case 'removeSearchKey':
        await this.context.secrets.delete(SEARCH_KEY);
        this.aiNotice = 'Openverse key removed from this computer.';
        return this.postAiState();
      case 'clearVoiceKey':
        await this.context.secrets.delete(VOICE_KEY);
        for (const name of ['voice.engine', 'images.enabled']) await vscode.workspace.getConfiguration('agentReview').update(name, undefined, vscode.ConfigurationTarget.Global);
        this.aiNotice = 'OpenRouter key removed. The local voice reads your walkthroughs, and stories are drawn without pictures.';
        return this.postAiState();
      case 'setFontSize':
        await this.setFontSize(msg.fontSize);
        return this.postAiState();
      case 'setEnabled': {
        if (!isProviderId(msg.id)) return;
        const next = !!msg.enabled;
        if (msg.id === 'openai' && next) {
          if (!cfg.configured) {
            this.aiNotice = 'Enter an endpoint URL and model ID before enabling OpenAI-compatible.';
            return this.postAiState();
          }
          if (!vscode.workspace.isTrusted) {
            this.aiNotice = 'Trust this workspace before authorizing an endpoint.';
            return this.postAiState();
          }
          await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, cfg.scope);
        } else if (msg.id === 'openai' && !next) {
          await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, undefined);
        }
        cfg.providers[msg.id].enabled = next;
        if (isCliId(msg.id)) {
          const fallbackCli = cfg.order.find(x => isCliId(x) && cfg.providers[x].enabled) || 'declined';
          await this.context.globalState?.update(approvalKey, next ? msg.id : fallbackCli);
        }
        await this.persistProviderConfig(cfg);
        return this.postAiState();
      }
      case 'setDefault': {
        if (!isProviderId(msg.id)) return;
        cfg.order = normalizeOrder([msg.id, ...cfg.order]);
        if (msg.id !== 'openai' || (cfg.configured && cfg.authorized)) cfg.providers[msg.id].enabled = true;
        else if (msg.id === 'openai' && cfg.configured && vscode.workspace.isTrusted) {
          await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, cfg.scope);
          cfg.providers.openai.enabled = true;
        }
        if (isCliId(msg.id)) await this.context.globalState?.update(approvalKey, msg.id);
        await this.persistProviderConfig(cfg);
        return this.postAiState();
      }
      case 'move': {
        if (!isProviderId(msg.id)) return;
        const idx = cfg.order.indexOf(msg.id), to = idx + (msg.delta < 0 ? -1 : 1);
        if (idx < 0 || to < 0 || to >= cfg.order.length) return this.postAiState();
        const next = cfg.order.slice();
        [next[idx], next[to]] = [next[to], next[idx]];
        cfg.order = next;
        await this.persistProviderConfig(cfg);
        return this.postAiState();
      }
      case 'saveProvider': {
        if (!isProviderId(msg.id) || msg.id === 'openai') return;
        cfg.providers[msg.id].model = typeof msg.model === 'string' ? msg.model.trim().slice(0, 128) : '';
        if (isCliId(msg.id)) {
          cfg.providers[msg.id].binaryPath = typeof msg.binaryPath === 'string' ? msg.binaryPath.trim().slice(0, 500) : '';
        }
        await this.persistProviderConfig(cfg);
        this.aiNotice = `${PROVIDER_META[msg.id].label} settings saved.`;
        return this.postAiState();
      }
      case 'saveOpenAi': {
        const endpoint = typeof msg.endpoint === 'string' ? msg.endpoint.trim() : '';
        const model = typeof msg.model === 'string' ? msg.model.trim() : '';
        const check = validateEndpointUrl(endpoint);
        if (!check.ok) {
          this.aiNotice = check.error;
          return this.postAiState();
        }
        if (!model) {
          this.aiNotice = 'Model ID is required.';
          return this.postAiState();
        }
        const prevEndpoint = cfg.endpoint;
        await this.context.globalState?.update(ENDPOINT_KEY, endpoint);
        await this.context.globalState?.update(MODEL_KEY, model);
        if (msg.clearKey && this.context.secrets) {
          await this.context.secrets.delete('agentReview.key:' + endpoint);
          if (prevEndpoint && prevEndpoint !== endpoint) await this.context.secrets.delete('agentReview.key:' + prevEndpoint);
        } else if (typeof msg.apiKey === 'string' && msg.apiKey.trim() && this.context.secrets) {
          await this.context.secrets.store('agentReview.key:' + endpoint, msg.apiKey.trim());
        }
        const newScope = endpointScope({ endpoint, model }, this.folders.keys());
        const shouldAuth = !!(vscode.workspace.isTrusted && (msg.authorizeWorkspace || cfg.authorized));
        if (shouldAuth) {
          await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, newScope);
          cfg.providers.openai.enabled = true;
        } else if (cfg.endpoint !== endpoint || cfg.model !== model) {
          await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, undefined);
          if (!msg.keepEnabled) cfg.providers.openai.enabled = false;
        }
        await this.persistProviderConfig(cfg);
        if (this.draftRequest?.request && this.wt.view?.scopePreview) { // only the preview names the destination; an answer being written keeps its view
          this.draftRequest.preview = buildScopePreview({ endpoint, model, request: this.draftRequest.request, stats: this.draftRequest.stats });
          this.wt.view = { ...(this.wt.view || {}), scopePreview: this.draftRequest.preview };
          this.wt.bumpRevision();
          this.sidebar.postWalkthrough(this.wt.project());
        }
        this.aiNotice = shouldAuth ? 'OpenAI-compatible connection saved and authorized for this workspace.' : 'OpenAI-compatible connection saved.';
        return this.postAiState();
      }
      case 'clearOpenAiKey':
        if (cfg.endpoint && this.context.secrets) await this.context.secrets.delete('agentReview.key:' + cfg.endpoint);
        this.resetExplanations();
        this.aiNotice = 'API key removed from SecretStorage.';
        return this.postAiState();
      case 'authorizeOpenAi': {
        if (!cfg.configured) {
          this.aiNotice = 'Save an endpoint URL and model ID first.';
          return this.postAiState();
        }
        if (!vscode.workspace.isTrusted) {
          this.aiNotice = 'Trust this workspace before authorizing an endpoint.';
          return this.postAiState();
        }
        const enable = !cfg.authorized;
        await this.context.workspaceState?.update(WORKSPACE_ENDPOINT_KEY, enable ? cfg.scope : undefined);
        cfg.providers.openai.enabled = enable;
        await this.persistProviderConfig(cfg);
        return this.postAiState();
      }
      case 'testProvider': {
        if (!isProviderId(msg.id)) return;
        this.aiTestAborts.get(msg.id)?.abort();
        const ac = new AbortController();
        this.aiTestAborts.set(msg.id, ac);
        this.aiTestResults.set(msg.id, { status: 'testing', at: Date.now() });
        await this.postAiState();
        const res = await testProvider(vscode, this.context, msg.id, cfg, ac.signal);
        if (this.aiTestAborts.get(msg.id) !== ac) return;
        this.aiTestAborts.delete(msg.id);
        this.aiTestResults.set(msg.id, { status: res.ok ? 'ok' : 'error', latencyMs: res.latencyMs, error: res.error || '', detail: res.detail || '', at: Date.now() });
        return this.postAiState();
      }
      default:
        return;
    }
  }
  // Stops the pending request and any prefetch, except the prefetch passed in (a request for that change reuses it).
  cancelExplanation(keep) {
    clearTimeout(this.explanationTimer);
    this.explanationJob?.abort();
    this.explanationJob = null;
    if (this.prefetchJob && this.prefetchJob !== keep) { this.prefetchJob.ac.abort(); this.prefetchJob = null; }
  }
  async fetchExplanation(c, cfg, signal, interactive) {
    const result = await explain(vscode, this.context, cfg, changeRequest(c).request, signal, interactive);
    return { cid: c.cid, at: atOf(c), ...result };
  }
  cacheExplanation(key, message) {
    this.explanations.delete(key); // re-inserted, so the order is newest last
    if (this.explanations.size >= 40) this.explanations.delete(this.explanations.keys().next().value);
    this.explanations.set(key, message);
    this.redrawAnswers();
    if (this.reading?.cid === message.cid) this.showReading();
  }
  // Explain the next change in review order while the reader studies this one. A ready answer proves a provider is
  // approved, so this never asks and never offers; one request at a time, one change ahead.
  prefetchNext(cid) {
    if (this.prefetchJob) return;
    const g = this.guide, order = g.active && g.order.length ? g.order : guidedOrder(this.changes);
    const next = this.byCid.get(order[order.indexOf(cid) + 1]);
    if (!next) return;
    const cfg = this.explanationConfig(), key = this.explanationKey(next, cfg);
    if (this.explanations.has(key)) return;
    const job = this.prefetchJob = { key, ac: new AbortController() };
    job.promise = this.fetchExplanation(next, cfg, job.ac.signal, false).then(message => {
      if (this.prefetchJob === job) this.prefetchJob = null;
      const still = this.byCid.get(next.cid);
      if (message.status === 'ready' && !job.ac.signal.aborted && still && atOf(still) === atOf(next)) this.cacheExplanation(key, message);
      return message;
    });
  }
  requestExplanation(cid, interactive = false, immediate = interactive) {
    const c = this.byCid.get(cid);
    if (!c || this.inExplore() || !this.cfg('explain.automatic', true)) return this.cancelExplanation();
    this.read.add(cid); // the page asks for the card it shows
    const cfg = this.explanationConfig();
    const key = this.explanationKey(c, cfg);
    if (!immediate && this.explanationJob?.key === key) return;
    const prefetching = this.prefetchJob?.key === key ? this.prefetchJob : null;
    this.cancelExplanation(prefetching);
    const cached = !immediate && this.explanations.get(key);
    if (cached) { this.sidebar.postExplanation(cached); return this.prefetchNext(cid); }
    const job = this.explanationJob = new AbortController();
    job.key = key;
    this.sidebar.postExplanation({ cid, at: atOf(c), status: 'loading' });
    const current = () => !job.signal.aborted && this.byCid.has(cid) && atOf(this.byCid.get(cid)) === atOf(c)
      && this.cfg('explain.automatic', true) && !this.inExplore();
    const settle = message => {
      if (this.explanationJob === job) this.explanationJob = null; // also when the answer is no longer wanted
      if (!current()) return;
      if (message.status === 'ready') { this.cacheExplanation(key, message); this.prefetchNext(cid); }
      this.sidebar.postExplanation(message);
    };
    if (prefetching) return prefetching.promise.then(settle);
    this.explanationTimer = setTimeout(async () => {
      if (!current()) return settle();
      const latest = this.explanationConfig();
      if (latest.cacheKey !== cfg.cacheKey) return this.requestExplanation(cid);
      settle(await this.fetchExplanation(c, cfg, job.signal, interactive));
    }, immediate ? 0 : 550);
  }
  async answerQuestion(draft) {
    const cfg = this.explanationConfig(), question = draft.request.question, told = draft.format === 'story', preview = this.sendablePreview(draft);
    const view = this.wt.view = { title: question, question, cid: draft.cid, explanation: draft.research ? 'Researching. This can take several minutes.' : draft.scope === 'project' ? 'Looking at the file list' : 'Tracing the code…' };
    this.wt.evidence = told ? [] : draft.ledger.all().filter(e => e.kind === 'source').map(e => ({ id: e.id, kind: e.kind, root: canonicalRoot(e.root), rel: e.rel, side: e.side || null, digest: e.digest || '', version: e.version ?? null }));
    this.wt.status = 'waiting';
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
    const ac = this.genAbort = new AbortController();
    const result = told ? await this.writeStory(draft, cfg, ac, view) : draft.scope === 'project' ? await this.askProjectScope(draft, cfg, ac, view) : await explain(vscode, this.context, cfg, draft.request, ac.signal, true, { deep: true });
    if (this.genAbort === ac) { this.genAbort = null; this.wt.evidence = []; } // once told, only an edit to a stop ends the tour
    if (!result || ac.signal.aborted || this.draftRequest !== draft) return;
    if (!told && this.wt.view !== view) { // a story outlives an edit made while it was written
      if (this.wt.status === 'stale') this.sidebar.postWalkthrough(this.wt.project());
      return;
    }
    if (told && result.status === 'ready') return this.tellStory(result);
    if (told) this.storyFailed(result);
    if (draft.cid && !this.byCid.has(draft.cid)) {
      this.wt.status = 'stale';
      this.wt.view = { title: 'Change updated', question, explanation: 'Return to review and ask about the latest change.' };
    } else if (result.status === 'ready') {
      return this.startAnswerTour(draft, { ...result, title: question, question, cid: draft.cid });
    } else if (result.status === 'offer') {
      const { label } = result.provider;
      this.wt.status = 'preview';
      this.wt.view = { title: 'Scope preview', question, cid: draft.cid, offer: result.provider, available: result.available, explanation: `${label} can answer this. Approve once to ${draft.research ? 'let it read this project and search the web for the story, and to ' : ''}send ${draft.research ? 'your question' : draft.scope === 'project' ? 'your question, a list of file names and the code it picks' : told ? 'the code and the lines around it' : 'the changed code'}${draft.results.length ? ', and a summary with a few sample rows of your result files' : ''}, with known secrets removed, to ${label} on this machine.`, scopePreview: preview, configured: cfg.configured };
    } else {
      this.wt.status = 'preview';
      this.wt.view = { title: 'Scope preview', question, cid: draft.cid, explanation: result.message, canRetry: true, scopePreview: preview, configured: cfg.configured };
    }
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
  }
  // The sent-once buttons send one packet, which is not what a story or the project rounds are made of.
  sendablePreview(draft) {
    return draft.scope === 'project' || draft.format === 'story' ? undefined : draft.preview;
  }
  // Where this window's files are listed from: git, or the editor's finder outside a repository.
  projectSources() {
    return [...this.folders].map(([root, f]) => ({
      root,
      git: f.tracker.isRepo ? args => f.tracker.git(args) : null,
      find: async () => (await vscode.workspace.findFiles(new vscode.RelativePattern(Uri.file(root), '**/*'), `**/{${[...SKIP_DIRS]}}/**`, 20000).then(xs => xs, () => []))
        .map(u => this.rel(root, u.fsPath)).filter(Boolean),
    }));
  }
  // Whole-project scope: the rounds of project.js, with this window's files and the same provider chain.
  askProjectScope(draft, cfg, ac, view, writer) {
    const current = () => !ac.signal.aborted && (writer || this.wt.view === view) && this.draftRequest === draft;
    const progress = text => {
      if (!current()) return;
      view.explanation = text;
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
      if (writer) this.storyTab?.send({ type: 'status', text });
    };
    const ask = ({ request, round, pin, timeoutMs }) => explain(vscode, this.context, pinFirst(cfg, pin), request, ac.signal, true, { deep: true, round: { ...round, repair: true }, timeoutMs });
    return askProject({ draft, sources: this.projectSources(), ask, current, progress, writer });
  }
  // ---- Stories: the same question, consent and providers as an answer, told in a tab of its own ----
  openStoryTab() {
    if (this.storyTab) { this.storyTab.fresh(); this.storyTab.reveal(); }
    else {
      const tab = this.storyTab = openPanel(vscode, {
        on: m => this.onStory(m).catch(e => this.fail(e)),
        closed: () => { if (this.storyTab === tab) this.storyTab = null; },
      });
    }
    this.sendSounds();
  }
  storySounds() { return this.cfg('story.sounds', true) !== false; }
  sendSounds() { this.storyTab?.send({ type: 'sounds', on: this.storySounds() }); }
  newStory(question, id) {
    this.endStory();
    // Each page is its own call, made with the provider that wrote the script, if it is still switched on.
    const ask = async ({ question: q = question, instructions, validate, data, signal, timeoutMs, onStep }) => {
      const cfg = pinFirst(this.explanationConfig(), story.providerId), agent = onStep && await this.agentFor(story.cwd, onStep);
      if (onStep && !agent) return { status: 'error', message: 'no coding agent is switched on' };
      const res = await explain(vscode, this.context, cfg, { mode: 'feature', question: q, evidence: [] }, signal, true, { deep: true, timeoutMs, round: { instructions, validate, data: { ...data, ...(agent?.folders ? { folders: agent.folders } : {}) }, agent } });
      return agent && res.payload ? { ...res, payload: { ...res.payload, sources: readSources(res.payload.sources, agent.seen) } } : res;
    };
    const paint = (art, signal) => this.paintPicture(story, art, signal);
    const stock = (want, signal) => this.findObject(story, want, signal);
    const story = this.story = createStory({ question, ask, paint, stock, send: m => { if (this.story === story) this.storyTab?.send(m); }, log: m => this.log(m), changed: () => {
      this.showSources(story);
      clearTimeout(story.saving);
      if (story.script) story.saving = setTimeout(() => this.saveStory(story).catch(e => this.log(e)), 500);
    } });
    return Object.assign(story, { id, question });
  }
  endStory() {
    const story = this.story;
    if (!story) return;
    clearTimeout(story.saving);
    this.saveStory(story).catch(e => this.log(e));
    story.end();
    this.story = null;
    for (const { thread } of this.pinned.values()) thread?.dispose();
    this.pinned.clear();
    this.pinHome = null;
    for (const e of vscode.window.visibleTextEditors) this.paintPins(e);
  }
  // ---- Stories kept on this computer ----
  get shelf() { return createShelf(path.join(this.storage, 'stories')); }
  // One write at a time, so an older copy never lands on a newer one.
  saveStory(story) {
    if (!story.script || story.dropped) return Promise.resolve();
    const { id, question, provider, providerId, reads, resultNames, notRead, unresearched, made = story.made = Date.now() } = story;
    const copy = story.snapshot(), painted = story.painted(), about = { title: story.script.title, question, made, provider, providerId, label: story.label, reads, resultNames, notRead, unresearched, spent: story.spent, dearest: story.dearest };
    const write = (this.storyWrites || Promise.resolve()).then(async () => {
      if (story.dropped) return;
      await this.shelf.save(id, about, copy, painted);
      if (!this.wt.saved.some(s => s.id === id)) { await this.listSaved(); this.redrawAsk(); }
    });
    this.storyWrites = write.catch(() => {}); // the caller reports it; the next save, open or delete goes on
    return write;
  }
  async listSaved() { this.wt.saved = await this.shelf.list(); }
  redrawAsk() {
    this.wt.bumpRevision();
    if (this.inExplore()) this.sidebar.postWalkthrough(this.wt.project());
  }
  async openSaved(id) {
    if (this.story?.id === id && this.story.script) return this.showStory();
    if (!STORY_ID.test(id)) return;
    await this.storyWrites;
    const { about, story: kept, painted } = await this.shelf.load(id);
    this.enterExplore({ fresh: true });
    this.closeStory();
    const story = this.newStory(about.question, id);
    story.restore(kept, painted);
    Object.assign(story, { made: about.made, provider: about.provider, providerId: about.providerId, label: about.label, reads: about.reads, resultNames: about.resultNames, notRead: about.notRead, unresearched: about.unresearched, spent: about.spent, dearest: about.dearest });
    await this.tellStory({ provider: about.label, providerId: about.providerId });
    for (const pin of story.pins) await this.placePin(story, pin);
  }
  async deleteSaved(id) {
    const kept = this.wt.saved.find(s => s.id === id);
    if (!kept || await vscode.window.showWarningMessage(`Delete the story “${kept.title}”?`, { modal: true, detail: 'It cannot be brought back. Your code is not touched.' }, 'Delete') !== 'Delete') return;
    if (this.story?.id === id) this.story.dropped = true; // open now: it can be read to the end, but is not saved again
    await this.storyWrites;
    await this.shelf.remove(id);
    await this.listSaved();
    this.redrawAsk();
  }
  // ---- Pins: the lines a story shows, marked in the real file as well ----
  pinSource(pin) {
    const e = this.story.source(pin.ref), file = path.join(e.root, e.rel);
    if (![...this.folders.keys()].some(r => canonicalRoot(r) === canonicalRoot(e.root)) || !isWithinRoot(e.root, file)) return null;
    return { uri: e.side === 'old' ? this.baseUri(Uri.file(file)) : Uri.file(file), old: e.side === 'old', lines: e.text.split('\n').slice(pin.start - e.startLine, pin.end - e.startLine + 1), label: `${e.rel}:${pin.start}${pin.end > pin.start ? `–${pin.end}` : ''}${e.side === 'old' ? ' (before)' : ''}` };
  }
  // Puts the pin in the file, or brings its words up to date. Returns the line it is on, or null if the code is no longer there.
  async placePin(story, pin) {
    if (this.story !== story) return null;
    const src = this.pinSource(pin), doc = src && await vscode.workspace.openTextDocument(src.uri).then(d => d, () => null);
    if (this.story !== story) return null;
    const line = doc && locate(doc, pin.lines || src.lines, pin.start, !pin.lines), was = this.pinned.get(pin);
    if (!line) { was?.thread?.dispose(); this.pinned.delete(pin); return null; }
    // The whole lines as they are now, so a later change to any part of them is noticed.
    pin.lines ||= redactText(src.lines.map((_, i) => doc.lineAt(line - 1 + i).text).join('\n'), true).text.split('\n');
    this.pinned.set(pin, { ...src, thread: was?.thread });
    this.pinWords(pin, line);
    for (const e of vscode.window.visibleTextEditors) this.paintPins(e);
    return line;
  }
  // The block of words at a pin. line is where its code is now, or null when it changed.
  pinWords(pin, line) {
    const at = this.pinned.get(pin), said = pin.says.length;
    if (!line) { at.thread?.dispose(); at.thread = null; return; }
    if (at.thread && at.line === line && at.said === said) return;
    const { scene, beat } = pin.says[0];
    // Only the fixed link is trusted. What the story said is shown as plain text.
    const link = new vscode.MarkdownString(`[$(play) Hear this part](command:agentReview.hearPin?${encodeURIComponent(JSON.stringify([scene, beat]))})`, true);
    link.isTrusted = { enabledCommands: ['agentReview.hearPin'] };
    const comments = [
      { body: pin.says.map(s => s.say).join('\n\n'), mode: vscode.CommentMode.Preview, author: { name: pin.title } },
      { body: link, mode: vscode.CommentMode.Preview, author: { name: 'Story' } },
    ];
    const range = new Range(line - 1, 0, line + pin.lines.length - 2, 0);
    if (at.thread) Object.assign(at.thread, { range, comments });
    else if (vscode.comments) {
      at.thread = this.comments().createCommentThread(at.uri, range, comments);
      Object.assign(at.thread, { label: 'Pinned by the story', canReply: false, collapsibleState: vscode.CommentThreadCollapsibleState.Collapsed });
    }
    Object.assign(at, { line, said });
  }
  paintPins(editor) {
    const doc = editor.document, at = doc.uri.toString(), marks = [], heads = [];
    for (const [pin, { uri }] of this.pinned) {
      if (uri.toString() !== at) continue;
      const line = locate(doc, pin.lines, pin.start);
      this.pinWords(pin, line);
      if (!line) continue;
      marks.push(new Range(line - 1, 0, line + pin.lines.length - 2, 0));
      heads.push(new Range(line - 1, 0, line - 1, 0));
    }
    editor.setDecorations(this.pinMark, marks);
    editor.setDecorations(this.pinHead, heads);
  }
  // The story reached these lines. A file it is already open in moves along; nothing is opened over what the reader has.
  async pinCode(story, m) {
    const pins = story.pin(m.scene, m.beat, m.cards), known = this.wt.view?.pins?.length;
    const placed = [];
    story.showing = m;
    for (const pin of pins) if (await this.placePin(story, pin)) placed.push(pin);
    if (this.story !== story || story.showing !== m) return; // the story has moved on
    story.pinNow = placed[0];
    this.storyTab?.send({ type: 'pin', scene: m.scene, beat: m.beat, label: placed.length ? this.pinned.get(placed[0]).label.split('/').at(-1) : '' });
    if (!placed.length) return;
    if (this.wt.view?.story) { this.wt.view.pins = this.pinLabels(); if (this.wt.view.pins.length !== known) this.redrawAsk(); }
    const { uri } = this.pinned.get(placed[0]), open = vscode.window.visibleTextEditors.some(e => e.document.uri.toString() === uri.toString());
    if (open || this.pinGroup()) return this.openPin(placed[0], true);
  }
  pinLabels() { return this.story.pins.map(p => this.pinSource(p)?.label || p.title); }
  // The group a pin was opened in, while it still shows that file.
  pinGroup() {
    const home = this.pinHome, shows = t => t && [t.input?.uri, t.input?.modified, t.input?.original].some(u => u?.toString() === home.uri);
    return home && vscode.window.tabGroups.all.find(g => g.viewColumn === home.column && g.viewColumn !== this.storyTab?.column && shows(g.activeTab));
  }
  // Opens the real file at the pin, with the inline diff if the change is still waiting. following: the story keeps the keyboard.
  async openPin(pin, following = false) {
    const story = this.story, line = pin && await this.placePin(story, pin);
    if (!pin || this.story !== story) return;
    if (!line) return vscode.window.setStatusBarMessage('Vetted: that code has changed since the story was told', 5000);
    const { uri, old, thread } = this.pinned.get(pin), key = uri.toString(), at = new Range(line - 1, 0, line - 1, 0), told = this.storyTab?.column;
    const shown = () => vscode.window.visibleTextEditors.find(e => e.document.uri.toString() === key);
    if (!following || !shown()) {
      const beside = this.pinGroup() || (told && vscode.window.tabGroups.all.find(g => g.viewColumn !== told));
      const viewColumn = beside ? beside.viewColumn : told ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active, how = { viewColumn, preserveFocus: following, preview: true, selection: at };
      if (old) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), how);
      else await this.open(uri, at, how);
      if (this.story !== story) return;
      const group = vscode.window.tabGroups.all.find(g => g.viewColumn !== this.storyTab?.column && [g.activeTab?.input?.uri, g.activeTab?.input?.modified, g.activeTab?.input?.original].some(u => u?.toString() === key));
      this.pinHome = group && { column: group.viewColumn, uri: key };
    }
    for (const p of this.pinned.values()) if (p.thread) p.thread.collapsibleState = vscode.CommentThreadCollapsibleState[p.thread === thread ? 'Expanded' : 'Collapsed'];
    const editor = shown();
    if (editor) { this.paintPins(editor); editor.revealRange(at, vscode.TextEditorRevealType.InCenter); }
  }
  hearPin(scene, beat) {
    if (!this.story?.script) return;
    if (!this.storyTab) this.story.at(scene, beat);
    this.showStory();
    this.storyTab.send({ type: 'play', scene, beat });
  }
  // ---- Research: a coding-agent CLI at work in the project and on the web, before a story and for the questions asked in it ----
  // What one run needs: where it works, what it may not open, who hears its steps, and the pages it really saw. Null when no agent is switched on.
  async agentFor(at, onStep) {
    const cfg = this.explanationConfig(), roots = [...this.folders.keys()].map(canonicalRoot);
    if (!roots.length || !cfg.chain?.some(isCliId)) return null;
    const cwd = roots.includes(at) ? at : roots[0], dirs = roots.filter(r => r !== cwd);
    return { cwd, dirs, secrets: await secretPaths(this.projectSources()), onStep, seen: new Set(), ...(dirs.length ? { folders: roots } : {}) };
  }
  // Notes for the story, with the code they point at added to the draft; or why there are none.
  async researchStory(story, draft, cfg, ac, data) {
    const at = draft.ledger.all().find(e => e.kind === 'source' && e.root)?.root;
    const step = text => { if (this.story === story && !ac.signal.aborted) this.storyTab?.send({ type: 'status', text }); };
    const agent = await this.agentFor(at, step);
    if (!agent) return { why: 'Research needs Antigravity, Codex or Claude Code. Switch one on in the AI tab.' };
    story.cwd = agent.cwd;
    step('Looking into it. Research can take several minutes.');
    const res = await explain(vscode, this.context, cfg, draft.request, ac.signal, true, { deep: true, timeoutMs: RESEARCH_MS, round: {
      instructions: researcher, validate: raw => readResearch(raw, agent.seen), data: { ...data, ...(agent.folders ? { folders: agent.folders } : {}) }, agent,
    } });
    if (ac.signal.aborted) return {};
    if (res.status !== 'ready') return { why: res.message };
    const { notes, read } = res.payload;
    if (read.length) {
      const files = await listFiles(this.projectSources()), used = usedBy(draft.ledger, draft.request.evidence);
      used.bytes += Buffer.byteLength(JSON.stringify(data)) + Buffer.byteLength(JSON.stringify(draft.request.previous || ''));
      await readInto(draft, files, used, toPicks(read, files, agent.cwd));
    }
    return { notes, by: res.providerId };
  }
  // Sources found while the story is told join the list in the sidebar.
  showSources(story) {
    const view = this.wt.view;
    if (this.story !== story || !view?.story || !story.script || (view.sources?.length || 0) === story.sources.length) return;
    view.sources = this.sourceLabels(story);
    this.redrawAsk();
  }
  sourceLabels(story) { return story.sources.map(s => ({ title: s.title, site: new URL(s.url).hostname.replace(/^www\./, '') })); }
  openWebSource(index) {
    const s = Number.isInteger(index) && this.story?.sources[index];
    return s && /^https?:\/\//.test(s.url) && vscode.env.openExternal(Uri.parse(s.url));
  }
  async writeStory(draft, cfg, ac, view) {
    const { question } = draft.request, story = this.newStory(question, crypto.randomUUID());
    ac.signal.addEventListener('abort', () => {
      if (this.story === story) this.storyTab?.send({ type: 'failed', text: 'You went on to something else before it was written.', final: true });
      story.end();
    });
    if (cfg.chain?.length) this.openStoryTab(); // with no provider switched on yet, the answer to this is a request to approve one
    this.storyTab?.send({ type: 'status', question, text: draft.results.length ? 'Reading your results' : draft.research ? 'Getting ready to research' : 'Reading the code' });
    const results = draft.results.length ? await readResults(draft.results) : null;
    const notRead = (results?.skipped || []).map(s => `${s.name}: ${s.why}`);
    if (results && !results.datasets.length && !draft.request.evidence.length && draft.scope !== 'project' && !draft.research) return { status: 'error', message: `None of the results could be read. ${notRead.slice(0, 3).join('. ')}` };
    const data = results ? { results: profileFor(results, STORY_RESULT_BYTES), ...(notRead.length ? { resultsNotRead: notRead.slice(0, 12) } : {}) } : {};
    // Pictures switched on before this consent: asked once, before anything that depends on it.
    if (cfg.chain?.length && this.cfg('images.enabled', false) === true && !this.picturesAllowed() && await this.voiceKey()) await this.allowPictures();
    const options = await this.imageOptions();
    if (ac.signal.aborted) return null;
    const pictures = options && { most: options.most, style: options.style }; // never the key
    let notes = null, unresearched = '';
    const res = await story.begin({
      pictures,
      write: async (signal, onText) => {
        // With no provider approved yet the call below makes the offer, and the research comes after the answer to that.
        if (draft.research && cfg.chain?.length) {
          const found = await this.researchStory(story, draft, cfg, ac, data);
          if (ac.signal.aborted) return null;
          ({ notes = null, why: unresearched = '' } = found);
          if (notes) {
            this.storyTab?.send({ type: 'status', text: 'The research is done. Working out how to tell it.' });
            return explain(vscode, this.context, pinFirst(cfg, found.by), draft.request, signal, true, { deep: true, timeoutMs: 300_000, round: { instructions: writer(false, pictures, true), validate: raw => readScript(raw, pictures), data: { ...data, research: notes }, onText, repair: true } });
          }
          this.log(`Story research: ${unresearched}`);
          if (draft.scope !== 'project' && !draft.request.evidence.length && !results?.datasets.length) return { status: 'error', message: unresearched };
        }
        if (draft.scope === 'project') return this.askProjectScope(draft, cfg, ac, view, { onText, instructions: again => writer(again, pictures), reply: again => raw => (again ? readScriptOrRequest : readScript)(raw, pictures), data, mapBytes: STORY_MAP_BYTES, timeoutMs: 300_000, progress: 'Working out how to tell it. This can take a minute.' });
        this.storyTab?.send({ type: 'status', text: 'Working out how to tell it. This can take a minute.' });
        return explain(vscode, this.context, cfg, draft.request, signal, true, { deep: true, timeoutMs: 300_000, round: { instructions: writer(false, pictures), validate: raw => readScript(raw, pictures), data, onText, repair: true } });
      },
      // Only code that was really sent, already redacted from its full file.
      material: () => {
        const sent = new Map(draft.request.evidence.map(e => [e.id, e]));
        return { results, research: notes, evidence: draft.ledger.all().filter(e => e.kind === 'source' && sent.has(e.id)).map(e => ({ ...e, text: sent.get(e.id).text, endLine: sent.get(e.id).endLine })) };
      },
    });
    if (res?.status === 'ready') Object.assign(story, { provider: res.providerId, providerId: res.providerId, label: res.provider, reads: res.reads || (notes ? filesRead(draft.ledger, draft.request.evidence) : undefined), opened: !!cfg.chain?.length, resultNames: results?.datasets.map(d => d.name), notRead, unresearched });
    return res;
  }
  async tellStory({ provider, providerId, fallbackFrom }) {
    const story = this.story, { title, ideas } = story.script;
    this.wt.status = 'ready';
    this.wt.view = { title, question: story.question, story: true, pins: this.pinLabels(), provider, providerId, fallbackFrom, cid: this.draftRequest?.cid, explanation: 'The story is told in its own tab. Stop it anywhere, circle something, and ask. It is saved, so you can open it again later.', followUps: ideas, filesRead: story.reads?.map(r => r.label), resultsRead: story.resultNames, resultsNotRead: story.notRead, sources: this.sourceLabels(story), unresearched: story.unresearched || undefined };
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
    await this.storyVoice();
    if (this.story !== story) return;
    if (!story.opened) this.openStoryTab();
    this.storyTab?.rename(title);
    story.show();
    vscode.window.setStatusBarMessage('Vetted: your story is ready', 5000);
  }
  storyFailed({ status, message }) {
    if (status === 'offer') return this.closeStory();
    this.storyTab?.send({ type: 'failed', text: message });
  }
  // The tab may have been closed; the story is still here.
  showStory() {
    if (!this.story?.script) return;
    if (this.storyTab) return this.storyTab.reveal();
    this.openStoryTab();
    this.storyTab.rename(this.story.script.title);
    this.story.show();
  }
  closeStory() {
    this.endStory();
    this.storyTab?.dispose();
  }
  // A story is read with the same voice, speed and key as a tour.
  async storyVoice() {
    const story = this.story;
    if (!story) return;
    const on = this.cfg('voice.enabled', false), opts = await this.voiceOptions(text => this.storyTab?.send({ type: 'notice', text }));
    if (this.story !== story) return;
    const key = JSON.stringify([on, opts.engine, opts.localVoice, opts.model, opts.voice, opts.apiKey]), same = key === story.voiceKey;
    story.voiceKey = key;
    story.setVoice({ on, rate: opts.speed, rates: VOICE_SPEEDS, label: opts.apiKey ? `${opts.model} from OpenRouter` : 'this computer\u2019s voice' }, same ? undefined : on ? this.shelf.voice(story.id, createSpeech(opts), [opts.model, opts.voice], () => !story.dropped) : null);
  }
  // What the tab reports. Its pages are drawn by a model, so nothing here trusts a path or a line number from them.
  async onStory(m) {
    const story = this.story, conf = vscode.workspace.getConfiguration('agentReview'), text = v => String(v ?? '').slice(0, 600);
    switch (m?.type) {
      case 'at': return story?.at(m.scene, m.beat);
      case 'ask': return story?.ask({ question: text(m.question), circled: m.circled && { words: text(m.circled.words), place: ['x', 'y', 'w', 'h'].map(k => Math.round(m.circled[k])) }, scene: m.scene, beat: m.beat });
      case 'again': this.sendSounds(); return story?.script && story.show(); // the page is empty again
      case 'cancel': return this.genAbort && this.handleWalkthrough({ action: 'cancel' });
      case 'cancelAsk': return story?.cancelAsk();
      case 'broke': return story?.broke(m.scene, text(m.error), m.drawn === true);
      case 'redraw': return story?.redraw(m.scene);
      case 'code': return story?.script && Array.isArray(m.cards) && this.pinCode(story, m);
      case 'readPin': return this.openPin(story?.pinNow);
      case 'open': {
        const e = story?.source(m.ref);
        if (story?.pinNow?.ref === m.ref) return this.openPin(story.pinNow);
        return e && this.openSource(e, m.startLine, m.endLine, { viewColumn: vscode.ViewColumn.Beside });
      }
      case 'voice': return conf.update('voice.enabled', m.on === true, vscode.ConfigurationTarget.Global);
      case 'rate': return VOICE_SPEEDS.includes(m.rate) && conf.update('voice.speed', m.rate, vscode.ConfigurationTarget.Global);
      case 'voiceSettings': return this.openAiPane();
      case 'retry': return this.draftRequest && this.prepareExplore(this.draftRequest.asked[0], { ...this.draftRequest.asked[1], retry: true });
    }
  }
  // Result files the reader attached. They wait in the Ask pane until a story uses them.
  async addResults(uris) {
    const picked = uris?.length ? uris : await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: true, openLabel: 'Add to the story', title: 'Result files or run folders', filters: { Results: ['csv', 'tsv', 'json', 'jsonl', 'ndjson', 'txt', 'log', 'md'] } });
    if (!picked?.length) return;
    this.wt.attachments = [...new Set([...this.wt.attachments, ...picked.map(u => u.fsPath)])].slice(0, 12);
    if (!this.inExplore()) await this.returnToExplore();
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
  }
  removeResult(index) {
    this.wt.attachments = this.wt.attachments.filter((_, i) => i !== index);
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
  }
  async configureAgent() {
    return this.openAiPane();
  }
  getAgentConfig() {
    const endpoint = this.context.globalState?.get('agentReview.endpoint') || '';
    const model = this.context.globalState?.get('agentReview.model') || '';
    return { endpoint, model, configured: !!(endpoint && model) };
  }
  // The selection as the file has it now: the same words if they only moved, else what stands in their place.
  async selectionNow(target) {
    if (target.side === 'old') return target;
    const doc = await vscode.workspace.openTextDocument(Uri.file(path.join(target.root, target.rel))).then(d => d, () => null);
    if (!doc) return target; // the file is gone: the words that were picked are all there is
    const text = doc.getText().replace(/\r\n/g, '\n'), words = target.selectedText;
    const place = at => { const above = text.slice(0, at).split('\n'); return { line: above.length - 1, character: above.at(-1).length }; };
    const take = (start, end) => {
      const next = captureSelectionTarget({ root: target.root, rel: target.rel, side: target.side, targetId: target.targetId, version: doc.version || 0, text, start, end, isDirty: !!doc.isDirty });
      next.sent = redactSelection(text, next.start, next.end);
      return next;
    };
    const same = take(target.start, target.end);
    if (same.selectedText === words) return same;
    const from = text.split('\n').slice(0, target.start.line).join('\n').length;
    const before = text.lastIndexOf(words, from), after = text.indexOf(words, from), far = at => Math.abs(place(at).line - target.start.line);
    const near = before < 0 || (after >= 0 && far(after) <= far(before)) ? after : before;
    return near < 0 ? same : take(place(near), place(near + words.length));
  }
  async prepareExplore(question, extra = {}) {
    const q = String(question || '').trim().slice(0, 2000);
    if (!q) {
      await this.returnToExplore();
      return null;
    }
    let curTarget = extra.target || this.wt.target;
    const targetKey = extra.cid ? `cid:${extra.cid}`
      : extra.scope === 'project' ? 'project'
      : curTarget?.kind === 'selection' ? `selection:${curTarget.targetId}`
      : 'feature';
    let previous = extra.previous || null;
    if (!previous && !extra.retry && this.wt.status !== 'stale' && this.draftRequest?.sessionId === this.wt.sessionId && this.draftRequest.targetKey === targetKey) {
      const v = this.wt.view;
      const answer = v?.sections?.length
        ? v.sections.map(s => `${s.title}: ${s.text}`).join('\n\n')
        : v?.story && this.story?.script
          ? [...this.story.script.opening, ...this.story.script.pages.map(p => `${p.title}: ${p.beats.map(b => b.say).join(' ')}`)].join('\n\n')
          : '';
      if (answer) previous = { question: v.question || this.draftRequest.request.question, answer };
    }
    this.clearTour();
    this.player?.dispose();
    this.player = null;
    this.genAbort?.abort();
    this.genAbort = null;
    const told = extra.format === 'story', results = told ? [...new Set([...this.wt.attachments, ...mentionedFiles(q, [...this.folders.keys()])])] : [];
    const research = told && extra.research === true;
    if (!told) this.closeStory(); // the next story takes over the tab instead
    const search = this.searchId = crypto.randomUUID();
    const asked = [question, previous ? { ...extra, previous } : extra];
    this.lastAsked = asked;
    const ledger = createLedger();
    const targets = [];
    const redacted = new Map();

    const change = extra.cid && await this.resolveChange(extra.cid);
    if (this.searchId !== search) return;
    // The change was decided since its answer: a question that follows is about the code as it is now.
    if (extra.cid && !change && previous && !extra.retry) return this.prepareExplore(question, { ...extra, cid: undefined, previous });
    if (extra.cid && !change) {
      this.searchId = null;
      this.enterExplore({ mode: 'change' });
      this.wt.status = 'stale';
      this.wt.view = { title: 'Change updated', question: q, explanation: 'Return to review and ask about the latest change.' };
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
      return null;
    }
    if (change) targets.push(changeTarget(change, ledger));
    this.enterExplore({ mode: extra.cid ? 'change' : 'explore' }); // before the search: the reader may leave while it runs
    if (extra.ask) {
      this.wt.status = 'waiting';
      this.wt.staleReason = null;
      this.wt.view = { title: q, question: q, cid: extra.cid, explanation: research ? 'Researching. This can take several minutes.' : extra.scope === 'project' ? 'Looking at the file list' : 'Looking for the code' };
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
    }
    if (!extra.cid && curTarget && curTarget.kind === 'selection' && curTarget.selectedText) {
      curTarget = await this.selectionNow(curTarget);
      if (this.searchId !== search) return;
      if (!extra.target) this.wt.target = curTarget;
      const e1 = ledger.issue({ id: 'e1', kind: 'source', root: curTarget.root, rel: curTarget.rel, side: curTarget.side, startLine: curTarget.startLine, endLine: curTarget.endLine, startChar: curTarget.start.character, endChar: curTarget.end.character || null, text: curTarget.selectedText });
      if (curTarget.sent) redacted.set(e1.id, curTarget.sent);
      targets.push({ targetId: curTarget.targetId, kind: 'selection', label: curTarget.label, evidenceIds: [e1.id] });
    } else if (!extra.cid && extra.scope !== 'project' && !research) { // an agent finds the code itself, if the question is about code at all
      // Discover relevant files locally from workspace roots.
      const files = await sourceTexts(this.projectSources());
      let cands = discoverCandidates(q, files);
      if (!cands.length && previous) cands = discoverCandidates(`${q} ${previous.question}`, files);
      const picked = cands.slice(0, 5);
      const eIds = [];
      picked.forEach(cand => {
        const src = files.find(f => f.root === cand.root && f.rel === cand.rel);
        if (!src) return;
        const lines = src.text.split(/\r?\n/);
        const s = Math.max(1, (cand.line || 1) - 10);
        const e = Math.min(lines.length, (cand.line || 1) + 25);
        const excerpt = lines.slice(s - 1, e).join('\n');
        const ev = ledger.issue({ kind: 'source', root: cand.root, rootAlias: cand.rootAlias, rel: cand.rel, side: 'new', startLine: s, endLine: e, text: excerpt });
        redacted.set(ev.id, redactSelection(src.text, { line: s - 1, character: 0 }, { line: e - 1, character: lines[e - 1].length }));
        eIds.push(ev.id);
      });
      const root0 = (picked[0] && picked[0].root) || [...this.folders.keys()][0] || '';
      const ft = captureFeatureTarget({ root: root0, question: q, trigger: picked[0] ? picked[0].symbol : q });
      targets.push({ targetId: ft.targetId, kind: 'feature', label: q.slice(0, 60), evidenceIds: eIds });
    }

    // Results moved, so the edits waiting for review are the first suspects.
    if (results.length && !change && curTarget?.kind !== 'selection') for (const c of this.changes.slice(0, 12)) targets.push(changeTarget(c, ledger));

    if (this.searchId !== search) return;
    if (extra.reason) attachReason(ledger, { kind: extra.reason.kind || 'requirement', text: extra.reason.text });
    const mode = extra.cid ? 'change' : (curTarget && curTarget.kind === 'selection' ? 'selection' : 'feature');
    const built = buildWalkthroughRequest({ mode, question: q, targets, ledger, previous, redacted });
    if (!built.ok) {
      this.wt.status = 'error';
      this.wt.view = { title: 'Could not build request', question: q, explanation: built.error, canRetry: true };
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
      return built;
    }
    // A story starts before the edit, so it also gets the code the edit sits in.
    const around = told && change && built.request.evidence.length ? await readLines(canonicalRoot(change.root), change.path) : null;
    if (this.searchId !== search) return;
    if (around) {
      const size = v => Buffer.byteLength(JSON.stringify(v), 'utf8'), clean = redactText(around.join('\n'), true).text.split('\n');
      // 300 bytes for what goes around the lines: their numbers, the id and so on.
      const room = Math.min(MAX_EVIDENCE_BYTES - size(built.request.evidence) - size(built.request.previous || ''), MAX_PROMPT_BYTES - built.stats.bytes) - 300 - 2 * size(change.path);
      const { newStart, newEnd } = change.hunk;
      let from = Math.max(1, newStart - STORY_CONTEXT_LINES), to = Math.min(around.length, newEnd + STORY_CONTEXT_LINES);
      let bytes = clean.slice(from - 1, to).reduce((n, line) => n + size(line), 0);
      // What does not fit is left out from the far ends, so the code nearest to the change stays.
      while (from <= to && (built.stats.totalLines + to - from + 1 > MAX_EVIDENCE_LINES || bytes > room)) bytes -= size(clean[newStart - from >= to - newEnd ? from++ - 1 : to-- - 1]);
      if (from <= to) {
        const { id } = ledger.issue({ kind: 'source', root: change.root, rel: change.path, side: 'new', startLine: from, endLine: to, text: around.slice(from - 1, to).join('\n') });
        built.request.evidence.push({ ...ledger.toPublic().find(e => e.id === id), text: clean.slice(from - 1, to).join('\n') });
      }
    }
    const cfg = this.getAgentConfig();
    const explCfg = this.explanationConfig();
    const defaultDest = cfg.configured && explCfg.chain?.[0] === 'openai'
      ? cfg.endpoint
      : (activeDefaultLabel(explCfg) || cfg.endpoint || null);
    const preview = buildScopePreview({ endpoint: defaultDest, model: explCfg.chain?.[0] === 'openai' ? cfg.model : (explCfg.chain?.length ? null : cfg.model || null), request: built.request, stats: built.stats });
    this.draftRequest = { cid: extra.cid, sessionId: this.wt.sessionId, targetKey, request: built.request, stats: built.stats, ledger, preview, results, asked, ...(told ? { format: 'story' } : {}), ...(research ? { research } : {}), ...(extra.scope === 'project' ? { scope: 'project' } : {}) };
    if (extra.ask && (built.request.evidence.length || results.length || research || extra.scope === 'project')) return this.answerQuestion(this.draftRequest);
    this.wt.status = 'preview';
    this.wt.view = { title: 'Scope preview', cid: extra.cid, explanation: built.request.evidence.length ? undefined : 'No matching code found. Try a symbol name or select code in the editor.', scopePreview: this.sendablePreview(this.draftRequest), configured: cfg.configured };
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
    return preview;
  }
  clearTour() {
    this.activeTour = null;
    this.hideTour();
  }
  // Takes the tour out of the editor; it can be opened again while activeTour is set.
  hideTour() {
    this.voice.stop();
    this.tourThread?.dispose();
    this.tourThread = null;
    this.runtime?.endTour();
    void vscode.commands.executeCommand('setContext', 'agentReview.tourActive', false);
  }
  async startAnswerTour(draft, answer) {
    const stops = sourceStops(draft, answer, new Set([...this.folders.keys()].map(canonicalRoot)));
    const rt = stops.length && this.ensureRuntime();
    if (!rt) {
      this.wt.status = 'error';
      this.wt.view = { ...answer, explanation: this.runtimeError || 'No matching workspace source. Select the code and ask again.', canRetry: true };
      this.wt.bumpRevision();
      return this.sidebar.postWalkthrough(this.wt.project());
    }
    const steps = stops.map((st, i) => {
      const file = Uri.file(st.file);
      return { path: st.ev.rel, uri: (st.ev.side === 'old' ? this.baseUri(file) : file).toString(),
        start: st.start, end: st.end, title: st.title, note: `${i + 1}/${stops.length} · ${st.title}`, explain: [st.explanation] };
    });
    this.activeTour = { answer, stops, steps, index: 0 };
    if (this.inExplore()) return this.openTour();
    vscode.window.setStatusBarMessage('Walkthrough ready in the Ask tab', 5000);
  }
  async openTour() {
    const { answer, steps, index } = this.activeTour;
    this.closeReading();
    this.runtime.actions.tour.start(answer.title, steps);
    return this.showAnswerStop(index, !this.activeTour.paused);
  }
  showTourThread(uri, st, idx, total) {
    this.tourThread?.dispose();
    if (!vscode.comments) return;
    const links = [];
    if (idx > 0) links.push('[$(arrow-left) Previous](command:agentReview.tourPrevious)');
    if (idx + 1 < total) links.push('[Next $(arrow-right)](command:agentReview.tourNext)');
    if (this.cfg('voice.enabled', false)) links.push(this.activeTour?.paused ? '[$(play) Resume](command:agentReview.tourPause)' : '[$(debug-pause) Pause](command:agentReview.tourPause)');
    if (this.cfg('voice.enabled', false)) links.push(`[$(dashboard) ${this.voiceSpeed()}x](command:agentReview.voiceSpeed)`);
    links.push(idx + 1 === total ? '[Finish](command:agentReview.tourEnd)' : '[End](command:agentReview.tourEnd)');
    // Only fixed navigation links are trusted. Explanation text is always literal.
    const controls = new vscode.MarkdownString(links.join('  |  '), true);
    controls.isTrusted = { enabledCommands: ['agentReview.tourNext', 'agentReview.tourPrevious', 'agentReview.tourPause', 'agentReview.voiceSpeed', 'agentReview.tourEnd'] };
    const line = Math.max(0, st.start - 2);
    const thread = this.tourThread = this.comments().createCommentThread(uri, new Range(line, 0, line, 0), [
      { body: st.explanation, mode: vscode.CommentMode.Preview, author: { name: st.title } },
      { body: controls, mode: vscode.CommentMode.Preview, author: { name: 'Walkthrough' } },
    ]);
    thread.label = `Step ${idx + 1} of ${total} · ${st.location}`;
    thread.canReply = false;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
  }
  // With replay off, the stop is only shown again: a pause stays a pause, and the voice reads on.
  async showAnswerStop(idx, replay = true) {
    const tour = this.activeTour;
    if (!tour || !tour.stops[idx]) return;
    const { answer, stops, steps } = tour, st = stops[idx];
    const uri = Uri.parse(steps[idx].uri);
    const current = () => this.activeTour === tour && tour.index === idx && this.inExplore();
    // Moving cuts off the narration at once, and plays the tour again if it was paused.
    if (replay) { this.voice.cut(); tour.paused = false; }
    tour.index = idx;
    try {
      if (![...this.folders.keys()].some(root => canonicalRoot(root) === st.ev.root) || !isWithinRoot(st.ev.root, st.file)) throw new Error('Source moved outside the workspace.');
      const doc = await vscode.workspace.openTextDocument(uri);
      if (!current()) return;
      if (!matchesSource(doc, st.ev)) throw new Error('The source has changed.');
      const version = doc.version;
      await this.runtime.actions.goToStep(idx);
      if (!current()) return;
      if (doc.version !== version) throw new Error('The source has changed.');
      this.showTourThread(uri, st, idx, stops.length);
      await vscode.commands.executeCommand('setContext', 'agentReview.tourActive', true);
      if (!current()) return;
    } catch (error) {
      if (!current()) return;
      this.clearTour();
      this.wt.status = 'stale';
      this.wt.view = { title: 'Walkthrough paused', explanation: `${st.location} · ${error.message} Select the current code and ask again.` };
      this.wt.bumpRevision();
      return this.sidebar.postWalkthrough(this.wt.project());
    }
    this.wt.status = 'ready';
    this.wt.staleReason = null;
    this.wt.view = {
      currentStopId: st.id || 'step-' + idx,
      location: st.location,
      question: answer.question, cid: answer.cid, provider: answer.provider, providerId: answer.providerId,
      fallbackFrom: answer.fallbackFrom, excerpt: answer.excerpt, sections: answer.sections, steps: answer.steps,
      diagram: answer.diagram, quiz: answer.quiz, followUps: answer.followUps,
      filesRead: answer.reads?.map(r => r.label),
      title: answer.title,
      stopTitle: st.title,
      stopIndex: idx,
      stopTotal: stops.length,
      from: st.from,
      explanation: st.explanation,
      what: st.what,
      need: st.need,
      choice: st.choice,
      recap: idx === stops.length - 1 ? answer.recap : undefined,
      blocks: st.blocks || [],
      checks: st.checks || [],
    };
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
    if (replay) void this.narrate(tour, idx);
  }
  // Reads the stop aloud. With autoplay on, a stop heard to the end moves the tour on.
  async narrate(tour, idx) {
    // Called without awaiting, so the tour may have moved or paused since.
    const playing = () => this.activeTour === tour && tour.index === idx && !tour.paused && this.inExplore();
    // An unset value means a test host; the editor always supplies the default.
    if (!this.cfg('voice.enabled', false) || !playing()) return;
    const st = tour.stops[idx];
    const opts = await this.voiceOptions(message => vscode.window.setStatusBarMessage(`Vetted: ${message}`, 8000));
    if (!playing()) return;
    if (opts.engine === 'openrouter' && !opts.apiKey) vscode.window.setStatusBarMessage('Vetted: using the local voice. Add an OpenRouter key in the AI tab to use OpenRouter.', 5000);
    if (opts.apiKey && idx === 0) vscode.window.setStatusBarMessage('Vetted: getting the voice from OpenRouter…', 5000); // a long stop can take ten seconds
    const clip = tour.clip = {}; // what is being read now
    const words = s => `${s.title}. ${s.explanation}`;
    const reading = this.voice.speak(words(st), opts);
    this.voice.prepare(tour.stops.slice(idx + 1, idx + 3).map(words), opts); // so that Next is heard at once
    const heard = await reading;
    if (tour.clip === clip) tour.clip = null;
    if (heard && playing() && this.cfg('voice.autoplay', false) && idx + 1 < tour.stops.length) return this.showAnswerStop(idx + 1);
  }
  // Pause stops the voice and leaves you free to look around. Resume goes back
  // to the stop the tour was on and reads it again from the start.
  async tourPause() {
    const tour = this.activeTour;
    if (!tour) return;
    if (tour.paused) return this.showAnswerStop(tour.index);
    tour.paused = true;
    this.voice.cut();
    this.showTourThread(Uri.parse(tour.steps[tour.index].uri), tour.stops[tour.index], tour.index, tour.stops.length);
  }
  // Settings files can hold any number, so it is kept to what the voices can do.
  voiceSpeed() {
    return Math.min(3, Math.max(0.5, Number(this.cfg('voice.speed', 1)) || 1));
  }
  async pickVoiceSpeed() {
    const now = this.voiceSpeed();
    const pick = await vscode.window.showQuickPick(VOICE_SPEEDS.map(x => ({ label: `${x}x`, description: x === now ? 'now' : '', value: x })), { title: 'Walkthrough voice speed' });
    if (pick) await vscode.workspace.getConfiguration('agentReview').update('voice.speed', pick.value, vscode.ConfigurationTarget.Global);
  }
  // A stop being read starts over at the new speed. One that is paused or finished stays quiet.
  voiceSpeedChanged() {
    const tour = this.activeTour;
    if (!tour) return;
    if (this.tourThread) this.showTourThread(Uri.parse(tour.steps[tour.index].uri), tour.stops[tour.index], tour.index, tour.stops.length);
    if (tour.clip && !tour.paused) void this.narrate(tour, tour.index);
  }
  async voiceKey() {
    // Without a readable key, the local voice reads instead.
    return this.context.secrets ? this.context.secrets.get(VOICE_KEY).catch(err => { this.log(`Voice key: ${err.message}`); return null; }) : null;
  }
  async voiceOptions(onError) {
    const engine = this.cfg('voice.engine', 'local');
    return {
      engine,
      speed: this.voiceSpeed(),
      apiKey: engine === 'openrouter' ? await this.voiceKey() : null,
      localVoice: this.cfg('voice.localVoice', ''),
      model: this.cfg('voice.openRouterModel', ''),
      voice: this.cfg('voice.openRouterVoice', ''),
      onError: message => { this.log(`Voice: ${message}`); onError(message); },
    };
  }
  async allowOpenRouterVoice() {
    return await vscode.window.showWarningMessage('With the OpenRouter voice, each tour stop\'s explanation of your code is sent to OpenRouter to be read aloud. Known secrets are removed first. The local voice sends nothing.', { modal: true }, 'Use OpenRouter') === 'Use OpenRouter';
  }
  // Settings from the voice card of the AI tab. A blank field goes back to its default.
  // The key is kept in the editor's secret storage, never in settings.
  async saveVoice(msg) {
    const text = v => typeof v === 'string' ? v.trim() : '';
    const engine = msg.engine === 'openrouter' ? 'openrouter' : 'local', key = text(msg.apiKey);
    if (engine === 'openrouter') {
      if (!key && !await this.voiceKey()) { this.aiNotice = 'Enter an OpenRouter API key first.'; return false; }
      if (this.cfg('voice.engine', 'local') !== 'openrouter' && !await this.allowOpenRouterVoice()) { this.aiNotice = 'Voice settings not changed.'; return false; }
      if (key) await this.context.secrets.store(VOICE_KEY, key);
    }
    const conf = vscode.workspace.getConfiguration('agentReview');
    const model = text(msg.model) || undefined;
    // A blank voice is a choice of its own for a model that has none, so only a blank model resets it.
    for (const [name, value] of [['engine', engine], ['localVoice', text(msg.localVoice) || undefined], ['openRouterModel', model], ['openRouterVoice', model && text(msg.voice)]]) {
      if (this.cfg(`voice.${name}`) !== value) await conf.update(`voice.${name}`, value, vscode.ConfigurationTarget.Global);
    }
    this.aiNotice = 'Voice settings saved.';
    return true;
  }
  // Reads one fixed sentence, with nothing from the project in it.
  async playVoiceSample() {
    if (this.activeTour && !this.activeTour.paused) await this.tourPause();
    const sample = this.voiceSample = {};
    const opts = await this.voiceOptions(message => { this.aiNotice = message; });
    await this.postAiState();
    if (this.voiceSample !== sample) return;
    await this.voice.speak('This is how your walkthroughs will sound.', opts);
    if (this.voiceSample !== sample) return;
    this.voiceSample = null;
    return this.postAiState();
  }
  // ---- Pictures in stories: an image model reached with the voice's key ----
  // Settings files can hold anything.
  imageSettings() {
    const model = this.cfg('images.model', DEFAULT_MODEL), style = this.cfg('images.style', 'auto'), most = Number(this.cfg('images.perStory', 3));
    return {
      model: (typeof model === 'string' && model.trim()) || DEFAULT_MODEL,
      style: Object.hasOwn(STYLES, style) ? style : 'auto',
      perStory: Number.isFinite(most) ? Math.min(8, Math.max(1, Math.round(most))) : 3,
    };
  }
  picturesAllowed() { return this.context.globalState?.get(PICTURES_CONSENT) === true; }
  // null when stories get no pictures. Everything that asks OpenRouter or Openverse for one reads this first.
  async imageOptions() {
    const apiKey = this.cfg('images.enabled', false) === true && this.picturesAllowed() && await this.voiceKey();
    if (!apiKey) return null;
    const { perStory, ...settings } = this.imageSettings();
    return { apiKey, ...settings, most: perStory };
  }
  async listImageModels() {
    if (!this.imageModels?.length) this.imageModels = await openRouterImageModels().catch(err => { this.log(`Picture models: ${err.message}`); return []; });
    return this.imageModels;
  }
  // A message for the story tab. The tab shows no notices until the story has begun, so the status bar says it too.
  storyNotice(story, text) {
    if (this.story !== story) return;
    this.storyTab?.send({ type: 'notice', text });
    vscode.window.setStatusBarMessage(`Vetted: ${text}`, 8000);
  }
  // A picture that cannot be made never stops a story. After two failures in a row no more are asked for.
  async paintPicture(story, art, signal) {
    if (story.unpainted >= 2 || !await this.imageOptions()) return null;
    const { spent = 0, dearest = 0 } = story; // the next one is taken to cost as much as the dearest so far
    if (spent + dearest > MOST_SPEND) { this.log(`Picture: not asked for, this story's pictures cost $${spent.toFixed(2)} already`); return null; }
    const models = await this.listImageModels(), options = await this.imageOptions(); // read last: they may have been switched off meanwhile
    if (!options) return null;
    // Counted before it is sent: a story closed while it is painted is saved with it, and it is paid for all the same.
    const held = dearest || UNPRICED;
    spend(story, held);
    let picture;
    try {
      picture = await openRouterPicture(art, { ...options, models }, signal);
    } catch (err) {
      if (signal.aborted) throw err;
      if ('final' in err) spend(story, -held); // refused, so nothing was painted
      else if (err.cost !== undefined) spend(story, err.cost - held);
      this.log(`Picture: ${err.message}`);
      story.unpainted = err.final ? 2 : (story.unpainted || 0) + 1;
      if (!story.pictureNotice && this.story === story) {
        story.pictureNotice = true;
        this.storyNotice(story, `${err.message}. Drawing by hand instead.`);
      }
      return null;
    }
    const cost = picture.cost ?? UNPRICED;
    Object.assign(story, { unpainted: 0, dearest: Math.max(story.dearest || 0, cost) });
    spend(story, cost - held);
    await this.locateDiagram(story, picture, art, signal);
    return picture;
  }
  // Puts the boxes of the parts on the picture. Without them it is still shown, and the pen marks only the whole.
  async locateDiagram(story, picture, art, signal) {
    const options = await this.imageOptions();
    if (!options || story.spent >= MOST_SPEND) return;
    try {
      const { boxes, cost } = await locateParts(picture, art, options.apiKey, signal);
      spend(story, cost);
      picture.boxes = boxes;
    } catch (err) {
      if (signal.aborted) throw err;
      spend(story, err.cost ?? UNPRICED_LOOK);
      this.log(`Picture parts: ${err.message}`);
    }
  }
  // One stock per window, shared by all stories and projects.
  get stock() { return this.openverse ||= createStock(path.join(this.context.globalStorageUri.fsPath, 'stock'), () => this.searchKey()); }
  async searchKey() {
    const kept = await this.context.secrets?.get(SEARCH_KEY);
    return kept ? JSON.parse(kept) : null;
  }
  // An ordinary object from Openverse. Its failures are counted apart from those of diagrams.
  async findObject(story, want, signal) {
    if (!await this.imageOptions()) return null;
    // Only a new choice costs anything, so a saved picture is shown also past the limit.
    const choose = async (pictures, wanted, signal) => {
      const options = await this.imageOptions();
      if (!options || story.spent >= MOST_SPEND) throw NOT_ASKED;
      const { pick, cost } = await choosePicture(pictures, wanted, options.apiKey, signal).catch(err => { spend(story, err.cost ?? UNPRICED_LOOK); throw err; });
      spend(story, cost);
      return pick;
    };
    try {
      const picture = await this.stock.find(want, choose, signal, async () => { if (story.unfound >= 2 || !await this.imageOptions()) throw NOT_ASKED; }); // after giving up, saved ones are still shown
      if (!(story.unfound >= 2)) story.unfound = 0;
      return picture;
    } catch (err) {
      if (signal.aborted) throw err;
      if (err === NOT_ASKED) return null;
      this.log(`Object "${want.name}": ${err.message}`);
      story.unfound = err.limit || err.final ? 2 : (story.unfound || 0) + 1;
      if (err.limit) {
        const more = await this.searchKey().catch(() => null)
          ? 'If you used Get more searches in the AI tab, click the link in the email from Openverse.'
          : 'You can use Get more searches under Story pictures in the AI tab.';
        this.storyNotice(story, `Openverse has no more searches for now, so the rest is drawn by hand. ${more}`);
      }
      return null;
    }
  }
  // Says yes or no to what pictures send. No switches them off.
  async allowPictures() {
    const yes = await vscode.window.showWarningMessage('Use pictures in stories?', { modal: true, detail: `A story can then paint diagrams of your project and find pictures of everyday things.

OpenRouter gets: a brief for each diagram, with real names from your code, the title and art direction of the story, and the title and narration of its page; the painted diagram, to find its parts; and a few candidate pictures with what they should show, to choose from.

Openverse gets: a few search words chosen by the AI.

The AI writes these from your code, result files and question. Known secrets are removed first. OpenRouter charges credits for all of this. One story stops asking at about 50 cents.` }, 'Use pictures') === 'Use pictures';
    if (yes) await this.context.globalState?.update(PICTURES_CONSENT, true);
    else if (this.cfg('images.enabled', false) === true) await vscode.workspace.getConfiguration('agentReview').update('images.enabled', undefined, vscode.ConfigurationTarget.Global);
    return yes;
  }
  // Openverse has no sign-up page: the email is sent there, and a link comes back by mail. Neither it nor the key is shown or logged.
  async getSearches(typed) {
    const email = typeof typed === 'string' ? typed.trim() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { this.searchError = 'Enter an email address.'; return; }
    if (this.registering) return; // pressed twice
    this.registering = true;
    const key = await register(email).catch(err => {
      this.log(`Openverse registration failed${err.status ? ` (HTTP ${err.status})` : ''}`);
      this.searchError = err.status === 400 ? 'Openverse did not accept that. Check the email address, or try again later.' : 'Openverse could not be reached. Try again later.';
    });
    this.registering = false;
    if (!key) return;
    await this.context.secrets.store(SEARCH_KEY, JSON.stringify(key));
    this.aiNotice = 'Openverse sent you an email. Click the link in it to get more searches.';
  }
  // Settings from the pictures card of the AI tab.
  async saveImages(msg) {
    const text = v => typeof v === 'string' ? v.trim() : '';
    const on = !!msg.enabled, key = text(msg.apiKey);
    if (on) {
      if (!key && !await this.voiceKey()) { this.aiNotice = 'Enter an OpenRouter API key first.'; return; }
      const was = this.cfg('images.enabled', false) === true;
      if ((!was || !this.picturesAllowed()) && !await this.allowPictures()) { this.aiNotice = was ? 'Pictures are switched off.' : 'Picture settings not changed.'; return; }
    }
    if (key) await this.context.secrets.store(VOICE_KEY, key);
    const conf = vscode.workspace.getConfiguration('agentReview');
    for (const [name, value, allowed, fallback] of [
      ['enabled', on, true, false],
      ['model', text(msg.model) || undefined, true],
      ['style', msg.style, msg.style === 'auto' || Object.hasOwn(STYLES, msg.style), 'auto'],
      ['perStory', msg.perStory, Number.isInteger(msg.perStory) && msg.perStory >= 1 && msg.perStory <= 8, 3],
    ]) {
      if (allowed && this.cfg(`images.${name}`, fallback) !== value) await conf.update(`images.${name}`, value, vscode.ConfigurationTarget.Global);
    }
    this.aiNotice = 'Picture settings saved.';
  }
  async setVoiceKey() {
    if (!await this.allowOpenRouterVoice()) return;
    const key = await vscode.window.showInputBox({ title: 'OpenRouter API key for tour narration', password: true, ignoreFocusOut: true, placeHolder: 'sk-or-...' });
    if (!key || !key.trim()) return;
    await this.context.secrets.store(VOICE_KEY, key.trim());
    await vscode.workspace.getConfiguration('agentReview').update('voice.engine', 'openrouter', vscode.ConfigurationTarget.Global);
    return this.postAiState();
  }
  async sendGenerateRequest() {
    const draft = this.draftRequest;
    if (!draft || !draft.request) return;
    const cfg = this.getAgentConfig();
    if (!cfg.configured) {
      await this.configureAgent();
      return;
    }
    if (this.genAbort) this.genAbort.abort();
    const ac = new AbortController();
    this.genAbort = ac;
    this.wt.beginRequest({ scopeId: draft.request.scopeId, requestId: draft.request.requestId, target: this.wt.target, evidence: draft.ledger.all() });
    this.wt.view = { title: draft.request.question, explanation: 'Waiting for the model explanation…' };
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());

    const apiKey = this.context.secrets ? await this.context.secrets.get(`agentReview.key:${cfg.endpoint}`) : null;
    const res = await generateWalkthrough({
      endpoint: cfg.endpoint, model: cfg.model, apiKey,
      request: draft.request, ledger: draft.ledger, signal: ac.signal,
    });
    if (this.genAbort !== ac || ac.signal.aborted || this.draftRequest !== draft) return;
    this.genAbort = null;
    if (!res.ok) {
      this.wt.status = 'error';
      this.wt.view = { title: 'Explanation failed', question: draft.request.question, explanation: res.error, canRetry: true, scopePreview: draft.preview, configured: true };
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
      return res;
    }
    if (res.kind === 'needsEvidence') {
      this.wt.status = 'local';
      this.wt.view = { title: 'More context requested', explanation: res.answer.requests.map(r => `${r.query}: ${r.reason}`).join(' · '), scopePreview: draft.preview, configured: true };
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
      return res;
    }
    await this.startAnswerTour(draft, res.answer);
    return res;
  }
  async copyManualRequest() {
    const draft = this.draftRequest;
    if (!draft || !draft.request) return null;

    const json = JSON.stringify(draft.request, null, 2);
    if (vscode.env && vscode.env.clipboard) await vscode.env.clipboard.writeText(json);
    vscode.window.setStatusBarMessage('Copied walkthrough request JSON to clipboard', 3500);
    return json;
  }
  async showMap(focusId) {
    const focus = typeof focusId === 'string' && focusId ? focusId : undefined;
    if (!focus) this.enterExplore({ fresh: true, mode: 'explore' });
    const search = this.searchId = crypto.randomUUID();
    const rt = this.ensureRuntime();
    if (!rt) return null;
    if (!focus || !rt.map.scopedView(focus)) await rt.map.show({});
    if (this.searchId !== search) return;
    const sv = rt.map.scopedView(focus);
    if (sv) {
      this.wt.view = {
        currentStopId: sv.focusId || 'map',
        title: `Project map (${sv.totalNodes} nodes${sv.hasCycle ? ' · cycle detected' : ''})`,
        blocks: [{ id: 'map-scoped', type: 'route', label: 'Current node and neighbors', refs: [], nodes: sv.nodes.map(n => ({ id: n.id, label: n.label })), edges: sv.edges.map(e => ({ from: e.from, to: e.to, kind: e.cycle ? 'uncertain' : 'import', label: e.cycle ? `${e.label} (cycle)` : e.label, refs: [] })) }],
      };
      this.wt.status = 'ready';
      this.wt.bumpRevision();
      this.sidebar.postWalkthrough(this.wt.project());
    }
    return sv;
  }
  async importExample(rawText) {
    let text = rawText;
    if (text === undefined && typeof vscode.window.showInputBox === 'function') {
      text = await vscode.window.showInputBox({ prompt: 'Paste a version-1 example JSON block (nothing executes)' });
    }
    if (!text) return null;
    const res = validateExampleImport(text);
    if (!res.ok) {
      vscode.window.showWarningMessage(`Import rejected: ${res.error}`);
      return res;
    }
    const previewId = `imp-${Date.now()}`;
    this.importDraft = { id: previewId, preview: { id: previewId, ...res.preview }, block: res.block };
    this.enterExplore({ fresh: true, mode: 'explore' });
    const proj = { ...this.wt.project(), importPreview: this.importDraft.preview };
    this.sidebar.postWalkthrough(proj);
    return res;
  }
  confirmImport(previewId) {
    if (!this.importDraft || (previewId && this.importDraft.id !== previewId)) return false;
    this.clearTour();
    const block = this.importDraft.block;
    this.importDraft = null;
    if (this.player) this.player.dispose();
    if (block.type === 'trace') {
      this.player = new PlaybackController(block, {
        questionsEnabled: this.wt.questionsEnabled,
        onUpdate: tproj => {
          this.wt.view = { currentStopId: tproj.frameId, title: block.label, trace: tproj };
          this.wt.status = tproj.playing ? 'playing' : 'ready';
          this.wt.bumpRevision();
          this.sidebar.postWalkthrough(this.wt.project());
        },
      });
      this.wt.view = { currentStopId: this.player.currentFrame().id, title: block.label, trace: this.player.project() };
    } else {
      this.player = null;
      this.wt.view = { currentStopId: block.id, title: block.label, blocks: [block] };
    }
    this.wt.status = 'ready';
    this.wt.bumpRevision();
    this.sidebar.postWalkthrough(this.wt.project());
    return true;
  }
  discardImport() {
    this.importDraft = null;
    this.sidebar.postWalkthrough(this.wt.project());
  }
  async copyExample() {
    const block = this.player && this.player.origTrace;
    const json = block && copyExampleJson(block);
    if (!json) return null;
    if (vscode.env && vscode.env.clipboard) await vscode.env.clipboard.writeText(json);
    vscode.window.setStatusBarMessage('Copied standalone example JSON (no source links or paths)', 3500);
    return json;
  }
  // The page sends the position in the list it was shown, never a path.
  async openRead(index) {
    const r = Number.isInteger(index) ? (this.activeTour?.answer || this.story)?.reads?.[index] : null;
    if (r) return this.openSource(r, r.startLine, r.endLine);
  }
  // Opens code that was shown to the model, if its folder is still part of this window.
  async openSource({ root, rel, side }, startLine, endLine, where) {
    const file = path.join(root, rel);
    if (![...this.folders.keys()].some(r => canonicalRoot(r) === root) || !isWithinRoot(root, file)) return;
    const uri = Uri.file(file), doc = await vscode.workspace.openTextDocument(side === 'old' ? this.baseUri(uri) : uri);
    const inFile = n => Math.min(doc.lineCount, Math.max(1, Math.round(n) || 1)), last = inFile(endLine);
    await vscode.window.showTextDocument(doc, { selection: new Range(inFile(startLine) - 1, 0, last - 1, doc.lineAt(last - 1).text.length), preview: true, ...where });
  }
  async tourNav(action) {
    if (action === 'end') return this.resumeReview({ end: true });
    if (this.activeTour) return this.showAnswerStop(this.activeTour.index + (action === 'next' ? 1 : -1));
  }
  onSidebarReady(instanceId) {
    this.wt.onReady({ activeRoots: [...this.folders.keys()], viewInstanceId: instanceId });
    const w = this.wt;
    if (w.mode === 'inbox' && !w.resume && !w.presentation && !w.pendingRequest && !w.view && !w.staleReason) return null;
    return w.project();
  }
  onSidebarHide(instanceId) {
    this.cancelExplanation();
    this.wt.onHide({
      stopId: this.wt.view && this.wt.view.currentStopId || null,
      frameId: this.wt.view && this.wt.view.frameId || null,
      revealed: !!(this.wt.view && this.wt.view.revealed),
      reminder: this.wt.view && this.wt.view.reminder || '',
      question: this.wt.view && this.wt.view.title || '',
    });
    if (this.player) this.player.onHide();
    this.wt.disposeView(instanceId);
  }
  onSidebarDispose(instanceId) {
    this.cancelExplanation();
    for (const ac of this.aiTestAborts.values()) ac.abort();
    this.aiTestAborts.clear();
    this.wt.disposeView(instanceId);
  }
  async handleWalkthrough(msg, instanceId) {
    if (!msg || typeof msg.action !== 'string') return;
    const launch = msg.action === 'setMode' || msg.action === 'openChange' || msg.action === 'explore' || msg.action === 'exploreSelection' || msg.action === 'resumeReview' || msg.action === 'savePresentation';
    if (!launch && msg.sessionId && msg.sessionId !== this.wt.sessionId) {
      return this.sidebar.postWalkthrough(this.wt.project());
    }
    switch (msg.action) {
      case 'setMode':
        if (msg.mode === 'explore') await this.returnToExplore();
        else if (msg.mode === 'inbox') {
          this.leaveExplore();
          this.sidebar.postWalkthrough(this.wt.project());
          this.scheduleBriefing();
        }
        return;
      case 'resumeReview':
        return this.resumeReview({ end: msg.end === true });
      case 'openChange': {
        const c = msg.cid && await this.resolveChange(msg.cid);
        if (!c) return;
        if (msg.at !== undefined && atOf(c) !== msg.at) return this.refuse();
        const target = captureHunkTarget(c);
        return this.enterExplore({ fresh: true, mode: 'change', target });
      }
      case 'exploreSelection':
        return this.exploreSelection();
      case 'enableAI':
        return this.enableAI(msg.cid);
      case 'approveAI': case 'declineAI': {
        if (msg.action === 'declineAI') return this.setCliApproval('declined', msg.cid);
        const picked = isCliId(msg.providerId) ? msg.providerId : findCli()?.id;
        return picked && this.setCliApproval(picked, msg.cid);
      }
      case 'explore':
        return this.prepareExplore(msg.question, { cid: msg.cid, ask: true, ...(msg.scope === 'project' ? { scope: 'project' } : {}), ...(msg.format === 'story' ? { format: 'story' } : {}), ...(msg.research === true ? { research: true } : {}) });
      case 'retry': {
        const asked = this.draftRequest?.asked || this.lastAsked;
        return asked && this.prepareExplore(asked[0], { ...asked[1], retry: true });
      }
      case 'showStory':
        return this.showStory();
      case 'openPin':
        return this.openPin(this.story?.pins[msg.index]);
      case 'openSaved':
        return this.openSaved(msg.id);
      case 'deleteSaved':
        return this.deleteSaved(msg.id);
      case 'addResults':
        return this.addResults();
      case 'removeResult':
        return this.removeResult(msg.index);
      case 'openWebSource':
        return this.openWebSource(msg.index);
      case 'openRead':
        return this.openRead(msg.index);
      case 'explainInDepth':
        return this.prepareExplore(msg.question || 'Explain what this change does, why it might be needed, and what could break.', { cid: msg.cid });
      case 'generate':
        return this.sendGenerateRequest();
      case 'copyRequest':
        return this.copyManualRequest();
      case 'answerStep':
        return this.tourNav(msg.delta > 0 ? 'next' : 'prev');
      case 'showStop':
        if (this.activeTour) return this.showAnswerStop(this.activeTour.index, false);
        return;
      case 'savePresentation':
        this.wt.savePresentation(msg, instanceId);
        return;
      case 'setDepth':
        this.wt.setDepth(msg.depth);
        return this.sidebar.postWalkthrough(this.wt.project());
      case 'setQuestions':
        this.wt.setQuestions(msg.enabled);
        if (this.player) this.player.setQuestions(msg.enabled);
        return this.sidebar.postWalkthrough(this.wt.project());
      case 'importExample':
        return this.importExample();
      case 'confirmImport':
        return this.confirmImport(msg.previewId);
      case 'discardImport':
        return this.discardImport();
      case 'copyExample':
        return this.copyExample();
      case 'mapFocus':
        return this.showMap(msg.nodeId);
      case 'configureAgent':
        return this.configureAgent();
      case 'play':
        if (this.player) { this.wt.view = { ...this.wt.view, trace: this.player.play() }; this.wt.status = 'playing'; this.wt.bumpRevision(); this.sidebar.postWalkthrough(this.wt.project()); }
        return;
      case 'pause':
        if (this.player) { this.wt.view = { ...this.wt.view, trace: this.player.pause() }; this.wt.status = 'ready'; this.wt.bumpRevision(); this.sidebar.postWalkthrough(this.wt.project()); }
        return;
      case 'next':
        if (this.player) this.player.next();
        else await this.tourNav('next');
        return;
      case 'prev':
        if (this.player) this.player.prev();
        else await this.tourNav('prev');
        return;
      case 'reveal':
        if (this.player) this.player.reveal(msg.choiceId);
        return;
      case 'reset':
        if (this.player) this.player.reset();
        return;
      case 'frame':
        if (this.player) {
          if (msg.viewMode) this.player.setViewMode(msg.viewMode);
          else if (msg.index !== undefined || msg.frameId) this.player.seek(msg.frameId || msg.index);
        }
        return;
      case 'cancel': {
        const running = !!(this.genAbort || this.searchId);
        const draft = this.genAbort ? this.draftRequest : null;
        const question = draft?.request.question || this.lastAsked?.[0] || this.wt.view?.question || '';
        this.searchId = null;
        if (this.genAbort) { this.genAbort.abort(); this.genAbort = null; this.closeStory(); }
        if (running) {
          this.wt.status = 'local';
          this.wt.view = {
            title: 'Cancelled',
            question,
            cid: this.lastAsked?.[1].cid,
            explanation: question,
            canRetry: !!(draft?.asked || this.lastAsked),
            scopePreview: draft ? this.sendablePreview(draft) : undefined,
            configured: this.getAgentConfig().configured,
          };
          this.wt.bumpRevision();
        }
        this.wt.cancelRequest(msg.requestId);
        return this.sidebar.postWalkthrough(this.wt.project());
      }
      case 'end':
      case 'back':
        this.clearTour();
        this.closeStory();
        this.searchId = null;
        this.genAbort?.abort();
        this.genAbort = null;
        if (msg.action === 'back' && this.wt.returnStack.length > 0) {
          this.wt.popNested();
          return this.sidebar.postWalkthrough(this.wt.project());
        }
        if (this.player) { this.player.dispose(); this.player = null; }
        this.importDraft = null;
        this.draftRequest = null;
        this.lastAsked = null;
        this.paneMode = 'inbox';
        this.wt.end();
        return this.sidebar.postWalkthrough(this.wt.project());
      default:
        return;
    }
  }
  async menu() {
    const items = [
      { label: '$(play) Start guided review', run: () => this.walkthrough() },
      { label: '$(arrow-right) Review next change', run: () => this.go(1) },
      { label: '$(warning) Jump to next risky change', run: () => this.nextRisk() },
      { label: '$(list-unordered) Open the review list', run: () => vscode.commands.executeCommand('agentReview.sidebar.focus') },
      { label: '$(check-all) Accept all', run: () => this.all('accept') },
      { label: '$(discard) Reject all', run: () => this.all('reject') },
      { label: '$(history) Undo last accept or reject', run: () => this.undo() },
      { label: '$(redo) Redo last undo', run: () => this.redo() },
      { label: '$(copy) Copy rejection feedback for agent', run: () => this.copyFeedback() },
      { label: '$(split-horizontal) Toggle inline / side-by-side diff', run: () => this.toggleSideBySide() },
      { label: `$(text-size) Text size (${this.fontSize()} px)…`, run: () => this.pickFontSize() },
      { label: '$(database) Manage review storage…', run: () => this.manageStorage() },
      { label: '$(trash) Reset review history…', run: () => this.resetHistory() },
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
  const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { r.log(e); vscode.window.showErrorMessage(`Vetted: ${e.message}`); } };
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
    explainChange: (u, k) => r.explainChange(u, k),
    visualizeChange: (u, k) => r.visualizeAt(u, k),
    exploreFeature: () => r.exploreFeature(),
    exploreSelection: () => r.exploreSelection(),
    showMap: () => r.showMap(),
    importExample: () => r.importExample(),
    configureAgent: () => r.configureAgent(),
    tourNext: () => r.tourNav('next'),
    tourPrevious: () => r.tourNav('prev'),
    tourEnd: () => r.tourNav('end'),
    tourPause: () => r.tourPause(),
    voiceSpeed: () => r.pickVoiceSpeed(),
    setVoiceKey: () => r.setVoiceKey(),
    addResults: (uri, uris) => r.addResults(uris?.length ? uris : uri && [uri]),
    hearPin: (scene, beat) => r.hearPin(scene, beat),
    resetHistory: () => r.resetHistory(),
    manageStorage: () => r.manageStorage(),
    readHere: (cid, at) => r.readHere(cid, at),
    closeReading: () => r.closeReading(),
  };
  for (const [k, fn] of Object.entries(commands)) sub(vscode.commands.registerCommand(`agentReview.${k}`, safe(fn)));
  sub(
    r.status, r.added, r.removed, r.risky, r.pinMark, r.pinHead, r.lensChanged, r.baseChanged, r.badgeChanged,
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
      if (e.contentChanges.length && r.activeTour?.steps.some(step => step.uri === e.document.uri.toString())) {
        r.clearTour();
        r.wt.invalidate('Code changed. Refresh explanation');
        r.sidebar.postWalkthrough(r.wt.project());
      }
      if (e.document.uri.scheme !== 'file') return;
      const fm = r.find(e.document.uri);
      if (fm && e.contentChanges.length) r.envChanged({ kind: 'buffer', root: fm.root, rel: fm.rel, version: e.document.version });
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
      ? [vscode.window.onDidChangeTextEditorSelection(e => { try { r.onSelection(e.textEditor); } catch (err) { r.log(err); } })]
      : []),
    vscode.window.onDidChangeActiveTextEditor(safe(async e => { r.lensChanged.fire(); await r.updateActive(); r.sidebar.update(); if (!r.inExplore()) { await r.autoOpen(e); await r.leaveFinishedDiff(); } })),
    w.onDidChangeWorkspaceFolders(safe(async e => {
      for (const f of e.removed) r.removeFolder(f.uri.fsPath);
      for (const f of e.added) await r.addFolder(f);
      await r.refresh();
    })),
    ...(typeof w.onDidChangeConfiguration === 'function'
      ? [w.onDidChangeConfiguration(safe(async e => { if (e.affectsConfiguration('agentReview')) { if (e.affectsConfiguration('agentReview.fontSize') && typeof r.sidebar.postFontSize === 'function') { r.sidebar.postFontSize(r.fontSize()); await r.postAiState(); } if (!r.cfg('explain.automatic', true)) r.cancelExplanation(); if (e.affectsConfiguration('agentReview.voice')) { if (!r.cfg('voice.enabled', false)) r.voice.stop(); if (e.affectsConfiguration('agentReview.voice.speed')) r.voiceSpeedChanged(); await r.storyVoice(); await r.postAiState(); } if (e.affectsConfiguration('agentReview.story.sounds')) r.sendSounds(); if (e.affectsConfiguration('agentReview.images') || e.affectsConfiguration('agentReview.story')) await r.postAiState(); if (!['fontSize', 'explain.automatic', 'voice', 'images', 'story'].some(k => e.affectsConfiguration(`agentReview.${k}`))) r.envChanged({ kind: 'config' }); await r.syncWorkspaceFolders(); await r.decorateAll(); } }))]
      : []),
    { dispose: () => { r.voice.stop(); r.closeStory(); r.closeReading(); r.cancelExplanation(); r.genAbort?.abort(); clearTimeout(r.announceTimer); clearTimeout(r.writeTimer); clearTimeout(r.focusTimer); if (r.player) r.player.dispose(); if (r.runtime) { r.activeTour = null; r.runtime.dispose(); } for (const k of [...r.folders.keys()]) r.removeFolder(k); } },
  );
  await safe(() => r.listSaved())();
  await safe(() => r.sweepStores())();
  for (const f of [...w.workspaceFolders || []].sort((a, b) => a.uri.fsPath.length - b.uri.fsPath.length)) await safe(() => r.addFolder(f))();
  await r.refresh();
  return r;
}

module.exports = { activate, deactivate() {} };
