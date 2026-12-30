'use strict';
const crypto = require('crypto');
const { canonicalRoot, normRel, targetFingerprint, checkEvidenceFreshness } = require('./evidence');

const randId = (n = 8) => crypto.randomBytes(n).toString('hex');
const MAX_NESTED = 5;
const MAX_QUESTION_DRAFT = 2000;
const MAX_NUMERIC_DRAFT = 64;
const MAX_CONTROL_ID = 128;
const ALLOWED_DEPTH = new Set(['answer', 'try', 'follow']);
const ALLOWED_STATUS = new Set(['local', 'preview', 'waiting', 'ready', 'playing', 'stale', 'error']);

const clampStr = (s, max) => (typeof s === 'string' ? s.slice(0, max) : '');
const clampInt = (n, min, max) => (Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : null);

class WalkthroughSession {
  constructor(opts = {}) {
    this.windowId = opts.windowId || randId(8);
    this.sessionId = randId(8);
    this.revision = 0;
    this.requestSeq = 0;
    this.generation = 0;
    this.trusted = opts.trusted !== false;
    this.roots = new Set((opts.roots || []).map(canonicalRoot));
    this.denied = new Set((opts.denied || []).map(p => normRel(p).toLowerCase()));

    this.mode = 'inbox'; // 'inbox' | 'explore' | 'change' | 'tour'
    this.status = 'local';
    this.ended = false;
    this.depth = 'answer';
    this.questionsEnabled = true;
    this.pinnedItemId = null;
    this.trialOrigin = null;
    this.seenQuestionOutcomes = new Set();

    this.target = null;
    this.targetFp = '';
    this.evidence = [];
    this.origin = null; // saved review origin (guide, focusCid, filters, expanded, scrollAnchor, controlId)
    this.returnStack = []; // capped at MAX_NESTED
    this.pendingRequest = null;
    this.view = null;
    this.staleReason = null;
    this.previousView = null; // preserved only while same authorized scope exists
    this.attachments = []; // paths of result files waiting for a question
    this.saved = []; // stories kept from before: { id, title, question, made }

    this.resume = null;
    this.lastVisibilityCycle = 0;
    this.viewInstanceId = null;
    this.presentation = null;
    this.questionDraftSeq = 0;
  }

  bumpRevision() { return ++this.revision; }

  start({ mode = 'explore', target = null, evidence = [], depth, status = 'local' } = {}) {
    this.cancelPending();
    this.sessionId = randId(8);
    this.generation++;
    this.mode = mode;
    this.status = ALLOWED_STATUS.has(status) ? status : 'local';
    this.ended = false;
    this.depth = depth && ALLOWED_DEPTH.has(depth) ? depth : (mode === 'feature' ? 'follow' : mode === 'detached' ? 'try' : 'answer');
    this.target = target;
    this.targetFp = target ? (target.fingerprint || targetFingerprint(target)) : '';
    this.evidence = Array.isArray(evidence) ? evidence.map(e => ({ ...e })) : [];
    this.view = null;
    this.previousView = null;
    this.staleReason = null;
    this.pinnedItemId = null;
    this.trialOrigin = null;
    this.resume = null;
    this.presentation = null;
    this.questionDraftSeq = 0;
    this.returnStack = [];
    this.seenQuestionOutcomes.clear();
    this.bumpRevision();
    return this.project();
  }

  setMode(mode) {
    if (mode !== 'inbox' && mode !== 'explore' && mode !== 'change' && mode !== 'tour') return this.project();
    this.mode = mode;
    if (mode !== 'inbox') this.ended = false;
    this.bumpRevision();
    return this.project();
  }

  setDepth(depth) {
    if (!ALLOWED_DEPTH.has(depth)) return false;
    this.depth = depth;
    this.bumpRevision();
    return true;
  }

  setQuestions(enabled) {
    this.questionsEnabled = !!enabled;
    this.bumpRevision();
    return this.questionsEnabled;
  }

