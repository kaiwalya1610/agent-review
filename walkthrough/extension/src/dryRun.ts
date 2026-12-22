import * as vscode from 'vscode';
import { Actions, bool, codeColumn, int, numbered, Params, str } from './actions';
import { Highlighter } from './highlights';
import { UserError } from './paths';
import { REV_SCHEME } from './revisions';
import { webviewHtml } from './webview';

interface DryStep {
  /** 1-based line in the document. */
  line: number;
  values: Record<string, string>;
  rawValues: Record<string, unknown>;
  note?: string;
}

interface DryRun {
  uri: string;
  label: string;
  title: string;
  start: number;
  end: number;
  inputs: string;
  rawInputs: unknown;
  steps: DryStep[];
  output?: string;
  rawOutput?: unknown;
  /** 0-based index of the step on screen; values appear up to and including it. */
  current: number;
  /** When false every step's values are shown at once. */
  progressive: boolean;
  lines: Record<number, string>;
}

function show(v: unknown, max = 60): string {
  let s: string;
  if (typeof v === 'string') s = v;
  else {
    try {
      s = JSON.stringify(v);
    } catch {
      s = String(v);
    }
  }
  s = (s ?? 'undefined').replace(/\s+/g, ' ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function pretty(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * "Dry run with dummy data": the assistant picks example inputs and traces the spotlighted code
 * line by line. Cursor shows the values inline at the end of each line (like a debugger's inline
 * values) and a step table in a side panel.
 */
export class DryRunView implements vscode.Disposable {
  private run?: DryRun;
  private panel?: vscode.WebviewPanel;
  private readonly embedded: boolean;
  private readonly onUpdate?: (snapshot: unknown) => void;
  private readonly valueType = vscode.window.createTextEditorDecorationType({
    after: {
      margin: '0 0 0 2em',
      color: new vscode.ThemeColor('editorInlayHint.foreground'),
      backgroundColor: new vscode.ThemeColor('editorInlayHint.background'),
      fontStyle: 'normal',
    },
  });
  private readonly currentType = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: 'rgba(80, 200, 120, 0.16)',
    borderColor: 'rgba(80, 200, 120, 0.95)',
    borderStyle: 'solid',
    borderWidth: '0 0 0 3px',
    gutterIconSize: 'contain',
    overviewRulerColor: 'rgba(80, 200, 120, 0.95)',
    overviewRulerLane: vscode.OverviewRulerLane.Center,
  });
  private readonly subs: vscode.Disposable[] = [];

  constructor(
    private readonly actions: Actions,
    private readonly hl: Highlighter,
    opts?: { embedded?: boolean; onUpdate?: (snapshot: unknown) => void },
  ) {
    this.embedded = opts?.embedded ?? false;
    this.onUpdate = opts?.onUpdate;
    this.subs.push(vscode.window.onDidChangeVisibleTextEditors(() => this.decorate()));
  }

  async start(p: Params) {
    const steps = Array.isArray(p.steps) ? (p.steps as Params[]) : [];
    if (steps.length === 0) throw new UserError('"steps" must list at least one { line, values } entry.');
    if (p.inputs === undefined) throw new UserError('"inputs" (the dummy data) is required.');

    // Target: an explicit range, else whatever is spotlighted in the active editor.
    let uri: vscode.Uri;
    let label: string;
    let start: number;
    let end: number;
    const file = str(p, 'path', false);
    if (file) {
      const r = await this.actions.resolve(file);
      uri = r.uri;
      label = r.rel;
      start = int(p, 'start_line') ?? Math.min(...steps.map((s) => Number(s.line) || 1));
      end = int(p, 'end_line') ?? Math.max(...steps.map((s) => Number(s.line) || 1));
    } else {
      const ed = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find((e) => this.hl.rangesFor(e.document.uri).length > 0);
      if (!ed) throw new UserError('Nothing is on screen. Pass "path" (+ start_line/end_line) or show the code first with show_lines.');
      uri = ed.document.uri;
      if (uri.scheme !== 'file' && uri.scheme !== 'untitled' && uri.scheme !== REV_SCHEME) {
        throw new UserError('The active editor is not a project file. Pass "path" (+ start_line/end_line).');
      }
      const lit = this.hl.rangesFor(uri)[0];
      const tourStep = this.actions.tour.active && this.actions.tour.index >= 0 ? this.actions.tour.steps[this.actions.tour.index] : undefined;
      // Working-tree files go through the same confinement/secret checks as every other tool.
      label = uri.scheme === 'file' ? (await this.actions.resolve(uri.fsPath)).rel : (tourStep?.path ?? uri.path.split('/').pop()!);
      start = int(p, 'start_line') ?? lit?.start ?? Math.min(...steps.map((s) => Number(s.line) || 1));
      end = int(p, 'end_line') ?? lit?.end ?? Math.max(...steps.map((s) => Number(s.line) || 1));
    }
    return this.play(uri, label, start, end, p);
  }

  /** Show a dry run on a known document and range (a tour step's own uri, so history and diff steps work). */
  async play(uri: vscode.Uri, label: string, start: number, end: number, p: Params) {
    const steps = p.steps as Params[];
    const doc = await vscode.workspace.openTextDocument(uri);
    const parsed: DryStep[] = [];
    const outside: number[] = [];
    for (const [i, s] of steps.slice(0, 300).entries()) {
      const line = Number(s.line);
      if (!Number.isInteger(line) || line < 1 || line > doc.lineCount) throw new UserError(`steps[${i}].line must be a line number between 1 and ${doc.lineCount}.`);
      if (line < start || line > end) outside.push(line);
      const raw = s.values && typeof s.values === 'object' ? (s.values as Record<string, unknown>) : {};
      const entries = Object.entries(raw).slice(0, 8);
      parsed.push({
        line,
        values: Object.fromEntries(entries.map(([k, v]) => [k, show(v)])),
        rawValues: Object.fromEntries(entries),
        note: typeof s.note === 'string' ? s.note.slice(0, 160) : undefined,
      });
    }

    const progressive = bool(p, 'progressive', true);
    this.run = {
      uri: uri.toString(),
      label,
      title: str(p, 'title', false) ?? `Dry run of ${label}:${start}-${end}`,
      start,
      end,
      inputs: pretty(p.inputs),
      rawInputs: p.inputs,
      steps: parsed,
      output: p.output === undefined ? undefined : pretty(p.output),
      rawOutput: p.output,
      current: progressive ? 0 : parsed.length - 1,
      progressive,
      lines: {},
    };

    // Spotlight the block (keeps the walkthrough's look) and bring it on screen without stealing sidebar focus.
    const editor = await vscode.window.showTextDocument(doc, { viewColumn: this.columnFor(uri), preview: true, preserveFocus: true });
    const existing = this.hl.rangesFor(uri);
    if (!existing.some((r) => r.start <= start && r.end >= end)) this.hl.set(uri, [{ start, end, style: 'focus', note: 'dry run' }], false);
    if (!progressive) {
      const last = Math.min(doc.lineCount, end + (existing.some((r) => r.nav) ? 5 : 0));
      editor.revealRange(new vscode.Range(start - 1, 0, last - 1, 0), vscode.TextEditorRevealType.InCenter);
    }

    if (!this.embedded) this.openPanel();
    this.refresh(progressive);
    return {
      ...this.state(),
      code: numbered(doc, start, end),
      lines_outside_block: outside.length ? outside : undefined,
    };
  }

  async step(p: Params) {
    const r = this.run;
    if (!r) throw new UserError('No dry run is showing. Call show_dry_run first.');
    const action = str(p, 'action', false) ?? 'next';
    switch (action) {
      case 'next':
        if (r.current >= r.steps.length - 1) return { done: true, message: 'That was the last step.', ...this.state() };
        r.progressive = true;
        r.current++;
        break;
      case 'prev':
        r.progressive = true;
        r.current = Math.max(0, r.current - 1);
        break;
      case 'goto': {
        const i = (int(p, 'index') ?? 1) - 1;
        if (i < 0 || i >= r.steps.length) throw new UserError(`index must be between 1 and ${r.steps.length}.`);
        r.progressive = true;
        r.current = i;
        break;
      }
      case 'all':
        r.progressive = false;
        r.current = r.steps.length - 1;
        break;
      case 'clear':
        this.clear();
        return { cleared: true };
      default:
        throw new UserError(`Unknown action "${action}". Use next, prev, goto, all or clear.`);
    }
    this.refresh(true);
    return this.state();
  }

  snapshot() {
    return this.run ? this.state() : null;
  }

  private state() {
    const r = this.run!;
    const s = r.steps[r.current];
    const atEnd = r.current === r.steps.length - 1;
    return {
      dry_run: r.title,
      step: r.current + 1,
      total: r.steps.length,
      is_last: atEnd,
      line: s.line,
      values: s.values,
      raw_values: s.rawValues,
      raw_inputs: r.rawInputs,
      note: s.note,
      output: atEnd ? r.output : undefined,
      raw_output: atEnd ? r.rawOutput : undefined,
    };
  }

  clear() {
    this.run = undefined;
    this.decorate();
    this.panel?.dispose();
    this.onUpdate?.(null);
  }

  private columnFor(uri: vscode.Uri): vscode.ViewColumn {
    return vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString())?.viewColumn ?? codeColumn();
  }

  /** Recompute inline text per line: all iterations seen so far on that line, newest last. */
  private refresh(reveal = false) {
    const r = this.run;
    if (!r) return;
    const upto = r.progressive ? r.current : r.steps.length - 1;
    const perLine = new Map<number, string[]>();
    for (const s of r.steps.slice(0, upto + 1)) {
      const txt = Object.entries(s.values)
        .map(([k, v]) => `${k} = ${v}`)
        .join(', ');
      if (txt) perLine.set(s.line, [...(perLine.get(s.line) ?? []), txt]);
    }
    r.lines = {};
    for (const [line, parts] of perLine) {
      const joined = parts.length > 3 ? `… ${parts.slice(-3).join('  │  ')}` : parts.join('  │  ');
      r.lines[line] = joined.length > 140 ? joined.slice(0, 139) + '…' : joined;
    }
    this.decorate();
    if (reveal) {
      const ed = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === r.uri);
      const line = r.steps[r.current].line;
      ed?.revealRange(new vscode.Range(line - 1, 0, line - 1, 0), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    this.onUpdate?.(this.state());
    void this.panel?.webview.postMessage({ type: 'run', run: r, code: this.codeLines() });
  }

  private codeLines(): Record<number, string> {
    const r = this.run;
    const doc = r && vscode.workspace.textDocuments.find((d) => d.uri.toString() === r.uri);
    if (!r || !doc) return {};
    const out: Record<number, string> = {};
    for (const s of r.steps) out[s.line] = doc.lineAt(s.line - 1).text.trim().slice(0, 120);
    return out;
  }

  private decorate() {
    for (const ed of vscode.window.visibleTextEditors) {
      const r = this.run;
      if (!r || ed.document.uri.toString() !== r.uri) {
        ed.setDecorations(this.valueType, []);
        ed.setDecorations(this.currentType, []);
        continue;
      }
      const opts: vscode.DecorationOptions[] = Object.entries(r.lines).map(([l, text]) => {
        const line = ed.document.lineAt(Number(l) - 1);
        return {
          range: new vscode.Range(line.range.end, line.range.end),
          renderOptions: { after: { contentText: `⟹ ${text}` } },
          hoverMessage: new vscode.MarkdownString(`**Dry run**\n\n\`${text}\``),
        };
      });
      ed.setDecorations(this.valueType, opts);
      const cur = r.progressive ? r.steps[r.current].line : undefined;
      ed.setDecorations(this.currentType, cur ? [new vscode.Range(cur - 1, 0, cur - 1, 0)] : []);
    }
  }

  private openPanel() {
    if (this.panel) {
      this.panel.reveal(undefined, true);
      return;
    }
    this.panel = vscode.window.createWebviewPanel(
      'cursorWalkthrough.dryRun',
      'Dry Run',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    this.panel.webview.html = webviewHtml(this.panel.webview, 'Dry Run', DRY_CSS, DRY_BODY, DRY_SCRIPT);
    this.panel.onDidDispose(() => (this.panel = undefined), null, this.subs);
    this.panel.webview.onDidReceiveMessage(
      (m: { type: string; index?: number }) => {
        if (m.type === 'ready') return this.refresh();
        if (m.type === 'goto' && typeof m.index === 'number') void this.step({ action: 'goto', index: m.index + 1 });
        if (m.type === 'next' || m.type === 'prev' || m.type === 'all') void this.step({ action: m.type });
      },
      null,
      this.subs,
    );
  }

  dispose(): void {
    this.panel?.dispose();
    this.valueType.dispose();
    this.currentType.dispose();
    this.subs.forEach((s) => s.dispose());
  }
}

const DRY_CSS = `
  section { padding: 10px 12px; }
  h2 { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; margin: 0 0 6px; color: var(--vscode-descriptionForeground); font-weight: 600; }
  pre { margin: 0; padding: 8px 10px; border-radius: 4px; background: var(--vscode-textCodeBlock-background, var(--vscode-editorWidget-background)); overflow: auto; max-height: 220px; white-space: pre-wrap; word-break: break-word; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; font-size: 11px; color: var(--vscode-descriptionForeground); padding: 4px 6px; border-bottom: 1px solid var(--vscode-panel-border); position: sticky; top: 0; background: var(--vscode-editor-background); }
  td { padding: 5px 6px; vertical-align: top; border-bottom: 1px solid color-mix(in srgb, var(--vscode-panel-border) 50%, transparent); }
  tr.step { cursor: pointer; }
  tr.step:hover td { background: var(--vscode-list-hoverBackground); }
  tr.current td { background: color-mix(in srgb, rgb(80,200,120) 18%, transparent); }
  tr.current td:first-child { box-shadow: inset 3px 0 0 rgb(80,200,120); }
  tr.future { opacity: .4; }
  td.n, td.l { white-space: nowrap; color: var(--vscode-descriptionForeground); font-variant-numeric: tabular-nums; }
  td.code code { white-space: pre-wrap; word-break: break-word; }
  td.vals { overflow-wrap: anywhere; word-break: break-word; }
  .vals span { display: inline-block; max-width: 100%; margin: 0 6px 2px 0; padding: 0 6px; border-radius: 3px; white-space: normal; overflow-wrap: anywhere; word-break: break-word; background: var(--vscode-editorInlayHint-background, var(--vscode-badge-background)); color: var(--vscode-editorInlayHint-foreground, var(--vscode-badge-foreground)); }
  .note { color: var(--vscode-descriptionForeground); margin-top: 2px; overflow-wrap: anywhere; word-break: break-word; }
  #steps { max-height: calc(100vh - 360px); min-height: 120px; overflow: auto; }
  #inputs { max-height: 160px; }
  @media (max-width: 560px) {
    th:nth-child(3), td.code { display: none; }
    .toolbar h1 { flex-basis: 100%; }
  }
`;

const DRY_BODY = `
<div class="toolbar">
  <h1 id="title">Dry run</h1>
  <span class="muted" id="pos"></span>
  <button id="prev" title="Previous step">◀</button>
  <button id="next" class="primary" title="Next step">Next ▶</button>
  <button id="all" title="Show every step's values">All</button>
</div>
<section><h2>Dummy input</h2><pre id="inputs" class="mono"></pre></section>
<section><h2>Steps</h2><div id="steps"><table><thead><tr><th>#</th><th>Line</th><th>Code</th><th>Values after this line</th></tr></thead><tbody id="rows"></tbody></table></div></section>
<section id="outSec" hidden><h2>Output</h2><pre id="output" class="mono"></pre></section>`;

const DRY_SCRIPT = `
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
$('prev').addEventListener('click', () => vscode.postMessage({ type: 'prev' }));
$('next').addEventListener('click', () => vscode.postMessage({ type: 'next' }));
$('all').addEventListener('click', () => vscode.postMessage({ type: 'all' }));
window.addEventListener('message', (ev) => {
  const m = ev.data; if (m.type !== 'run') return;
  const r = m.run;
  $('title').textContent = r.title;
  $('pos').textContent = r.progressive ? 'step ' + (r.current + 1) + ' / ' + r.steps.length : 'all ' + r.steps.length + ' steps';
  $('inputs').textContent = r.inputs;
  const rows = $('rows'); rows.textContent = '';
  r.steps.forEach((s, i) => {
    const tr = document.createElement('tr');
    tr.className = 'step' + (r.progressive && i === r.current ? ' current' : '') + (r.progressive && i > r.current ? ' future' : '');
    const td = (cls) => { const c = document.createElement('td'); if (cls) c.className = cls; tr.appendChild(c); return c; };
    td('n').textContent = String(i + 1);
    td('l').textContent = String(s.line);
    const code = document.createElement('code'); code.textContent = m.code[s.line] || ''; td('code').appendChild(code);
    const v = td('vals');
    for (const k in s.values) { const sp = document.createElement('span'); sp.className = 'mono'; sp.textContent = k + ' = ' + s.values[k]; v.appendChild(sp); }
    if (s.note) { const n = document.createElement('div'); n.className = 'note'; n.textContent = s.note; v.appendChild(n); }
    tr.addEventListener('click', () => vscode.postMessage({ type: 'goto', index: i }));
    rows.appendChild(tr);
    if (r.progressive && i === r.current) setTimeout(() => tr.scrollIntoView({ block: 'nearest' }), 0);
  });
  const done = !r.progressive || r.current === r.steps.length - 1;
  $('outSec').hidden = !(done && r.output !== undefined && r.output !== null);
  $('output').textContent = r.output ?? '';
});
vscode.postMessage({ type: 'ready' });
`;
