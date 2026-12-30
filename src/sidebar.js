'use strict';
const crypto = require('crypto');
const B = require('./walkthrough/blocks'), V = require('./walkthrough/visuals');
const { renderDiagram } = require('./diagrams');
const { chartShared } = require('./charts');
const { client } = require('./sidebar-client');
const { matchesFilter, buildSections } = require('./sidebar-list');
const { guidedOrder } = require('./insights');
const { CSS } = require('./theme');

// The page is its shared helpers followed by the client, in one script: the webview and the tests run exactly this text.
const SHARED = [renderDiagram, ...chartShared, B.passes, B.readNumber, B.outcome, B.caption, B.bands, B.bandOf, V.renderThreshold, V.renderTrace, V.renderRoute, V.renderRecord, V.renderCases, matchesFilter, buildSections];
function pageScript() { return `${SHARED.map(String).join('\n')}\n(${client})()`; }

class Sidebar {
  constructor(review) { this.review = review; this.ready = false; this.pending = null; this.viewInstanceId = null; }
  resolveWebviewView(view) {
    this.view = view; this.ready = false; this.viewInstanceId = crypto.randomBytes(6).toString('hex');
    const instanceId = this.viewInstanceId;
    const vendor = this.review.context?.extensionUri && require('vscode').Uri.joinPath(this.review.context.extensionUri, 'media', 'vendor');
    view.webview.options = { enableScripts: true, localResourceRoots: vendor ? [vendor] : [] };
    view.webview.onDidReceiveMessage(m => this.receive(m, instanceId));
    view.onDidDispose(() => {
      if (this.view === view) { this.view = undefined; this.ready = false; this.viewInstanceId = null; }
      if (typeof this.review.onSidebarDispose === 'function') this.review.onSidebarDispose(instanceId);
    });
    view.onDidChangeVisibility(() => {
      if (!view.visible) {
        this.ready = false;
        if (typeof this.review.onSidebarHide === 'function') this.review.onSidebarHide(instanceId);
      } else this.update();
    }); // a hidden page is gone and says ready again when shown
    const nonce = crypto.randomBytes(16).toString('hex');
    const asset = name => view.webview.asWebviewUri(require('vscode').Uri.joinPath(vendor, name));
    const font = vendor ? `@font-face{font-family:"Fira Code";font-weight:300 700;font-display:swap;src:url("${asset('fira-code.woff2')}") format("woff2")}` : '';
    // 3.5 MB of Mermaid loads only when the first diagram is drawn.
    const lazy = vendor ? `window.vettedMermaid=${JSON.stringify({ src: String(asset('mermaid.min.js')), nonce })};\n` : '';
    const styles = vendor ? `font-src ${view.webview.cspSource}; style-src 'unsafe-inline'` : `style-src 'nonce-${nonce}'`;
    view.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${styles}; script-src 'nonce-${nonce}'"><style nonce="${nonce}">${font}${CSS}</style></head><body><div id="ar-live" class="sr-only" role="status" aria-live="polite"></div><main id="root"></main><script nonce="${nonce}">${lazy}${pageScript()}</script></body></html>`;
  }
  async receive(m, instanceId = this.viewInstanceId) {
    if (!m || typeof m.type !== 'string') return;
    if (m.type === 'ready') {
      this.ready = true;
      this.update();
      if (typeof this.review.onSidebarReady === 'function') {
        const proj = this.review.onSidebarReady(instanceId);
        if (proj) this.postWalkthrough(proj);
      }
      return this.flush();
    }
    if (m.type === 'explanation') {
      if (this.ready && this.view?.visible && instanceId === this.viewInstanceId && this.review.byCid.has(m.cid)) this.review.requestExplanation(m.cid, false, m.refresh === true);
      return;
    }
    if (m.type === 'map') {
      if (this.ready && this.view?.visible) this.view.webview.postMessage({ kind: 'map', ...this.review.changeMap() });
      return;
    }
    if (m.type === 'ai') {
      if (typeof this.review.handleAi === 'function') {
        try { await this.review.handleAi(m); } catch (e) { this.review.fail(e); }
      }
      return;
    }
    if (m.type === 'walkthrough') {
      if (typeof this.review.handleWalkthrough === 'function') {
        try { await this.review.handleWalkthrough(m, instanceId); } catch (e) { this.review.fail(e); }
      }
      return;
    }
    try { await this.review.act(m); } catch (e) { this.review.fail(e); }
  }
  postAi(data) {
    if (this.view?.visible && this.ready && data) this.view.webview.postMessage({ ...data, kind: 'ai' });
  }
  postFontSize(fontSize) {
    if (this.view?.visible && this.ready) this.view.webview.postMessage({ kind: 'fontSize', fontSize });
  }
  postOpenPane(pane) {
    if (this.view?.visible && this.ready && pane) this.view.webview.postMessage({ kind: 'openPane', pane });
  }
  postExplanation(answer) {
    if (this.view?.visible && this.ready) this.view.webview.postMessage({ ...answer, kind: 'explanation' });
  }
  postExplanationReset() {
    if (this.view?.visible && this.ready) this.view.webview.postMessage({ kind: 'explanationReset' });
  }
  postWalkthrough(proj) {
    if (this.view && this.view.visible && this.ready && proj) this.view.webview.postMessage(proj);
  }
  postFocus(card) {
    if (!this.view || !this.view.visible) return;
    this.shows(card);
    this.view.webview.postMessage({ kind: 'focus', card });
  }
  // With automatic explanations off the page asks for nothing, so a card sent to a ready page counts as read.
  shows(card) {
    if (card && this.ready && this.review.cfg?.('explain.automatic', true) === false) this.review.read.add(card.cid);
  }
  // Show a change's card and move the reader to its picture. A page that is not there yet gets it once it says ready.
  reveal(cid) {
    this.pending = { cid, time: Date.now() };
    this.flush();
  }
  flush() {
    const p = this.pending;
    if (!p || !this.view || !this.view.visible || !this.ready) return;
    this.pending = null;
    const card = Date.now() - p.time < 15000 && this.review.card(p.cid);
    if (!card) return;
    this.shows(card);
    this.view.webview.postMessage({ kind: 'focus', card, reveal: true });
  }
  update() {
    if (!this.view) return;
    const n = this.review.summary.reduce((a, f) => a + f.changes, 0);
    this.view.badge = n ? { value: n, tooltip: `${n} to review` } : undefined;
    if (!this.view.visible) return;
    const state = this.review.state();
    state.autoExplain = this.review.cfg?.('explain.automatic', true);
    state.fontSize = this.review.fontSize?.() ?? 14;
    // Reading starts where guided review would: at the riskiest change, not the first file name.
    const [first] = state.guide.active ? [] : guidedOrder(this.review.changes || []);
    if (first && !state.brief) state.preview = state.card || this.review.card(first); // a batch starts at its briefing instead
    this.shows(state.preview || state.card);
    this.view.webview.postMessage(state);
    this.review.scheduleBriefing?.();
  }
}

module.exports = { Sidebar, client, pageScript, CSS };