  // Register a pending request BEFORE transport starts.
  beginRequest({ scopeId, target = this.target, evidence = this.evidence, requestId } = {}) {
    if (this.pendingRequest && !this.pendingRequest.cancelled && this.pendingRequest.status === 'waiting') {
      this.pendingRequest.cancelled = true;
    }
    const seq = ++this.requestSeq;
    const rid = requestId || `req-${randId(8)}`;
    const fp = target ? (target.fingerprint || targetFingerprint(target)) : '';
    const evList = (evidence || []).map(e => ({
      id: e.id,
      kind: e.kind,
      root: e.root ? canonicalRoot(e.root) : '',
      rel: e.rel ? normRel(e.rel) : '',
      side: e.side || null,
      digest: e.digest || '',
      version: e.version !== undefined ? e.version : null,
    }));
    this.target = target;
    this.targetFp = fp;
    this.evidence = evList;
    this.staleReason = null;
    this.pendingRequest = {
      seq,
      requestId: rid,
      scopeId: scopeId || `scope-${fp.slice(0, 12) || randId(6)}`,
      targetFp: fp,
      evidence: evList,
      generation: this.generation,
      cancelled: false,
      status: 'waiting',
      createdAt: Date.now(),
    };
    this.status = 'waiting';
    this.ended = false;
    this.bumpRevision();
    return this.pendingRequest;
  }

  cancelRequest(requestId) {
    const p = this.pendingRequest;
    if (!p) return false;
    if (requestId && p.requestId !== requestId) return false;
    p.cancelled = true;
    p.status = 'cancelled';
    this.generation++;
    if (this.status === 'waiting') this.status = 'local';
    this.bumpRevision();
    return true;
  }

  cancelPending() {
    if (this.pendingRequest && !this.pendingRequest.cancelled) {
      this.pendingRequest.cancelled = true;
      this.pendingRequest.status = 'cancelled';
    }
    this.pendingRequest = null;
  }

  // Check trust, roots, deny list, target fingerprint (including twin count), and every evidence item.
  checkFreshness({ target, evidenceLookup, trusted, activeRoots, denied } = {}) {
    if (trusted === false || !this.trusted) return { ok: false, reason: 'Workspace trust lost', dropAll: true };
    const roots = activeRoots ? new Set([...activeRoots].map(canonicalRoot)) : this.roots;
    if (this.target && this.target.root && roots.size > 0 && !roots.has(canonicalRoot(this.target.root))) {
      return { ok: false, reason: 'Workspace folder removed', dropAll: true };
    }
    const deniedSet = denied ? new Set([...denied].map(d => normRel(d).toLowerCase())) : this.denied;
    if (this.target && this.target.rel && deniedSet.has(normRel(this.target.rel).toLowerCase())) {
      return { ok: false, reason: 'Source is denied', dropAll: true };
    }
    for (const ev of this.evidence) {
      if (ev.root && roots.size > 0 && !roots.has(canonicalRoot(ev.root))) {
        return { ok: false, reason: 'Workspace folder removed', dropAll: true };
      }
      if (ev.rel && deniedSet.has(normRel(ev.rel).toLowerCase())) {
        return { ok: false, reason: 'Source is denied', dropAll: true };
      }
    }
    if (target !== undefined) {
      const nextFp = target ? (target.fingerprint || targetFingerprint(target)) : '';
      if (this.targetFp && nextFp !== this.targetFp) {
        return { ok: false, reason: 'Code changed. Refresh explanation', dropAll: false };
      }
    }
    if (evidenceLookup) {
      const evCheck = checkEvidenceFreshness(this.evidence, evidenceLookup);
      if (!evCheck.ok) return evCheck;
    }
    return { ok: true, reason: null, dropAll: false };
  }

