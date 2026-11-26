'use strict';
// The inline "Why?" block: a reply-less comment thread under the change,
// rendering untrusted Markdown. Thread title actions come from package.json
// menus keyed on contextValue `agentReview.explain.<state>`.

class ExplainThreads {
  constructor(vscode) {
    this.vs = vscode;
    this.items = new Map();      // key -> { thread, meta }
    this.byThread = new Map();   // thread -> key
    const c = vscode && vscode.comments;
    this.controller = c && typeof c.createCommentController === 'function'
      ? c.createCommentController('agentReview.explain', 'Inline Accept')
      : null;
  }
  get available() { return !!this.controller; }

  body(markdown) {
    const md = new this.vs.MarkdownString(markdown || '');
    md.isTrusted = false;
    md.supportHtml = false;
    md.supportThemeIcons = true;
    return md;
  }

  show(key, uri, range, { state, title, markdown, author, prompt, cacheKey }) {
    if (!this.controller) return;
    let item = this.items.get(key);
    if (item && item.thread.disposed) { this.byThread.delete(item.thread); this.items.delete(key); item = null; }
    const comment = {
      body: this.body(markdown),
      mode: this.vs.CommentMode ? this.vs.CommentMode.Preview : 1,
      author: { name: author || 'Inline Accept' },
      contextValue: `agentReview.explain.${state}`,
    };
    if (!item) {
      const thread = this.controller.createCommentThread(uri, range, [comment]);
      item = { thread, meta: { key, uri, range, prompt: undefined, cacheKey: undefined, abort: undefined } };
      this.items.set(key, item);
      this.byThread.set(thread, key);
    } else {
      item.thread.comments = [comment];
      if (range) item.thread.range = range;
    }
    const t = item.thread;
    t.label = title;
    t.canReply = false;
    t.contextValue = `agentReview.explain.${state}`;
    if (this.vs.CommentThreadCollapsibleState) t.collapsibleState = this.vs.CommentThreadCollapsibleState.Expanded;
    Object.assign(item.meta, { uri, range: range || item.meta.range, state, title, markdown, author });
    if (prompt !== undefined) item.meta.prompt = prompt;
    if (cacheKey !== undefined) item.meta.cacheKey = cacheKey;
    if (state !== 'loading') item.meta.abort = undefined;
  }

  meta(threadOrKey) {
    const key = typeof threadOrKey === 'string' ? threadOrKey : this.byThread.get(threadOrKey);
    const item = key !== undefined && this.items.get(key);
    return item ? item.meta : undefined;
  }

  setAbort(key, fn) {
    const item = this.items.get(key);
    if (item) item.meta.abort = fn;
  }

  drop(key, stop) {
    const item = this.items.get(key);
    if (!item) return;
    if (stop && item.meta.state === 'loading' && item.meta.abort) {
      try { item.meta.abort(); } catch { /* already stopped */ }
    }
    this.items.delete(key);
    this.byThread.delete(item.thread);
    try { item.thread.dispose(); } catch { /* already gone */ }
  }

  // Closed by the person: a run still going is stopped.
  close(key) { this.drop(key, true); }

  // The change behind these threads was decided: hide them, but let a run finish so its answer is kept.
  // Surviving threads follow the change if surrounding edits shifted its lines.
  retain(active) {
    for (const key of [...this.items.keys()]) {
      const loc = active.get(key);
      if (!loc) { this.drop(key, false); continue; }
      const item = this.items.get(key);
      if (loc.range) { item.thread.range = loc.range; item.meta.range = loc.range; }
      if (loc.uri) item.meta.uri = loc.uri;
    }
  }

  dispose() {
    for (const key of [...this.items.keys()]) this.drop(key, true);
    if (this.controller) { try { this.controller.dispose(); } catch { /* ignore */ } this.controller = null; }
  }
}

module.exports = { ExplainThreads };
