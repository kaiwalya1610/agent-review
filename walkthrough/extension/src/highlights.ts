import * as vscode from 'vscode';
import { Example } from './example';
import { inlinePanel } from './panel';

export type HighlightStyle = 'focus' | 'related' | 'warning';

export interface HighlightRange {
  /** 1-based, inclusive. */
  start: number;
  end: number;
  style: HighlightStyle;
  /** Logical workspace-relative label (never raw URI query or home path). */
  label?: string;
  note?: string;
  from?: string;
  ask?: string;
  hidden?: boolean;
  /** Short plain-language explanation projected in the sidebar pane; the note becomes its title. */
  explain?: string[];
  /** Optional example values; used when no authored explanation is present. */
  example?: Example;
  /** Author line of the summary; default "In simple terms". */
  heading?: string;
  /** Tour position metadata projected in the sidebar pane. */
  nav?: Nav;
  /** Optional 1-based override for reveal alignment on oversized ranges. */
  navLine?: number;
}

export interface SpotlightLayout {
  overflow: boolean;
  navLine?: number;
  /** 0-based reveal start and end lines. */
  revealStart: number;
  revealEnd: number;
}

/** Decide normal centered reveal vs top-aligned reveal + early nav line for oversized ranges. */
export function spotlightLayout(
  start: number,
  end: number,
  docLines: number,
  viewport: number,
  panelCost: number,
  hasExplain: boolean,
  hasNav: boolean,
): SpotlightLayout {
  const overflow = end - start + 1 + panelCost > viewport - 4;
  if (!overflow) {
    return {
      overflow: false,
      revealStart: start - 1,
      revealEnd: Math.min(docLines - 1, end - 1 + panelCost),
    };
  }
  let navLine: number | undefined;
  if (hasNav) {
    navLine = Math.min(end, start + Math.max(1, Math.min(6, viewport - panelCost - 4)) - 1);
    if (hasExplain && start === 1 && navLine === 1 && end >= 2) navLine = 2;
  }
  const top = Math.max(0, start - 3);
  return { overflow: true, navLine, revealStart: top, revealEnd: top };
}

/** Compute 1-based inclusive dimmed line runs, keeping 2 neighboring lines un-dimmed for explained/toured ranges. */
export function dimmedLineRanges(ranges: readonly HighlightRange[], lineCount: number): [number, number][] {
  if (ranges.length === 0 || lineCount < 1) return [];
  const clamp = (n: number) => Math.min(Math.max(n, 1), lineCount);
  const lit = new Array<boolean>(lineCount + 1).fill(false);
  for (const r of ranges) {
    const pad = r.nav || inlinePanel(r).body ? 2 : 0;
    const from = clamp(clamp(r.start) - pad);
    const to = clamp(clamp(r.end) + pad);
    for (let i = from; i <= to; i++) lit[i] = true;
  }
  const out: [number, number][] = [];
  let runStart = -1;
  for (let i = 1; i <= lineCount + 1; i++) {
    const dark = i <= lineCount && !lit[i];
    if (dark && runStart < 0) runStart = i;
    if (!dark && runStart >= 0) {
      out.push([runStart, i - 1]);
      runStart = -1;
    }
  }
  return out;
}

/** Where a tour step sits, for sidebar projection and progress reporting. */
export interface Nav {
  step: number;
  total: number;
  next?: string;
  scenario?: string;
  reveal?: boolean;
  dryRun?: boolean;
}

/** "▰▰▰▱▱▱▱▱▱▱": how far through the tour, in 10 blocks (at least one lit, all lit only at the end). */
export function progressBar(step: number, total: number, width = 10): string {
  const lit = step >= total ? width : Math.min(width - 1, Math.max(1, Math.round((step / Math.max(1, total)) * width)));
  return '▰'.repeat(lit) + '▱'.repeat(width - lit);
}

const STYLE_COLORS: Record<HighlightStyle, { bg: string; border: string }> = {
  focus: { bg: 'rgba(255, 196, 0, 0.14)', border: 'rgba(255, 176, 0, 0.95)' },
  related: { bg: 'rgba(64, 156, 255, 0.12)', border: 'rgba(64, 156, 255, 0.9)' },
  warning: { bg: 'rgba(255, 82, 82, 0.13)', border: 'rgba(255, 82, 82, 0.95)' },
};