  // Check whether an environment change affects this session, and invalidate only when relevant.
  onEnvironmentChange(change) {
    if (!change || !change.kind) return false;
    switch (change.kind) {
      case 'trustLost':
        this.trusted = false;
        this.invalidate('Workspace trust lost', { dropAll: true });
        return true;
      case 'rootRemoved': {
        const root = canonicalRoot(change.root);
        this.roots.delete(root);
        const affects = (this.target && canonicalRoot(this.target.root) === root)
          || this.evidence.some(e => e.root && canonicalRoot(e.root) === root);
        if (affects) { this.invalidate('Workspace folder removed', { dropAll: true }); return true; }
        return false;
      }
      case 'denied': {
        const rel = normRel(change.rel).toLowerCase();
        this.denied.add(rel);
        const affects = (this.target && normRel(this.target.rel).toLowerCase() === rel)
          || this.evidence.some(e => normRel(e.rel).toLowerCase() === rel);
        if (affects) { this.invalidate('Source is no longer permitted', { dropAll: true }); return true; }
        return false;
      }
      case 'config':
      case 'reset':
        if (this.target || this.pendingRequest || this.view) {
          this.invalidate('Code changed. Refresh explanation');
          return true;
        }
        return false;
      case 'undo':
      case 'redo':
        if (this.target && (this.target.kind === 'hunk' || this.target.kind === 'file' || this.target.kind === 'empty')) {
          this.invalidate('Code changed. Refresh explanation');
          return true;
        }
        return false;
      case 'twin': {
        if (!this.target || !this.target.cid) return false;
        const root = change.root ? canonicalRoot(change.root) : '';
        const rel = normRel(change.rel);
        if ((!root || canonicalRoot(this.target.root) === root) && rel === normRel(this.target.rel)) {
          this.invalidate('Code changed. Refresh explanation');
          return true;
        }
        return false;
      }
      case 'file':
      case 'buffer': {
        const root = change.root ? canonicalRoot(change.root) : '';
        const rel = normRel(change.rel);
        const hitTarget = this.target && this.target.rel
          && normRel(this.target.rel) === rel
          && (!root || !this.target.root || canonicalRoot(this.target.root) === root);
        const hitEv = this.evidence.some(e => e.rel && normRel(e.rel) === rel && (!root || !e.root || canonicalRoot(e.root) === root));
        if (!hitTarget && !hitEv) return false;
        // Same-digest edits leave the view alone; changed digest or version invalidates.
        if (change.digest !== undefined && !hitTarget) {
          const matches = this.evidence.filter(e => normRel(e.rel) === rel && (!root || !e.root || canonicalRoot(e.root) === root));
          if (matches.every(e => !e.digest || e.digest === change.digest)) return false;
        }
        this.invalidate('Code changed. Refresh explanation');
        return true;
      }
      default:
        return false;
    }
  }

  invalidate(reason = 'Code changed. Refresh explanation', { dropAll = false } = {}) {
    this.generation++;
    this.cancelPending();
    this.status = 'stale';
    this.staleReason = reason;
    this.resume = null;
    this.seenQuestionOutcomes.clear();
    if (dropAll) {
      this.view = null;
      this.previousView = null;
      this.target = null;
      this.targetFp = '';
      this.evidence = [];
      this.presentation = null;
      this.pinnedItemId = null;
      this.trialOrigin = null;
      this.returnStack = [];
    } else if (this.view) {
      this.previousView = this.view;
      this.view = null;
    }
    this.bumpRevision();
  }

  // Validate and apply an incoming response against the exact registered request & live evidence.
  applyResponse(resp, currentState = {}) {
    const p = this.pendingRequest;
    if (!p) return { ok: false, reason: 'No pending request' };
    if (p.cancelled) return { ok: false, reason: 'Request was cancelled' };
    if (!resp || resp.requestId !== p.requestId) return { ok: false, reason: 'Request id mismatch' };
    if (resp.scopeId !== p.scopeId) return { ok: false, reason: 'Scope mismatch' };
    if (resp.seq !== undefined && resp.seq !== p.seq) return { ok: false, reason: 'Superseded request' };
    if (p.generation !== this.generation) return { ok: false, reason: 'Code changed. Refresh explanation' };

    const fresh = this.checkFreshness(currentState);
    if (!fresh.ok) {
      this.invalidate(fresh.reason, { dropAll: !!fresh.dropAll });
      return { ok: false, reason: fresh.reason };
    }

    p.status = 'applied';
    this.pendingRequest = null;
    this.view = resp.view || resp;
    this.previousView = null;
    this.status = 'ready';
    this.staleReason = null;
    this.bumpRevision();
    return { ok: true, reason: null, revision: this.revision };
  }

