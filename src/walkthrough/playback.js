'use strict';
const { expandFilterQueue, computeFrameDiff, alignTracesByEvent } = require('./blocks');

const SPEEDS = new Set([0.5, 1, 2]);
const BASE_INTERVAL_MS = 1000;

class PlaybackController {
  constructor(trace, opts = {}) {
    this.origTrace = trace;
    this.trace = trace;
    this.trialTrace = null;
    this.trialOrigin = null;
    this.aligned = null;
    this.scenarioVersion = 1;
    this.frameIndex = 0;
    this.playing = false;
    this.speed = 1;
    this.questionsEnabled = opts.questionsEnabled !== false;
    this.revealed = new Set(); // keyed by `${scenarioVersion}|${blockId}|${frameId}`
    this.seenOutcomes = new Set();
    this.pinnedItemId = null;
    this.filterMode = 'all'; // 'all' | 'item'
    this.lastFeedback = null;
    this.lastReminder = null;
    this.timer = null;
    this.setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer || (t => clearTimeout(t));
    this.onUpdate = opts.onUpdate || (() => {});
    this.viewMode = 'visual'; // 'visual' | 'table'
  }

  frameKey(frameId) {
    return `${this.scenarioVersion}|${this.trace.id}|${frameId}`;
  }

  currentFrame() {
    return this.trace.frames[this.frameIndex] || this.trace.frames[0] || null;
  }

  isUnrevealedPrediction(frame = this.currentFrame()) {
    if (!frame || !frame.prediction || !this.questionsEnabled) return false;
    if (this.trialTrace) return false; // shortcut/trial reveals input change already
    return !this.revealed.has(this.frameKey(frame.id));
  }

  visibleFrames() {
    if (this.filterMode !== 'item' || !this.pinnedItemId) return this.trace.frames;
    return this.trace.frames.filter(f => f.itemId === this.pinnedItemId || f.activeItem === this.pinnedItemId);
  }

  stopTimer() {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    this.playing = false;
  }

  play() {
    if (this.isUnrevealedPrediction()) { this.pause(); return this.project(); }
    if (this.frameIndex >= this.trace.frames.length - 1) { this.pause(); return this.project(); }
    this.stopTimer();
    this.playing = true;
    const ms = Math.round(BASE_INTERVAL_MS / this.speed);
    const tick = () => {
      this.timer = null;
      if (!this.playing) return;
      if (this.isUnrevealedPrediction() || this.frameIndex >= this.trace.frames.length - 1) {
        this.playing = false;
        this.onUpdate(this.project());
        return;
      }
      this.frameIndex++;
      if (this.isUnrevealedPrediction() || this.frameIndex >= this.trace.frames.length - 1) {
        this.playing = false;
      } else {
        this.timer = this.setTimer(tick, ms);
      }
      this.onUpdate(this.project());
    };
    this.timer = this.setTimer(tick, ms);
    return this.project();
  }

  pause() {
    this.stopTimer();
    return this.project();
  }

  setSpeed(speed) {
    if (!SPEEDS.has(speed)) return false;
    this.speed = speed;
    if (this.playing) this.play();
    return true;
  }

  reveal(choiceId) {
    const f = this.currentFrame();
    if (!f || !f.prediction) return this.project();
    const key = this.frameKey(f.id);
    if (this.revealed.has(key)) return this.project();
    this.revealed.add(key);
    this.seenOutcomes.add(`${this.trace.id}|${f.id}|${f.passes}`);
    if (choiceId && choiceId !== f.prediction.correctId) {
      this.lastFeedback = `${f.prediction.explanation} Try changing that flag to see it enter.`;
    } else if (choiceId && choiceId === f.prediction.correctId) {
      this.lastFeedback = f.prediction.explanation;
    } else {
      this.lastFeedback = f.note;
    }
    this.onUpdate(this.project());
    return this.project();
  }

  next() {
    this.stopTimer();
    if (this.isUnrevealedPrediction()) {
      return this.reveal();
    }
    this.lastFeedback = null;
    if (this.frameIndex < this.trace.frames.length - 1) {
      this.frameIndex++;
    }
    this.onUpdate(this.project());
    return this.project();
  }

  prev() {
    this.stopTimer();
    this.lastFeedback = null;
    if (this.frameIndex > 0) this.frameIndex--;
    this.onUpdate(this.project());
    return this.project();
  }

