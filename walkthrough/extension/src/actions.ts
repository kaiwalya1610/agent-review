import * as path from 'path';
import * as vscode from 'vscode';
import { HighlightRange, HighlightStyle, Highlighter, Nav, spotlightLayout } from './highlights';
import { assertInWorkspace, findFilesCached, inWorktree, isDenied, resolvePath, ResolvedPath, suggestSimilar, toRel, UserError } from './paths';
import { documentSymbols, enclosingDefinition, estimateBlockEnd, findSymbol } from './symbols';
import { startDataFlowTour } from './dataflowTour';
import { startDiffTour } from './diffTour';
import { startHistoryTour } from './historyTour';
import { startStackTraceTour } from './stackTour';
import { Example, example, exampleMarkdown, text } from './example';
import { hasExampleAnswer, inlinePanel, localExample } from './panel';
import { canAsk, isHidden, story, StepDryRun, StepMark, Tour, TourStep } from './tour';

export type Params = Record<string, unknown>;

const MAX_CODE_LINES = 300;

export interface SpotlightOpts {
  isCurrent?: () => boolean;
  note?: string;
  from?: string;
  ask?: string;
  hidden?: boolean;
  /** Short plain-language explanation shown in a panel right above the spotlighted code. */
  explain?: string[];
  /** Optional example values; used as a fallback if no authored explanation is present. */
  example?: Example;
  /** Generated or map fallback text used when neither authored explain nor a usable example is present. */
  fallbackExplain?: string[];
  fallbackHeading?: string;
  style?: HighlightStyle;
  keepPrevious?: boolean;
  select?: boolean;
  marks?: StepMark[];
  /** Leave keyboard focus where it is (the sidebar pane or architecture map keeps its arrow keys). */
  preserveFocus?: boolean;
  /** Keep active dry run alive when refreshing highlights inside the same stop. */
  preserveDryRun?: boolean;
  /** Author line of the explanation panel (default "In simple terms"). */
  heading?: string;
  /** Tour position; adds the Previous / Next / Dry run bar below the code. */
  nav?: Nav;
}

/** A tour step's dry_run: kept when it has inputs and at least one step (show_dry_run checks the lines). */
export function stepDryRun(p: Params): StepDryRun | undefined {
  const v = p.dry_run as Params | undefined;
  if (!v || typeof v !== 'object' || !Array.isArray(v.steps) || v.steps.length === 0 || v.inputs === undefined) return undefined;
  return { inputs: v.inputs, steps: v.steps as StepDryRun['steps'], output: v.output };
}