  // ---- Review origin & nested return stack (capped at 5) ----
  saveOrigin(origin) {
    if (!origin) return;
    this.origin = {
      guide: origin.guide ? {
        active: !!origin.guide.active,
        order: Array.isArray(origin.guide.order) ? [...origin.guide.order] : [],
        cid: origin.guide.cid || null,
        view: origin.guide.view || null,
        done: !!origin.guide.done,
        returnStack: Array.isArray(origin.guide.returnStack) ? [...origin.guide.returnStack] : [],
        only: origin.guide.only ? new Set(origin.guide.only) : null,
      } : null,
      focusCid: origin.focusCid || null,
      filters: origin.filters ? { ...origin.filters } : null,
      expanded: Array.isArray(origin.expanded) ? [...origin.expanded] : [],
      scrollAnchor: Number.isFinite(origin.scrollAnchor) ? origin.scrollAnchor : 0,
      controlId: clampStr(origin.controlId, MAX_CONTROL_ID) || null,
    };
  }

  pushNested(snapshot) {
    if (this.returnStack.length >= MAX_NESTED) return false;
    this.returnStack.push(snapshot);
    this.bumpRevision();
    return true;
  }

  popNested() {
    if (!this.returnStack.length) return null;
    const prev = this.returnStack.pop();
    this.bumpRevision();
    return prev;
  }

  end() {
    this.cancelPending();
    this.generation++;
    this.mode = 'inbox';
    this.status = 'local';
    this.ended = true;
    this.target = null;
    this.targetFp = '';
    this.evidence = [];
    this.view = null;
    this.previousView = null;
    this.staleReason = null;
    this.pinnedItemId = null;
    this.trialOrigin = null;
    this.resume = null;
    this.presentation = null;
    this.questionDraftSeq = 0;
    this.returnStack = [];
    this.seenQuestionOutcomes.clear();
    this.bumpRevision();
    return this.project();
  }

  // ---- View lifecycle, presentation drafts, and hide/restore (§6.4 & §10.4) ----
  issueViewInstance() {
    this.viewInstanceId = `v-${randId(6)}`;
    return this.viewInstanceId;
  }

  disposeView(instanceId) {
    if (!instanceId || instanceId === this.viewInstanceId) {
      this.viewInstanceId = null;
    }
  }

  savePresentation(msg, instanceId) {
    if (!msg || !this.viewInstanceId) return false;
    if (instanceId && instanceId !== this.viewInstanceId) return false;
    if (msg.viewInstanceId && msg.viewInstanceId !== this.viewInstanceId) return false;
    if (msg.sessionId && msg.sessionId !== this.sessionId) return false;
    const curStop = (this.view && this.view.currentStopId) || null;
    if (msg.stopId && curStop && msg.stopId !== curStop) return false;
    const seq = Number.isInteger(msg.draftSeq) ? msg.draftSeq : 0;
    if (this.presentation && seq < this.presentation.draftSeq) return false;
    const prev = this.presentation || {};
    const q = msg.questionDraft !== undefined ? clampStr(msg.questionDraft, MAX_QUESTION_DRAFT) : (prev.questionDraft || '');
    const n = msg.numericDraft !== undefined ? clampStr(msg.numericDraft, MAX_NUMERIC_DRAFT) : (prev.numericDraft || '');
    const maxSel = Math.max(q.length, n.length);
    const selStart = msg.selectionStart !== undefined ? clampInt(msg.selectionStart, 0, maxSel) : (prev.selectionStart ?? null);
    const selEnd = msg.selectionEnd !== undefined ? clampInt(msg.selectionEnd, 0, maxSel) : (prev.selectionEnd ?? null);
    this.presentation = {
      sessionId: this.sessionId,
      viewInstanceId: this.viewInstanceId,
      stopId: msg.stopId || curStop,
      blockId: clampStr(msg.blockId, 64) || prev.blockId || null,
      draftSeq: seq,
      questionDraft: q,
      numericDraft: n,
      selectionStart: selStart,
      selectionEnd: selEnd,
      controlId: msg.controlId !== undefined ? clampStr(msg.controlId, MAX_CONTROL_ID) : (prev.controlId || null),
      scrollAnchor: Number.isFinite(msg.scrollAnchor) ? Math.max(0, msg.scrollAnchor) : (prev.scrollAnchor || 0),
    };
    this.questionDraftSeq = seq;
    // Deliberately does NOT advance this.revision.
    return true;
  }