  seek(indexOrId) {
    this.stopTimer();
    this.lastFeedback = null;
    let idx = -1;
    if (typeof indexOrId === 'number' && Number.isInteger(indexOrId)) {
      idx = Math.max(0, Math.min(indexOrId, this.trace.frames.length - 1));
    } else if (typeof indexOrId === 'string') {
      idx = this.trace.frames.findIndex(f => f.id === indexOrId);
    }
    if (idx < 0) return this.project();
    this.frameIndex = idx;
    this.onUpdate(this.project());
    return this.project();
  }

  setQuestions(enabled) {
    this.questionsEnabled = !!enabled;
    if (!this.questionsEnabled) {
      const f = this.currentFrame();
      if (f && f.prediction) this.revealed.add(this.frameKey(f.id));
    }
    this.onUpdate(this.project());
    return this.project();
  }

  inspect(itemId, filterMode = 'item') {
    this.pinnedItemId = itemId || null;
    this.filterMode = itemId && filterMode === 'item' ? 'item' : 'all';
    this.onUpdate(this.project());
    return this.project();
  }

  setViewMode(mode) {
    this.viewMode = mode === 'table' ? 'table' : 'visual';
    this.onUpdate(this.project());
    return this.project();
  }

  // Run an alternate input for a supported recipe, pausing at the first divergence vs the original trace.
  runExample(newInputs, { isShortcut = false, focusFrameId = null } = {}) {
    if (!this.origTrace.recipe || this.origTrace.recipe.name !== 'filterQueue') {
      return { ok: false, error: 'Recalculation is only supported for built-in filterQueue recipes' };
    }
    this.stopTimer();
    if (!this.trialOrigin) {
      this.trialOrigin = {
        frameIndex: this.frameIndex,
        revealed: new Set(this.revealed),
        pinnedItemId: this.pinnedItemId,
        filterMode: this.filterMode,
        lastFeedback: this.lastFeedback,
      };
    }
    const nextBlock = {
      ...this.origTrace,
      inputs: newInputs,
      recipe: { ...this.origTrace.recipe },
    };
    const nextTrace = expandFilterQueue(nextBlock);
    this.trialTrace = nextTrace;
    this.trace = nextTrace;
    this.scenarioVersion++;
    this.lastFeedback = null;
    this.aligned = alignTracesByEvent(this.origTrace, nextTrace);
    if (isShortcut) {
      // Named shortcuts like "Try B as unread" already reveal the changed input.
      const idx = focusFrameId
        ? nextTrace.frames.findIndex(f => f.id === focusFrameId)
        : Math.max(0, nextTrace.frames.findIndex(f => this.aligned.rows[this.aligned.firstDivergenceIndex] && f.id === this.aligned.rows[this.aligned.firstDivergenceIndex].id));
      this.frameIndex = idx >= 0 ? idx : 0;
      const cur = this.currentFrame();
      if (cur) this.revealed.add(this.frameKey(cur.id));
    } else {
      const targetId = this.aligned.rows[this.aligned.firstDivergenceIndex] && this.aligned.rows[this.aligned.firstDivergenceIndex].id;
      const idx = targetId ? nextTrace.frames.findIndex(f => f.id === targetId) : 0;
      this.frameIndex = idx >= 0 ? idx : 0;
    }
    this.onUpdate(this.project());
    return { ok: true, projection: this.project() };
  }

  flipUnread(itemId) {
    if (!this.origTrace.recipe || this.origTrace.recipe.name !== 'filterQueue') {
      return { ok: false, error: 'Not a filterQueue trace' };
    }
    const { flag, value } = this.origTrace.recipe;
    const exists = this.origTrace.inputs.items.some(it => it[value] === itemId);
    if (!exists) return { ok: false, error: `Unknown item "${itemId}"` };
    const items = this.origTrace.inputs.items.map(it => (it[value] === itemId ? { ...it, [flag]: !it[flag] } : { ...it }));
    return this.runExample({ items }, { isShortcut: true, focusFrameId: `guard:${itemId}` });
  }

  reset() {
    this.stopTimer();
    this.trialTrace = null;
    this.aligned = null;
    this.trace = this.origTrace;
    this.scenarioVersion++;
    this.lastFeedback = null;
    if (this.trialOrigin) {
      this.frameIndex = Math.max(0, Math.min(this.trialOrigin.frameIndex, this.origTrace.frames.length - 1));
      this.revealed = new Set(this.trialOrigin.revealed);
      this.pinnedItemId = this.trialOrigin.pinnedItemId;
      this.filterMode = this.trialOrigin.filterMode;
      this.lastFeedback = this.trialOrigin.lastFeedback;
      this.trialOrigin = null;
    } else {
      this.frameIndex = 0;
    }
    this.onUpdate(this.project());
    return this.project();
  }