/**
 * Decoration-only spotlight state for the embedded walkthrough runtime.
 * Explanations and tour controls live in Vetted's sidebar pane, never in comment threads.
 */
export class Highlighter implements vscode.Disposable {
  private readonly styleTypes = new Map<HighlightStyle, vscode.TextEditorDecorationType>();
  private readonly dimType = vscode.window.createTextEditorDecorationType({ opacity: '0.42', isWholeLine: true });
  private readonly noteType = vscode.window.createTextEditorDecorationType({
    after: { margin: '0 0 0 2.5em', color: new vscode.ThemeColor('editorCodeLens.foreground'), fontStyle: 'italic' },
  });
  private readonly state = new Map<string, HighlightRange[]>();
  private readonly subs: vscode.Disposable[] = [];

  constructor() {
    for (const [style, c] of Object.entries(STYLE_COLORS) as [HighlightStyle, { bg: string; border: string }][]) {
      this.styleTypes.set(
        style,
        vscode.window.createTextEditorDecorationType({
          isWholeLine: true,
          backgroundColor: c.bg,
          borderColor: c.border,
          borderStyle: 'solid',
          borderWidth: '0 0 0 3px',
          overviewRulerColor: c.border,
          overviewRulerLane: vscode.OverviewRulerLane.Full,
        }),
      );
    }
    this.subs.push(vscode.window.onDidChangeVisibleTextEditors((eds) => eds.forEach((e) => this.apply(e))));
  }

  set(uri: vscode.Uri, ranges: HighlightRange[], keepPrevious: boolean): void {
    if (!keepPrevious) this.clear();
    const key = uri.toString();
    const prev = keepPrevious ? this.state.get(key) ?? [] : [];
    this.state.set(key, [...prev, ...ranges]);
    this.applyTo(key);
  }

  clear(uri?: vscode.Uri): void {
    const keys = uri ? [uri.toString()] : [...this.state.keys()];
    for (const key of keys) {
      this.state.delete(key);
      this.applyTo(key);
    }
  }

  files(): string[] {
    return [...this.state.keys()];
  }

  rangesFor(uri: vscode.Uri): HighlightRange[] {
    return this.state.get(uri.toString()) ?? [];
  }

  private applyTo(key: string): void {
    for (const ed of vscode.window.visibleTextEditors) if (ed.document.uri.toString() === key) this.apply(ed);
  }

  private isDiffEditor(editor: vscode.TextEditor): boolean {
    const scheme = editor.document?.uri?.scheme;
    if (scheme === 'agent-review') return true;
    const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input as { original?: unknown; modified?: unknown } | undefined;
    return !!(input && 'original' in input && 'modified' in input);
  }

  private apply(editor: vscode.TextEditor): void {
    const doc = editor.document;
    const ranges = this.state.get(doc.uri.toString()) ?? [];
    const last = doc.lineCount;
    const clamp = (n: number) => Math.min(Math.max(n, 1), last);

    for (const [style, type] of this.styleTypes) {
      editor.setDecorations(
        type,
        ranges.filter((r) => r.style === style).map((r) => new vscode.Range(clamp(r.start) - 1, 0, clamp(r.end) - 1, 0)),
      );
    }

    editor.setDecorations(
      this.noteType,
      ranges
        .filter((r) => r.note && !r.hidden)
        .map((r) => {
          const line = doc.lineAt(clamp(r.start) - 1);
          return {
            range: new vscode.Range(line.range.end, line.range.end),
            renderOptions: { after: { contentText: `◀ ${r.note}` } },
            hoverMessage: r.note,
          };
        }),
    );

    const dimOn =
      !this.isDiffEditor(editor) &&
      (vscode.workspace.getConfiguration('cursorWalkthrough').get<boolean>('dimOtherLines', true) ?? true);
    const dimmed = dimOn ? dimmedLineRanges(ranges, last).map(([a, b]) => new vscode.Range(a - 1, 0, b - 1, 0)) : [];
    editor.setDecorations(this.dimType, dimmed);
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
    this.styleTypes.forEach((t) => t.dispose());
    this.dimType.dispose();
    this.noteType.dispose();
  }
}