  onHide(snapshot = {}) {
    if (this.status === 'playing') this.status = 'ready';
    if (snapshot.stopId || snapshot.frameId || snapshot.reminder || snapshot.question) {
      this.resume = {
        sessionId: this.sessionId,
        revision: this.revision,
        cycle: ++this.lastVisibilityCycle,
        stopId: snapshot.stopId || null,
        frameId: snapshot.frameId || null,
        frameIndex: Number.isInteger(snapshot.frameIndex) ? snapshot.frameIndex : 0,
        pinnedItemId: snapshot.pinnedItemId !== undefined ? snapshot.pinnedItemId : this.pinnedItemId,
        depth: snapshot.depth || this.depth,
        revealed: !!snapshot.revealed,
        reminder: clampStr(snapshot.reminder, 240),
        question: clampStr(snapshot.question, 240),
        nextAction: clampStr(snapshot.nextAction, 120),
      };
    }
    return this.resume;
  }

  onReady(currentState = {}) {
    const viewInstanceId = currentState.viewInstanceId || this.issueViewInstance();
    this.viewInstanceId = viewInstanceId;
    const fresh = this.checkFreshness(currentState);
    if (!fresh.ok) {
      this.invalidate(fresh.reason, { dropAll: !!fresh.dropAll });
    }
    return {
      viewInstanceId,
      projection: this.project(),
      resume: fresh.ok ? this.resume : null,
      presentation: fresh.ok ? this.presentation : null,
    };
  }

  markOutcomeSeen(key) {
    if (key) this.seenQuestionOutcomes.add(String(key));
  }

  hasSeenOutcome(key) {
    return !!(key && this.seenQuestionOutcomes.has(String(key)));
  }

  project() {
    return {
      kind: 'walkthrough',
      windowId: this.windowId,
      sessionId: this.sessionId,
      revision: this.revision,
      mode: this.mode,
      status: this.status,
      ...(this.ended ? { ended: true } : {}),
      staleReason: this.staleReason,
      depth: this.depth,
      questionsEnabled: this.questionsEnabled,
      pinnedItemId: this.pinnedItemId,
      hasOrigin: !!this.origin,
      nestedDepth: this.returnStack.length,
      viewInstanceId: this.viewInstanceId,
      target: this.target ? {
        kind: this.target.kind,
        targetId: this.target.targetId,
        label: this.target.label || this.target.rel || '',
        rel: this.target.rel || '',
        side: this.target.side || null,
        startLine: this.target.startLine ?? null,
        endLine: this.target.endLine ?? null,
        statusLabel: this.target.statusLabel || null,
      } : null,
      view: this.view,
      attachments: this.attachments.map(file => file.split(/[\\/]/).slice(-2).join('/')),
      saved: this.saved.map(({ id, title, question, made }) => ({ id, title, question, made })),
      resume: this.resume,
      presentation: this.presentation,
      pending: this.pendingRequest && !this.pendingRequest.cancelled ? {
        requestId: this.pendingRequest.requestId,
        scopeId: this.pendingRequest.scopeId,
        status: this.pendingRequest.status,
      } : null,
    };
  }
}

module.exports = { WalkthroughSession, MAX_NESTED, MAX_QUESTION_DRAFT, MAX_NUMERIC_DRAFT };