  onHide() {
    this.stopTimer();
    const f = this.currentFrame();
    const prev = this.frameIndex > 0 ? this.trace.frames[this.frameIndex - 1] : null;
    const hidden = this.isUnrevealedPrediction(f);
    const prevQueue = prev && prev.structures.find(s => s.id === 'queue');
    const qText = prevQueue && prevQueue.value.length ? `${prevQueue.value.join(', ')} is in the queue.` : 'The queue is empty.';
    this.lastReminder = hidden
      ? { revealed: false, reminder: `${qText} You were checking ${f.activeItem || 'this step'}.`, question: f.prediction.question, nextAction: 'Show answer' }
      : { revealed: true, reminder: f ? f.note : '', question: '', nextAction: this.frameIndex < this.trace.frames.length - 1 ? 'Next' : 'Finish' };
    return this.lastReminder;
  }

  onReady() {
    // Never auto-resume playback on visibility restore.
    this.stopTimer();
    return this.project();
  }

  // Spoiler-free projection: hides correct answer, future frames, output, and total when revealing would leak branch length.
  project() {
    const f = this.currentFrame();
    if (!f) return null;
    const prev = this.frameIndex > 0 ? this.trace.frames[this.frameIndex - 1] : null;
    const hidden = this.isUnrevealedPrediction(f);
    const atEnd = this.frameIndex === this.trace.frames.length - 1;
    // Before reveal, show the previous frame's queue/count state so the computed verdict is never leaked.
    const visibleStructures = hidden && prev ? prev.structures : f.structures;
    const diff = hidden ? {} : computeFrameDiff(prev, f);
    const visList = this.visibleFrames();
    const filtIdx = this.filterMode === 'item' && this.pinnedItemId ? Math.max(0, visList.findIndex(x => x.id === f.id)) : this.frameIndex;

    const paired = this.trialTrace && this.aligned
      ? (() => {
        const row = this.aligned.rows.find(r => r.id === f.id);
        return {
          originalFrame: row && row.orig ? { id: row.orig.id, line: row.orig.line, passes: row.orig.passes, note: row.orig.note, structures: row.orig.structures } : { skipped: true },
          diverges: !!(row && row.diverges),
          originalOutput: atEnd ? this.origTrace.output : undefined,
        };
      })()
      : null;

    const labelPos = this.filterMode === 'item' && this.pinnedItemId
      ? `${this.pinnedItemId} · event ${filtIdx + 1} of ${visList.length} · full frame ${this.frameIndex + 1} of ${this.trace.frames.length}`
      : hidden
        ? `Frame ${this.frameIndex + 1}` // hide total while unrevealed so branch length cannot leak the answer
        : `Frame ${this.frameIndex + 1} of ${this.trace.frames.length}`;

    const announce = hidden
      ? `${labelPos}. ${f.prediction.question}`
      : `${labelPos}. ${f.note}`;

    return {
      blockId: this.trace.id,
      label: this.trace.label,
      origin: this.trace.origin || 'calculated',
      isTrial: !!this.trialTrace,
      viewMode: this.viewMode,
      playing: this.playing,
      speed: this.speed,
      frameId: f.id,
      frameIndex: this.frameIndex,
      // When unrevealed, clamp visible prefix so slider max cannot reveal branch length.
      visibleTotal: hidden ? this.frameIndex + 1 : this.trace.frames.length,
      positionLabel: labelPos,
      line: f.line,
      ref: f.ref,
      activeItem: f.activeItem || null,
      pinnedItemId: this.pinnedItemId,
      filterMode: this.filterMode,
      hidden,
      question: hidden ? { prompt: f.prediction.question, choices: f.prediction.choices.map(c => ({ id: c.id, label: c.label })) } : null,
      caption: hidden ? f.prediction.question : (this.lastFeedback || f.note),
      note: hidden ? '' : f.note,
      structures: visibleStructures,
      diff,
      output: atEnd && !hidden ? this.trace.output : undefined,
      paired,
      canPrev: this.frameIndex > 0,
      canNext: hidden || !atEnd,
      canReset: !!this.trialOrigin,
      reminder: this.lastReminder,
      announce,
      filteredEvents: visList.map(ev => ({ id: ev.id, line: ev.line, activeItem: ev.activeItem })),
    };
  }

  dispose() {
    this.stopTimer();
  }
}

module.exports = { PlaybackController, SPEEDS, BASE_INTERVAL_MS };