/** What the Dry run button plays: the step's own dry run, else one built from its example rows. */
export function dryRunOf(s: TourStep): StepDryRun | undefined {
  if (s.dryRun) return s.dryRun;
  const ex = s.example;
  if (!ex?.rows.length) return undefined;
  return {
    inputs: ex.say ?? 'No starting values supplied.',
    steps: ex.rows.map((r) => {
      // Example values usually read "total = 90"; split that into name and value.
      const m = r.value.match(/^([\w.$[\]'"]+)\s*=\s*(.+)$/);
      return { line: r.line, values: m ? { [m[1]]: m[2] } : r.value ? { value: r.value } : {}, note: r.what };
    }),
    output: ex.result,
  };
}

/** The editor column that holds code (never the architecture map's column). */
export function codeColumn(): vscode.ViewColumn {
  return (
    vscode.window.activeTextEditor?.viewColumn ??
    vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'file')?.viewColumn ??
    vscode.ViewColumn.One
  );
}

export function str(p: Params, key: string, required = true): string | undefined {
  const v = p[key];
  if (v === undefined || v === null || v === '') {
    if (required) throw new UserError(`Missing "${key}".`);
    return undefined;
  }
  if (typeof v !== 'string') throw new UserError(`"${key}" must be a string.`);
  return v;
}

export function int(p: Params, key: string, fallback?: number): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return fallback;
  const n = typeof v === 'string' ? parseInt(v, 10) : (v as number);
  if (!Number.isFinite(n)) throw new UserError(`"${key}" must be a number.`);
  return Math.trunc(n);
}

/** Explanation items: a list (or one string, a line per item), trimmed without truncating text. */
export function bullets(p: Params, key: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  const list = (Array.isArray(v) ? v : String(v).split('\n'))
    .map((b) => String(b).trim().replace(/^[-*•]\s+/, ''))
    .filter(Boolean)
    .slice(0, 8);
  return list.length ? list : undefined;
}

export function bool(p: Params, key: string, fallback: boolean): boolean {
  const v = p[key];
  return typeof v === 'boolean' ? v : fallback;
}

export function numbered(doc: vscode.TextDocument, start: number, end: number, cap = MAX_CODE_LINES): string {
  const last = Math.min(end, start + cap - 1);
  const width = String(last).length;
  const lines: string[] = [];
  for (let n = start; n <= last; n++) lines.push(`${String(n).padStart(width)} | ${doc.lineAt(n - 1).text}`);
  if (last < end) lines.push(`… (${end - last} more lines; call read_code with start_line=${last + 1})`);
  return lines.join('\n');
}

export class Actions {
  readonly tour: Tour;
  /** Called whenever the spotlight moves or goes away (the dry-run view clears its simulated values). */
  onSpotlight?: () => void;
  /** Optional provider for the active dry-run frame snapshot when reporting bare `current`. */
  getDryRunState?: () => unknown;
  /** Optional callback to restart the active dry run when an annotation replaces it. */
  onDryRunReplaced?: (step: TourStep) => void;
  private navSeq = 0;

  constructor(private readonly hl: Highlighter, onTourChange: () => void) {
    this.tour = new Tour(onTourChange);
  }

  async resolve(input: string): Promise<ResolvedPath> {
    try {
      return resolvePath(input);
    } catch (e) {
      if (e instanceof UserError && e.message.startsWith('File not found')) {
        const similar = await suggestSimilar(input);
        if (similar.length) throw new UserError(`${e.message} Did you mean: ${similar.join(', ')}`);
      }
      throw e;
    }
  }

  async show(uri: vscode.Uri, line: number, preserveFocus = false): Promise<vscode.TextEditor> {
    const doc = await vscode.workspace.openTextDocument(uri);
    const existing = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === uri.toString());
    const editor = await vscode.window.showTextDocument(doc, {
      // With the architecture map focused there is no active text editor; never open code over the map.
      viewColumn: existing?.viewColumn ?? vscode.window.activeTextEditor?.viewColumn ?? codeColumn(),
      preview: true,
      preserveFocus,
    });
    const pos = new vscode.Position(Math.max(0, Math.min(line, doc.lineCount) - 1), 0);
    editor.selection = new vscode.Selection(pos, pos);
    return editor;
  }

  /** Scroll so the range is centered (or top-aligned if taller than the viewport) and spotlight it. */
  private spotlight(editor: vscode.TextEditor, label: string, start: number, end: number, opts: SpotlightOpts) {
    const doc = editor.document;
    const range = new vscode.Range(start - 1, 0, end - 1, doc.lineAt(end - 1).text.length);
    const vis = editor.visibleRanges[0];
    const viewport = vis ? vis.end.line - vis.start.line : 30;
    const ex = localExample(opts.example, start, end);
    const hasAuthored = Boolean(opts.explain?.some((s) => s.trim()));
    const hasUsableEx = hasExampleAnswer(ex);
    const useFallback = !hasAuthored && !hasUsableEx && !opts.ask && Boolean(opts.fallbackExplain?.some((s) => s.trim()));
    const primary: HighlightRange = {
      start,
      end,
      style: opts.style ?? 'focus',
      label,
      note: opts.note,
      from: opts.from,
      ask: opts.ask,
      hidden: opts.hidden,
      explain: hasAuthored ? opts.explain : useFallback ? opts.fallbackExplain : undefined,
      example: ex,
      heading: hasAuthored ? opts.heading : useFallback ? opts.fallbackHeading : undefined,
      nav: opts.nav,
    };
    // Measure and render the exact same normalized panel content (7 lines chrome + visible text lines + 5 for nav).
    const panelInfo = inlinePanel(primary);
    const panel = (panelInfo.body ? 7 + panelInfo.lines : 0) + (opts.nav ? 5 : 0);
    const layout = spotlightLayout(start, end, doc.lineCount, viewport, panel, Boolean(panelInfo.body), Boolean(opts.nav));
    if (layout.navLine !== undefined) primary.navLine = layout.navLine;
    if (opts.select) editor.selection = new vscode.Selection(range.start, range.end);
    const marks = (opts.marks ?? [])
      .filter((m) => m.line >= 1 && m.line <= doc.lineCount)
      .map((m) => ({ start: m.line, end: m.line, style: m.style, note: m.line === start ? undefined : m.note }));
    this.hl.set(doc.uri, [primary, ...marks], opts.keepPrevious ?? false);
    // Only now: revealing while the last step's panels stand above the range lands too far down once they go.
    editor.revealRange(
      new vscode.Range(layout.revealStart, 0, layout.revealEnd, 0),
      layout.overflow ? vscode.TextEditorRevealType.AtTop : vscode.TextEditorRevealType.InCenter,
    );
    if (!opts.preserveDryRun) this.onSpotlight?.();
  }

  private clampRange(doc: vscode.TextDocument, startIn: number, endIn: number): [number, number] {
    let start = Math.max(1, Math.min(startIn, doc.lineCount));
    let end = Math.max(1, Math.min(endIn, doc.lineCount));
    if (end < start) [start, end] = [end, start];
    return [start, end];
  }

  /** Open, scroll, spotlight, return the code. */
  async showRange(input: string, startIn: number, endIn: number, opts: SpotlightOpts) {
    const r = await this.resolve(input);
    return this.showUri(r.uri, r.rel, startIn, endIn, opts);
  }

  /** Like showRange, for any document (including a file at an older commit). */
  async showUri(uri: vscode.Uri, label: string, startIn: number, endIn: number, opts: SpotlightOpts) {
    const doc = await vscode.workspace.openTextDocument(uri);
    const [start, end] = this.clampRange(doc, startIn, endIn);
    if (opts.isCurrent && !opts.isCurrent()) return { stale: true };
    const editor = await this.show(uri, start, opts.preserveFocus);
    if (opts.isCurrent && !opts.isCurrent()) return { stale: true };
    this.spotlight(editor, label, start, end, opts);
    return { path: label, start_line: start, end_line: end, total_lines: doc.lineCount, code: numbered(doc, start, end) };
  }

  /** Open a side-by-side diff and spotlight lines on its right-hand side. */
  async showDiff(left: vscode.Uri, right: vscode.Uri, title: string, label: string, startIn: number, endIn: number, opts: SpotlightOpts) {
    const doc = await vscode.workspace.openTextDocument(right);
    const [start, end] = this.clampRange(doc, startIn, endIn);
    const sel = new vscode.Range(start - 1, 0, start - 1, 0);
    await vscode.commands.executeCommand('vscode.diff', left, right, title, { preview: true, viewColumn: codeColumn(), selection: sel });
    let editor: vscode.TextEditor | undefined;
    for (let i = 0; i < 20 && !editor; i++) {
      editor = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === right.toString());
      if (!editor) await new Promise((r) => setTimeout(r, 50));
    }
    if (editor) this.spotlight(editor, label, start, end, opts);
    return { path: label, start_line: start, end_line: end, total_lines: doc.lineCount, view: 'diff', code: numbered(doc, start, end) };
  }

  async locateSymbol(name: string, inPath?: string) {
    const uri = inPath ? (await this.resolve(inPath)).uri : undefined;
    const hits = await findSymbol(name, uri);
    if (hits.length === 0) {
      throw new UserError(`No definition found for "${name}"${inPath ? ` in ${inPath}` : ''}. Try search_code or list_symbols.`);
    }
    return hits;
  }

  private async positionFor(p: Params): Promise<{ uri: vscode.Uri; pos: vscode.Position }> {
    const symbol = str(p, 'symbol', false);
    const file = str(p, 'path', false);
    const line = int(p, 'line');
    if (file && line) {
      const r = await this.resolve(file);
      const doc = await vscode.workspace.openTextDocument(r.uri);
      const l = Math.max(1, Math.min(line, doc.lineCount)) - 1;
      const text = doc.lineAt(l).text;
      let col = (int(p, 'column') ?? 0) - 1;
      if (col < 0 && symbol) col = text.search(new RegExp(`\\b${symbol.split('.').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`));
      if (col < 0) col = text.length - text.trimStart().length;
      return { uri: r.uri, pos: new vscode.Position(l, col) };
    }
    if (!symbol) throw new UserError('Provide either "symbol", or "path" + "line".');
    const hit = (await this.locateSymbol(symbol, file))[0];
    const doc = await vscode.workspace.openTextDocument(hit.uri);
    const text = doc.lineAt(hit.start - 1).text;
    const short = symbol.split(/[.#:]+/).pop()!;
    const col = Math.max(0, text.indexOf(short));
    return { uri: hit.uri, pos: new vscode.Position(hit.start - 1, col) };
  }

  // ---- RPC methods -------------------------------------------------------------------------

  readonly methods: Record<string, (p: Params) => Promise<unknown>> = {
    status: async () => {
      const ed = vscode.window.activeTextEditor;
      const vis = ed?.visibleRanges[0];
      return {
        app: vscode.env.appName,
        workspace_folders: (vscode.workspace.workspaceFolders ?? []).map((f) => ({ name: f.name, path: f.uri.fsPath })),
        active_file: ed && ed.document.uri.scheme === 'file' ? toRel(ed.document.uri) : null,
        cursor_line: ed ? ed.selection.active.line + 1 : null,
        visible_lines: vis ? [vis.start.line + 1, vis.end.line + 1] : null,
        highlighted_files: this.hl.files().map((k) => toRel(vscode.Uri.parse(k))),
        tour: this.tour.summary(),
      };
    },

    readCode: async (p) => {
      const r = await this.resolve(str(p, 'path')!);
      const doc = await vscode.workspace.openTextDocument(r.uri);
      const start = Math.max(1, int(p, 'start_line', 1)!);
      const end = Math.min(doc.lineCount, int(p, 'end_line', Math.min(doc.lineCount, start + 199))!);
      if (start > doc.lineCount) throw new UserError(`${r.rel} has only ${doc.lineCount} lines.`);
      return { path: r.rel, language: doc.languageId, total_lines: doc.lineCount, start_line: start, end_line: end, code: numbered(doc, start, end, 400) };
    },

    listFiles: async (p) => {
      const glob = str(p, 'glob', false) ?? '**/*';
      const limit = Math.min(int(p, 'limit', 200)!, 1000);
      const found = await findFilesCached(glob, limit * 2);
      const files = found
        .map(toRel)
        .filter((r) => !isDenied(r))
        .sort()
        .slice(0, limit);
      return { count: files.length, truncated: found.length >= limit * 2, files };
    },

    searchCode: async (p) => {
      const query = str(p, 'query')!;
      const isRegex = bool(p, 'regex', false);
      const caseSensitive = bool(p, 'case_sensitive', false);
      const limit = Math.min(int(p, 'limit', 50)!, 300);
      let re: RegExp;
      try {
        re = new RegExp(isRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? '' : 'i');
      } catch (e) {
        throw new UserError(`Invalid regex: ${(e as Error).message}`);
      }
      const files = await findFilesCached(str(p, 'glob', false) ?? '**/*', 6000);
      const matches: { path: string; line: number; text: string }[] = [];
      let scanned = 0;
      for (let i = 0; i < files.length && matches.length < limit; i += 32) {
        const batch = files.slice(i, i + 32).filter((f) => !isDenied(toRel(f)));
        const contents = await Promise.all(
          batch.map(async (f) => {
            try {
              const bytes = await vscode.workspace.fs.readFile(f);
              if (bytes.length > 1_500_000 || bytes.subarray(0, 8000).includes(0)) return null;
              return { f, text: Buffer.from(bytes).toString('utf8') };
            } catch {
              return null;
            }
          }),
        );
        for (const c of contents) {
          if (!c) continue;
          scanned++;
          // A plain-text query cannot match a line unless it is in the file, so skip the line split
          // for the many files without it. (Not for regexes: ^, $ and lookarounds differ across lines.)
          if (!isRegex && !re.test(c.text)) continue;
          const lines = c.text.split(/\r?\n/);
          for (let n = 0; n < lines.length && matches.length < limit; n++) {
            if (re.test(lines[n])) matches.push({ path: toRel(c.f), line: n + 1, text: lines[n].trim().slice(0, 200) });
          }
        }
      }
      return { query, files_scanned: scanned, count: matches.length, truncated: matches.length >= limit, matches };
    },

    listSymbols: async (p) => {
      const r = await this.resolve(str(p, 'path')!);
      const doc = await vscode.workspace.openTextDocument(r.uri);
      const syms = await documentSymbols(doc);
      const noisy = ['Variable', 'Property', 'Field', 'Constant', 'String', 'Key'];
      const keep = syms.filter((s) => s.depth === 0 || (s.depth <= 2 && !noisy.includes(s.kind)));
      return {
        path: r.rel,
        total_lines: doc.lineCount,
        source: syms[0]?.source ?? 'none',
        symbols: keep.slice(0, 300).map((s) => ({ name: s.name, kind: s.kind, container: s.container, start_line: s.start, end_line: s.end, depth: s.depth })),
      };
    },

    openFile: async (p) => {
      const r = await this.resolve(str(p, 'path')!);
      const line = int(p, 'line', 1)!;
      const editor = await this.show(r.uri, line);
      const l = editor.selection.active.line;
      editor.revealRange(new vscode.Range(l, 0, l, 0), vscode.TextEditorRevealType.InCenter);
      return { path: r.rel, line: l + 1, total_lines: editor.document.lineCount };
    },

    showLines: async (p) =>
      this.showRange(str(p, 'path')!, int(p, 'start_line')!, int(p, 'end_line', int(p, 'start_line'))!, {
        note: str(p, 'note', false),
        explain: bullets(p, 'explain'),
        example: example(p, 'example'),
        style: (str(p, 'style', false) as HighlightStyle) ?? 'focus',
        keepPrevious: bool(p, 'keep_previous', false),
        select: bool(p, 'select', false),
      }),

    showSymbol: async (p) => {
      const name = str(p, 'name')!;
      const hits = await this.locateSymbol(name, str(p, 'path', false));
      const best = hits[0];
      const shown = await this.showRange(best.path, best.start, best.end, {
        note: str(p, 'note', false),
        explain: bullets(p, 'explain'),
        example: example(p, 'example'),
        style: (str(p, 'style', false) as HighlightStyle) ?? 'focus',
        keepPrevious: bool(p, 'keep_previous', false),
      });
      return {
        symbol: { name: best.name, kind: best.kind, container: best.container },
        ...shown,
        other_matches: hits.slice(1, 6).map((h) => `${h.path}:${h.start} (${h.kind} ${h.name})`),
      };
    },

    clearHighlights: async (p) => {
      const file = str(p, 'path', false);
      this.hl.clear(file ? (await this.resolve(file)).uri : undefined);
      this.onSpotlight?.();
      return { cleared: file ?? 'all' };
    },

    findReferences: async (p) => {
      const { uri, pos } = await this.positionFor(p);
      const locs = (await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', uri, pos)) ?? [];
      const limit = Math.min(int(p, 'limit', 60)!, 300);
      const refs: { path: string; line: number; text: string }[] = [];
      for (const l of locs) {
        if (l.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(l.uri)) continue;
        const rel = toRel(l.uri);
        if (isDenied(rel) || inWorktree(rel)) continue;
        const doc = await vscode.workspace.openTextDocument(l.uri);
        refs.push({ path: rel, line: l.range.start.line + 1, text: doc.lineAt(l.range.start.line).text.trim().slice(0, 200) });
        if (refs.length >= limit) break;
      }
      return {
        at: `${toRel(uri)}:${pos.line + 1}`,
        count: refs.length,
        references: refs,
        note: refs.length === 0 ? 'No references from the language server (it may not be running for this language). Try search_code.' : undefined,
      };
    },

    goToDefinition: async (p) => {
      const { uri, pos } = await this.positionFor(p);
      const res =
        (await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', uri, pos)) ?? [];
      const defs: { uri: vscode.Uri; start: number; end: number }[] = res.map((d) =>
        'targetUri' in d
          ? { uri: d.targetUri, start: d.targetRange.start.line + 1, end: d.targetRange.end.line + 1 }
          : { uri: d.uri, start: d.range.start.line + 1, end: d.range.end.line + 1 },
      );
      const inWs = defs.filter((d) => d.uri.scheme === 'file' && vscode.workspace.getWorkspaceFolder(d.uri) && !isDenied(toRel(d.uri)) && !inWorktree(toRel(d.uri)));
      if (inWs.length === 0) {
        return { found: false, note: defs.length ? 'Definition is outside the workspace (library code).' : 'No definition found by the language server.' };
      }
      const d = inWs[0];
      if (d.end <= d.start) {
        const doc = await vscode.workspace.openTextDocument(d.uri);
        d.end = estimateBlockEnd(doc, d.start - 1) + 1;
      }
      if (bool(p, 'show', true)) {
        return { found: true, ...(await this.showRange(toRel(d.uri), d.start, d.end, { note: str(p, 'note', false), explain: bullets(p, 'explain'), example: example(p, 'example') })) };
      }
      return { found: true, path: toRel(d.uri), start_line: d.start, end_line: d.end };
    },

    getUserFocus: async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document.uri.scheme !== 'file') throw new UserError('No file editor is focused in Cursor.');
      const { rel } = assertInWorkspace(ed.document.uri);
      const doc = ed.document;
      const sel = ed.selection;
      const syms = await documentSymbols(doc);
      const formatEnclosing = (hit: ReturnType<typeof enclosingDefinition>) =>
        hit ? { name: hit.name, kind: hit.kind, start_line: hit.start, end_line: hit.end } : null;
      if (!sel.isEmpty) {
        const s = sel.start.line + 1;
        const e = sel.end.character === 0 && sel.end.line > sel.start.line ? sel.end.line : sel.end.line + 1;
        return {
          path: rel,
          kind: 'selection',
          start_line: s,
          end_line: e,
          enclosing_symbol: formatEnclosing(enclosingDefinition(syms, s, e)),
          code: numbered(doc, s, e, 250),
        };
      }
      const cur = sel.active.line + 1;
      const vis = ed.visibleRanges[0];
      const s = Math.max(1, cur - 15);
      const e = Math.min(doc.lineCount, cur + 15);
      return {
        path: rel,
        kind: 'cursor',
        cursor_line: cur,
        visible_lines: vis ? [vis.start.line + 1, vis.end.line + 1] : null,
        enclosing_symbol: formatEnclosing(enclosingDefinition(syms, cur, cur)),
        start_line: s,
        end_line: e,
        code: numbered(doc, s, e),
      };
    },

    startTour: async (p) => {
      const title = str(p, 'title')!;
      const raw = p.steps;
      if (!Array.isArray(raw) || raw.length === 0) throw new UserError('"steps" must be a non-empty array.');
      const steps: TourStep[] = [];
      const problems: string[] = [];
      for (const [i, s] of raw.entries()) {
        const step = s as Params;
        try {
          const symbol = str(step, 'symbol', false);
          const file = str(step, 'path', !symbol);
          let start = int(step, 'start_line');
          let end = int(step, 'end_line');
          let rel = file ? (await this.resolve(file)).rel : undefined;
          if (symbol && (!start || !rel)) {
            const hit = (await this.locateSymbol(symbol, file))[0];
            rel = hit.path;
            start = hit.start;
            end = hit.end;
          }
          if (!start) throw new UserError('needs start_line or symbol');
          const s: TourStep = { path: rel!, start, end: end ?? start, title: str(step, 'title', false), note: str(step, 'note', false), explain: bullets(step, 'explain'), example: example(step, 'example'), dryRun: stepDryRun(step), ...story(step) };
          if (s.ask && !canAsk(s)) problems.push(`step ${i + 1}: "ask" needs an example or explain to reveal`);
          steps.push(s);
        } catch (e) {
          problems.push(`step ${i + 1}: ${(e as Error).message}`);
        }
      }
      if (problems.length) throw new UserError(`Tour not started. Fix these steps:\n${problems.join('\n')}`);
      this.tour.start(title, steps, 'manual', text(p.scenario, 200));
      return this.goToStep(int(p, 'start_at', 1)! - 1);
    },

    tourStep: async (p) => {
      if (!this.tour.active) throw new UserError('No tour is running. Call start_tour first.');
      const action = str(p, 'action', false) ?? 'next';
      const t = this.tour;
      // Optional revision guard prevents double-Next from skipping a checkpoint.
      const expectedRev = int(p, 'expected_revision');
      if (expectedRev !== undefined && expectedRev !== this.navSeq) {
        return { stale: true, revision: this.navSeq, ...t.summary() };
      }
      const explain = bullets(p, 'explain');
      const ex = example(p, 'example');
      const run = stepDryRun(p);
      const hasPayload = !!(explain || ex || run);
      const go = (i: number) => {
        if (explain && t.steps[i]) t.steps[i].explain = explain;
        if (ex && t.steps[i]) t.steps[i].example = ex;
        if (run && t.steps[i]) t.steps[i].dryRun = run;
        return this.goToStep(i);
      };
      switch (action) {
        case 'annotate':
          return this.annotate(p.steps);
        case 'next': {
          const shown = await this.reveal();
          if (shown) return shown;
          if (t.index >= t.steps.length - 1) return { done: true, message: 'That was the last step.', ...t.summary() };
          return go(t.index + 1);
        }
        case 'prev':
          return go(Math.max(0, t.index - 1));
        case 'goto':
          return go((int(p, 'index') ?? 1) - 1);
        case 'current': {
          if (!hasPayload) {
            const s = t.steps[t.index];
            return {
              tour: t.title,
              step: t.index + 1,
              total: t.steps.length,
              is_last: t.index === t.steps.length - 1,
              revision: this.navSeq,
              title: s?.title,
              note: s?.note,
              from: s?.from,
              ask: s?.ask,
              ...(s?.ask ? { answer: isHidden(s) ? 'hidden' : 'revealed' } : {}),
              dry_run_state: this.getDryRunState?.(),
            };
          }
          // Payload-bearing current routes through atomic validated annotation in place.
          return this.annotate([{ step: t.index + 1, ...(explain ? { explain } : {}), ...(ex ? { example: p.example } : {}), ...(run ? { dry_run: p.dry_run } : {}) }]);
        }
        case 'stop':
          t.stop();
          this.hl.clear();
          this.onSpotlight?.();
          return { stopped: true };
        default:
          throw new UserError(`Unknown action "${action}". Use next, prev, goto, current, annotate or stop.`);
      }
    },

    startDiffTour: (p) => startDiffTour(this, p),
    startHistoryTour: (p) => startHistoryTour(this, p),
    startStackTraceTour: (p) => startStackTraceTour(this, p),
    startDataFlowTour: (p) => startDataFlowTour(this, p),

    exportCodeTour: async (p) => {
      if (!this.tour.active) throw new UserError('No tour to export. Call start_tour first.');
      const folder = vscode.workspace.workspaceFolders?.[0];
      if (!folder) throw new UserError('No workspace folder open.');
      const title = str(p, 'title', false) ?? this.tour.title;
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'walkthrough';
      const target = vscode.Uri.joinPath(folder.uri, '.tours', `${slug}.tour`);
      const body = {
        $schema: 'https://aka.ms/codetour-schema',
        title,
        steps: this.tour.steps.flatMap((s) => {
          // Steps at an older commit have no stable place in the working tree.
          if (s.uri) return [];
          let r: ResolvedPath;
          try {
            r = resolvePath(s.path);
          } catch {
            return [];
          }
          return [
            {
              file: path.relative(folder.uri.fsPath, r.abs).split(path.sep).join('/'),
              line: s.end,
              selection: { start: { line: s.start, character: 1 }, end: { line: s.end, character: 1 } },
              title: s.title,
              description: [
                s.note ?? s.title ?? '',
                s.from ?? '',
                s.ask ?? '',
                s.example ? exampleMarkdown(s.example) : (s.explain ?? []).map((b) => `- ${b}`).join('\n'),
                s.detail ?? '',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ];
        }),
      };
      if (body.steps.length === 0) throw new UserError('None of this tour\'s steps point at files in the working tree, so there is nothing to export.');
      await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(body, null, 2) + '\n', 'utf8'));
      return { written: toRel(target), steps: body.steps.length, skipped: this.tour.steps.length - body.steps.length || undefined };
    },
  };

  /** Start a tour built by one of the tour generators and show its first step. */
  async startGenerated(title: string, kind: string, steps: TourStep[], extra: Record<string, unknown> = {}) {
    if (steps.length === 0) throw new UserError('Nothing to tour.');
    this.tour.start(title, steps, kind);
    const first = await this.goToStep(0);
    return {
      ...extra,
      ...first,
      outline: this.tour.summary()?.steps,
      next: `The user can click Next / Dry run under the code without you, and each panel only shows ${
        kind === 'diff' ? 'a generated summary of the changed lines' : "the generator's summary"
      } until you explain it. Inspect the returned outline and current workspace files with read_code (never pass a historical "@ sha" label to read_code; use each step's diff, detail, and commit metadata for past revisions). Then call tour_step with action "annotate" and 1-based steps to fill grounded explain (1-2 brief sentences) and from (plus optional dry_run or example); annotation preserves step order and ranges, and ungrounded historical steps can wait until shown.`,
    };
  }

  /**
   * Validate the whole annotation batch on candidate copies before mutating the Tour.
   * If any row is invalid, nothing changes and prior order, ranges and state are preserved.
   */
  private async annotate(raw: unknown) {
    const t = this.tour;
    if (!Array.isArray(raw) || raw.length === 0) throw new UserError('"steps" must list at least one { step, explain | example | dry_run | ask | from }.');
    const candidates = new Map<number, { step: TourStep; replacedDryRun: boolean }>();
    const problems: string[] = [];
    for (const [i, a] of raw.entries()) {
      const q = (a ?? {}) as Params;
      const n = int(q, 'step');
      const orig = n ? t.steps[n - 1] : undefined;
      if (!orig || !n) {
        problems.push(`entry ${i + 1}: "step" must be between 1 and ${t.steps.length}`);
        continue;
      }
      const explain = bullets(q, 'explain');
      const ex = example(q, 'example');
      const run = stepDryRun(q);
      const { from, ask } = story(q);
      if (!explain && !ex && !run && !ask && !from) {
        problems.push(`step ${n}: needs explain, example, dry_run, ask or from`);
        continue;
      }
      const outside = [...(ex?.rows ?? []), ...(run?.steps ?? [])].map((r) => Number(r.line)).filter((l) => !(l >= orig.start && l <= orig.end));
      if (outside.length) {
        problems.push(`step ${n}: line${outside.length > 1 ? 's' : ''} ${[...new Set(outside)].join(', ')} outside its range ${orig.start}-${orig.end} (outside the highlighted lines, check the step range)`);
        continue;
      }
      const prior = candidates.get(n - 1)?.step ?? { ...orig };
      if (explain) prior.explain = explain;
      if (ex) prior.example = ex;
      if (run) prior.dryRun = run;
      if (from) prior.from = from;
      if (ask) {
        if (canAsk(prior)) {
          prior.ask = ask;
          prior.revealed = false;
        } else {
          problems.push(`step ${n}: "ask" needs an example or explain to reveal`);
          continue;
        }
      }
      candidates.set(n - 1, { step: prior, replacedDryRun: !!run || (candidates.get(n - 1)?.replacedDryRun ?? false) });
    }
    // Atomic: if any entry had a problem, leave the entire Tour untouched.
    if (problems.length) {
      return {
        annotated: [],
        missing: t.steps.map((s, i) => (s.explain || s.example ? 0 : i + 1)).filter(Boolean),
        problems,
        on_screen: t.index + 1,
      };
    }
    const done: number[] = [];
    let replacedOnScreen = false;
    for (const [idx, entry] of candidates) {
      t.steps[idx] = entry.step;
      done.push(idx + 1);
      if (idx === t.index && entry.replacedDryRun) replacedOnScreen = true;
    }
    const onScreenEdited = done.includes(t.index + 1);
    const shown = onScreenEdited ? await this.goToStep(t.index, { preserveDryRun: !replacedOnScreen }) : undefined;
    if (replacedOnScreen) this.onDryRunReplaced?.(t.steps[t.index]);
    if (!onScreenEdited && done.length > 0) t.changed(); // emit one new projection for off-screen edits
    return {
      annotated: done,
      missing: t.steps.map((s, i) => (s.explain || s.example ? 0 : i + 1)).filter(Boolean),
      on_screen: t.index + 1,
      ...(shown ? { refreshed: true, title: shown.title } : {}),
    };
  }

  async reveal() {
    if (this.tour.reveal()) return this.goToStep(this.tour.index, { preserveDryRun: true });
    return undefined;
  }

  async goToStep(index: number, extraOpts: { preserveDryRun?: boolean; preserveFocus?: boolean } = {}) {
    const t = this.tour;
    if (index < 0 || index >= t.steps.length) throw new UserError(`Step must be between 1 and ${t.steps.length}.`);
    const seq = ++this.navSeq;
    const s = t.steps[index];
    const opts: SpotlightOpts = {
      isCurrent: () => seq === this.navSeq && t.steps[index] === s,
      note: s.note ?? s.title,
      explain: s.explain,
      example: s.example,
      fallbackExplain: s.summary?.bullets,
      fallbackHeading: s.summary?.heading,
      from: s.from,
      ask: s.ask,
      hidden: isHidden(s),
      style: s.style,
      marks: s.marks,
      preserveFocus: extraOpts.preserveFocus ?? true,
      preserveDryRun: extraOpts.preserveDryRun ?? (index === t.index),
      nav: {
        step: index + 1,
        total: t.steps.length,
        next: t.steps[index + 1]?.note ?? t.steps[index + 1]?.title ?? t.steps[index + 1]?.path,
        scenario: t.scenario || undefined,
        reveal: isHidden(s),
        dryRun: !isHidden(s) && !!dryRunOf(s),
      },
    };
    let shown;
    if (s.diff) {
      shown = await this.showDiff(vscode.Uri.parse(s.diff.left), vscode.Uri.parse(s.diff.right), s.diff.title, s.path, s.start, s.end, opts);
    } else if (s.uri) {
      shown = await this.showUri(vscode.Uri.parse(s.uri), s.path, s.start, s.end, opts);
    } else {
      shown = await this.showRange(s.path, s.start, s.end, opts);
    }
    // Commit index ONLY after reveal succeeds and no newer navigation superseded this call.
    if (seq !== this.navSeq || t.steps[index] !== s) return { stale: true, revision: this.navSeq, ...t.summary() };
    t.index = index;
    t.changed();
    return {
      tour: t.title,
      step: index + 1,
      total: t.steps.length,
      revision: this.navSeq,
      is_last: index === t.steps.length - 1,
      title: s.title,
      note: s.note,
      from: s.from,
      ask: s.ask,
      ...(s.ask ? { answer: isHidden(s) ? 'hidden' : 'revealed' } : {}),
      detail: s.detail,
      marked_lines: s.marks?.length ? s.marks.map((m) => (m.note ? `${m.line} (${m.note})` : m.line)) : undefined,
      ...shown,
      diff: s.patch,
    };
  }
}
