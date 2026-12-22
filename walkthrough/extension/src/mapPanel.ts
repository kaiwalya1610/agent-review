import * as vscode from 'vscode';
import { Actions, bool, bullets, codeColumn, int, Params, str } from './actions';
import {
  ArchGraph,
  buildGraph,
  CODE_EXT,
  DEFAULT_EXCLUDE,
  FileOutline,
  Flow,
  flowFrom,
  importFlow,
  makeContext,
  ModuleEdge,
  outline,
  parseImports,
  resolveCard,
  resolveImport,
  scopeFiles,
  symbolUsers,
  withFlow,
} from './archgraph';
import { Example, example } from './example';
import { Highlighter } from './highlights';
import { FILE_CARDS_MAX, MAP_BODY, MAP_CSS, MAP_SCRIPT } from './mapView';
import { toRel, UserError } from './paths';
import { workspaceFiles } from './stackTour';
import { estimateBlockEnd } from './symbols';
import { webviewHtml } from './webview';

const MAX_FILES = 5000;
/** Most starting points listed in a result; the map's own list has them all. */
const STARTS_MAX = 30;

/** tsconfig/jsconfig "paths" + "baseUrl" (comments and trailing commas tolerated). */
async function readAliases(): Promise<{ prefix: string; targets: string[] }[]> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return [];
  const multi = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
  const pre = multi ? `${folder.name}/` : '';
  for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.base.json']) {
    try {
      const raw = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, name))).toString('utf8');
      const json = JSON.parse(raw.replace(/\/\*[\s\S]*?\*\/|(^|[^:"])\/\/.*$/gm, '$1').replace(/,(\s*[}\]])/g, '$1'));
      const co = json.compilerOptions ?? {};
      const base = String(co.baseUrl ?? '.').replace(/^\.\/?/, '').replace(/\/$/, '');
      const join = (t: string) => pre + [base, t.replace(/^\.\//, '')].filter(Boolean).join('/');
      const out = Object.entries((co.paths ?? {}) as Record<string, string[]>).map(([k, v]) => ({
        prefix: k.replace(/\*$/, ''),
        targets: v.map((t) => join(t.replace(/\*$/, ''))),
      }));
      if (co.baseUrl) out.push({ prefix: '', targets: [join('')] });
      return out;
    } catch {
      /* try next */
    }
  }
  return [];
}

async function readGoModule(): Promise<string | undefined> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;
  try {
    const raw = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, 'go.mod'))).toString('utf8');
    return /^module\s+(\S+)/m.exec(raw)?.[1];
  } catch {
    return undefined;
  }
}

/** A string list parameter: undefined when absent, [] to clear. */
function strList(p: Params, key: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  if (!Array.isArray(v)) throw new UserError(`"${key}" must be a list of paths or globs.`);
  return v.map(String).map((s) => s.trim()).filter(Boolean);
}

/** A note's target: an exact or suffix file path ("archgraph.ts"), else a card by exact id or unique suffix. */
function noteTarget(g: ArchGraph, name: string): string | undefined {
  const n = name.trim().replace(/^\.?\//, '');
  if (Object.prototype.hasOwnProperty.call(g.moduleOf, n)) return n;
  const files = Object.keys(g.moduleOf).filter((f) => f.endsWith('/' + n));
  if (files.length === 1) return files[0];
  return resolveCard(g, n).id;
}

/** Which files the map is drawn from. Kept across calls until the assistant (or the user) changes it. */
interface Scope {
  /** Only these files (paths, folders or globs). Undefined: every file not excluded. */
  include?: string[];
  exclude: string[];
  /** Dotted "via" arrows between chosen files that reach each other only through files left out. */
  indirect: boolean;
}

/** A map built from the workspace, not yet on screen (a bad call never replaces the map on screen). */
interface Built {
  graph: ArchGraph;
  outlines: Record<string, FileOutline>;
  flow: Record<string, Record<string, string[]>>;
  users: Record<string, Record<string, string[]>>;
  warnings: string[];
  /** Files left out by exclude (none with include). */
  excluded: number;
}

/**
 * Side panel with the project as a flowchart of file (or folder) cards and their import edges, each
 * card showing what it does and what it defines. The card of whatever file is on screen lights up as
 * the walkthrough moves; the assistant can light a path ("api → services → db") and write a plain
 * description per card; clicking opens code. Each step of the map's tour opens the card's file next
 * to the map with the functions its caption lists spotlighted.
 *
 * The assistant controls what is drawn: "include" draws only the files it names, "exclude" leaves files
 * out (tests by default, so they never hide entry points), "flow" starts from any card, "max_depth"
 * limits how far a flow follows imports, and "functions" picks which functions a card lists and the
 * tour spotlights.
 */
export class ArchitectureMap implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private graph?: ArchGraph;
  private outlines: Record<string, FileOutline> = {};
  /** What each file takes from each file it imports (names), and who uses each name a file defines. */
  private flow: Record<string, Record<string, string[]>> = {};
  private users: Record<string, Record<string, string[]>> = {};
  /** The assistant's descriptions, keyed by file path or folder id, and "path#symbol" for functions. */
  private notes: Record<string, string> = {};
  /** The assistant's worked examples, keyed like notes; the map's tour shows them above the spotlighted function. */
  private examples: Record<string, Example> = {};
  /** The functions the assistant picked per file: the card lists them and the tour spotlights them, in order. */
  private pins: Record<string, string[]> = {};
  private highlight: string[] = [];
  /** The starting point whose flow the map shows (null: the whole map). The user picks it in the map, the assistant with "flow". */
  private flowStart?: string | null;
  /** A flow made on request (any card, or a depth limit); made again after every rebuild. */
  private custom?: { start: string; maxDepth?: number };
  private scope: Scope = { exclude: DEFAULT_EXCLUDE, indirect: false };
  /** The folder the map was asked for ("root"), undefined for the whole workspace. */
  private root?: string;
  private depth?: number;
  private level?: ArchGraph['level'];
  private excluded = 0;
  /** Bumped per tour step so a slow file open never lands after a newer step. */
  private tourSeq = 0;
  private touring = false;
  private readonly subs: vscode.Disposable[] = [];
  private readonly embedded: boolean;
  private readonly onUpdate?: (snapshot: unknown) => void;

  constructor(
    private readonly actions: Actions,
    private readonly hl: Highlighter,
    opts?: { embedded?: boolean; onUpdate?: (snapshot: unknown) => void },
  ) {
    this.embedded = opts?.embedded ?? false;
    this.onUpdate = opts?.onUpdate;
    this.subs.push(vscode.window.onDidChangeActiveTextEditor(() => this.postFocus()));
  }

  /** Scoped view for the shared sidebar pane: current node, immediate neighbors, cycles, and expandable links. */
  scopedView(focusId?: string) {
    const g = this.graph;
    if (!g) return null;
    const focus = (focusId && g.nodes.find((n) => n.id === focusId)) || g.nodes[0];
    if (!focus) return { error: 'No nodes on map', nodes: [], edges: [], cycles: [] };
    const missingStart = !!(focusId && !g.nodes.some((n) => n.id === focusId));
    const directEdges = g.edges.filter((e) => e.from === focus.id || e.to === focus.id);
    const neighborIds = new Set<string>([focus.id]);
    for (const e of directEdges) { neighborIds.add(e.from); neighborIds.add(e.to); }
    const nodes = g.nodes.filter((n) => neighborIds.has(n.id)).map((n) => ({
      id: n.id, label: n.label, entry: n.entry, isFocus: n.id === focus.id, out: n.out, in: n.in,
    }));
    const edges = directEdges.map((e) => ({
      from: e.from, to: e.to, kind: e.via?.length ? 'indirect' : 'import', label: e.via?.length ? `via ${e.via.join(', ')}` : 'Import relationship', cycle: !!e.cycle,
    }));
    const cycles = g.edges.filter((e) => e.cycle).map((e) => ({ from: e.from, to: e.to }));
    return {
      level: g.level,
      focusId: focus.id,
      missingStart: missingStart ? focusId : undefined,
      totalNodes: g.nodes.length,
      totalEdges: g.edges.length,
      hiddenNodes: Math.max(0, g.nodes.length - nodes.length),
      nodes,
      edges,
      cycles,
      hasCycle: cycles.length > 0,
      flows: g.flows.map((f) => f.start),
    };
  }

  private currentModule(): string | undefined {
    const ed = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'file');
    if (!this.graph || !ed || ed.document.uri.scheme !== 'file') return undefined;
    return this.graph.moduleOf[toRel(ed.document.uri)];
  }

  private postFocus() {
    void this.panel?.webview.postMessage({ type: 'focus', current: this.currentModule() });
  }

  private post() {
    void this.panel?.webview.postMessage({
      type: 'graph',
      graph: this.graph,
      outlines: this.outlines,
      flow: this.flow,
      users: this.users,
      notes: this.notes,
      pins: this.pins,
      highlight: this.highlight,
      current: this.currentModule(),
      flowStart: this.flowStart,
      focus: this.scope.include?.length ? { files: Object.keys(this.graph?.moduleOf ?? {}).length } : null,
    });
  }

  /**
   * The flow the map opens on: the one starting at the file on screen, else the first that file is part
   * of, else the first; the whole map when no card has arrows.
   */
  private defaultFlow(g: ArchGraph): string | null {
    const flows = g.flows.filter((f) => f.edges.length);
    const cur = this.currentModule();
    return (flows.find((f) => f.start === cur) ?? flows.find((f) => f.nodes.some((n) => n.id === cur)) ?? flows[0])?.start ?? null;
  }

  /** Read the workspace and build the map for this scope, without putting it on screen. */
  private async scan(root: string | undefined, depth: number | undefined, level: ArchGraph['level'] | undefined, scope: Scope): Promise<Built> {
    const all = await workspaceFiles('**/*', 40000);
    let code = all.filter((f) => CODE_EXT.test(f) && !/\.d\.ts$|\.min\.js$/.test(f));
    if (root) code = code.filter((f) => f.startsWith(root.replace(/^\.?\/|\/$/g, '') + '/'));
    if (code.length === 0) throw new UserError(root ? `No source files under "${root}".` : 'No source files found in the workspace.');

    const warnings: string[] = [];
    const picked = scopeFiles(code, scope.include, scope.exclude);
    if (scope.include?.length) {
      if (!picked.files.length) throw new UserError(`"include" matched no source files: ${picked.unknown.join(', ')}. Use workspace-relative paths (see list_files).`);
      if (picked.unknown.length) warnings.push(`include: no file matches ${picked.unknown.map((u) => `"${u}"`).join(', ')}`);
      for (const [name, hits] of Object.entries(picked.ambiguous)) {
        warnings.push(`include: "${name}" matches ${hits.length} files (${hits.slice(0, 4).join(', ')}${hits.length > 4 ? ', …' : ''}); all are on the map. Pass the full path to pick one.`);
      }
    } else if (!picked.files.length) {
      throw new UserError(`Every source file is excluded. Pass "exclude": [] to keep them all.`);
    }
    const scoped = picked.files;
    // Limits count what will be drawn, so a focused map works in a repo of any size.
    if (scoped.length > MAX_FILES) {
      throw new UserError(`${scoped.length} source files is too many for one map. Pass "root" (e.g. "src") or "include" with the files you want.`);
    }
    if (level === 'files' && scoped.length > FILE_CARDS_MAX) {
      throw new UserError(`${scoped.length} files is too many for one card each. Pass "include" with the files you want, "root" to map one folder, or use level "folders".`);
    }

    // Imports resolve against every file name (no reading needed); only files on the map are read, plus
    // the rest when indirect links are asked for, since those run through files left off the map.
    const ctx = makeContext(code, await readAliases(), await readGoModule());
    const inScope = new Set(scoped);
    const toRead = scope.indirect && scope.include?.length ? code : scoped;
    const imports = new Map<string, string[]>();
    const outlines: Record<string, FileOutline> = {};
    const flow: Record<string, Record<string, string[]>> = {};
    const folders = vscode.workspace.workspaceFolders ?? [];
    for (let i = 0; i < toRead.length; i += 64) {
      await Promise.all(
        toRead.slice(i, i + 64).map(async (rel) => {
          const multi = folders.length > 1;
          const folder = multi ? folders.find((f) => rel.startsWith(f.name + '/')) : folders[0];
          if (!folder) return;
          const uri = vscode.Uri.joinPath(folder.uri, multi ? rel.slice(folder.name.length + 1) : rel);
          try {
            const bytes = await vscode.workspace.fs.readFile(uri);
            if (bytes.length > 400_000) return;
            const text = Buffer.from(bytes).toString('utf8');
            const specs = parseImports(rel, text);
            imports.set(rel, specs.map((s) => resolveImport(s, rel, ctx)).filter((t): t is string => !!t));
            if (!inScope.has(rel)) return;
            outlines[rel] = outline(rel, text);
            // Only what files on the map take from files on the map: the rest has no arrow to label.
            const takes = Object.fromEntries(Object.entries(importFlow(rel, text, ctx)).filter(([t]) => inScope.has(t)));
            if (Object.keys(takes).length) flow[rel] = takes;
          } catch {
            /* unreadable file: no edges */
          }
        }),
      );
    }
    const graph = buildGraph(scoped, imports, { root, depth, level, indirect: scope.indirect });
    return { graph, outlines, flow, users: symbolUsers(flow), warnings, excluded: scope.include?.length ? 0 : code.length - scoped.length };
  }

  /** Put a built map in place, keeping the assistant's highlight and flow where they still exist. */
  private commit(b: Built, scopeChanged: boolean) {
    this.graph = b.graph;
    this.outlines = b.outlines;
    this.flow = b.flow;
    this.users = b.users;
    this.excluded = b.excluded;
    const ids = new Set(b.graph.nodes.map((n) => n.id));
    this.highlight = this.highlight.filter((id) => ids.has(id));
    if (this.custom && ids.has(this.custom.start)) this.applyCustom(this.custom.start, this.custom.maxDepth);
    else this.custom = undefined;
    // A newly chosen set of files opens whole: those are exactly the cards the assistant asked for.
    if (scopeChanged && this.scope.include?.length) this.flowStart = this.custom ? this.custom.start : null;
    // The picked flow stays while this map has it; the whole map stays the whole map.
    else if (this.flowStart !== null && !b.graph.flows.some((f) => f.start === this.flowStart)) this.flowStart = this.defaultFlow(b.graph);
  }

  /** Make (or remake) the flow from any card, with an optional depth limit, and add it to the map's list. */
  private applyCustom(start: string, maxDepth?: number) {
    const g = this.graph!;
    // On a map of chosen files every chosen card stays; the flow only puts its start on top.
    withFlow(g, flowFrom(g, start, { maxDepth, all: !!this.scope.include?.length }));
    this.custom = { start, maxDepth };
  }

  async show(p: Params) {
    const root = str(p, 'root', false);
    const depth = int(p, 'depth');
    const level = str(p, 'level', false) as ArchGraph['level'] | undefined;
    const include = strList(p, 'include');
    const exclude = strList(p, 'exclude');
    const indirect = typeof p.indirect === 'boolean' ? p.indirect : undefined;
    const maxDepth = int(p, 'max_depth');
    if (maxDepth !== undefined && maxDepth < 1) throw new UserError('"max_depth" must be 1 or more.');
    const compact = bool(p, 'compact', false);

    // Everything is checked against the new map before anything changes on screen.
    const scope: Scope = {
      include: include === undefined ? this.scope.include : include.length ? include : undefined,
      exclude: exclude ?? this.scope.exclude,
      indirect: indirect ?? this.scope.indirect,
    };
    const scopeChanged = include !== undefined || exclude !== undefined || indirect !== undefined;
    // A new set of files picks its own folder and card size unless they are given again.
    const nextRoot = root !== undefined ? root || undefined : include !== undefined ? undefined : this.root;
    const nextLevel = level ?? (include !== undefined ? undefined : this.level);
    const nextDepth = depth ?? (include !== undefined || level !== undefined ? undefined : this.depth);
    const rebuild = !this.graph || bool(p, 'refresh', false) || root !== undefined || depth !== undefined || level !== undefined || scopeChanged;
    const built = rebuild ? await this.scan(nextRoot, nextDepth, nextLevel, scope) : undefined;
    const g0 = built?.graph ?? this.graph!;

    const flowName = str(p, 'flow', false);
    let flowId: string | null | undefined;
    if (flowName !== undefined) {
      if (/^(all|\*|whole( map)?)$/i.test(flowName.trim())) flowId = null;
      else {
        const hit = resolveCard(g0, flowName);
        if (!hit.id) {
          const what = hit.ambiguous
            ? `"${flowName}" matches several cards: ${hit.candidates.join(', ')}. Pass the full path.`
            : `Unknown flow "${flowName}": no card on this map has that path${scope.include?.length ? ' (the map shows only the "include" files)' : ''}.${hit.candidates.length ? ` Did you mean: ${hit.candidates.join(', ')}?` : ''}`;
          throw new UserError(what);
        }
        flowId = hit.id;
      }
    }
    if (maxDepth !== undefined && flowId === null) throw new UserError('"max_depth" limits a flow; it cannot be used with flow "all".');
    // A newly chosen set of files opens whole, so there is no flow to limit unless one is named.
    const flowKept = !(include?.length) && !!this.flowStart;
    if (maxDepth !== undefined && flowId === undefined && !flowKept) {
      throw new UserError('"max_depth" needs a flow: pass "flow" with the card to start from.');
    }

    // A new set of files with no flow named opens whole: an earlier flow or depth limit would hide some.
    if (include !== undefined && flowName === undefined) this.custom = undefined;
    if (built) {
      this.scope = scope;
      this.root = nextRoot;
      this.level = nextLevel;
      this.depth = nextDepth;
      this.commit(built, scopeChanged);
    }
    const g = this.graph!;
    const warnings = [...(built?.warnings ?? [])];
    const unknown: string[] = [];

    if (flowId === null) {
      this.flowStart = null;
      this.custom = undefined;
    } else if (flowId !== undefined) {
      const plain = g.flows.find((f) => f.start === flowId && !f.custom);
      // A START card's own flow when nothing is changed; otherwise one made from that card.
      if (plain && maxDepth === undefined && !this.scope.include?.length) this.custom = undefined;
      else this.applyCustom(flowId, maxDepth);
      this.flowStart = flowId;
    } else if (maxDepth !== undefined && this.flowStart) {
      this.applyCustom(this.flowStart, maxDepth);
    }

    if (Array.isArray(p.highlight)) {
      this.highlight = [];
      for (const w of (p.highlight as unknown[]).map(String)) {
        const id = resolveCard(g, w).id;
        if (id) this.highlight.push(id);
        else unknown.push(w);
      }
    }
    if (p.notes && typeof p.notes === 'object') {
      for (const [key, text] of Object.entries(p.notes as Record<string, unknown>)) {
        const [name, sym] = key.split('#');
        const target = noteTarget(g, name);
        if (target) this.notes[sym ? `${target}#${sym}` : target] = String(text);
        else unknown.push(key);
      }
    }
    if (p.examples && typeof p.examples === 'object') {
      for (const [key, v] of Object.entries(p.examples as Record<string, unknown>)) {
        const [name, sym] = key.split('#');
        const target = noteTarget(g, name);
        const ex = example({ v }, 'v');
        if (target && ex) this.examples[sym ? `${target}#${sym}` : target] = ex;
        else unknown.push(key);
      }
    }
    if (p.functions && typeof p.functions === 'object') {
      for (const [key, v] of Object.entries(p.functions as Record<string, unknown>)) {
        const target = noteTarget(g, key);
        const file = target && (this.outlines[target] ? target : g.nodes.find((n) => n.id === target)?.entry);
        if (!file || !this.outlines[file]) {
          unknown.push(key);
          continue;
        }
        const syms = this.outlines[file].symbols;
        const names = (Array.isArray(v) ? v : [v]).map(String);
        const ok = names.filter((n) => syms.some((x) => x.name === n || `${x.container}.${x.name}` === n));
        names.filter((n) => !ok.includes(n)).forEach((n) => unknown.push(`${key}#${n}`));
        if (ok.length) this.pins[file] = ok;
        else delete this.pins[file];
      }
    }

    // What is on screen: the picked flow, or the whole map.
    const shown = (this.flowStart && g.flows.find((f) => f.start === this.flowStart)) || undefined;
    const onScreen = new Set(shown ? shown.nodes.map((n) => n.id) : g.nodes.map((n) => n.id));
    if (Array.isArray(p.highlight) && this.highlight.length) {
      const off = this.highlight.filter((id) => !onScreen.has(id));
      // Exploring the whole project, a lit path may move the map to a flow that holds it, and says so.
      // With a flow or a set of files the assistant chose, the map stays put.
      if (off.length && flowId === undefined && !this.scope.include?.length && this.flowStart !== null) {
        const holds = (f: Flow) => this.highlight.every((id) => f.nodes.some((n) => n.id === id));
        const next = (g.flows.find((f) => f.start === this.highlight[0] && holds(f)) ?? g.flows.find(holds))?.start ?? null;
        this.flowStart = next;
        warnings.push(`highlight: switched to ${next ? `the flow of ${next}` : 'the whole map'} so the whole path is on screen.`);
      } else if (off.length) {
        warnings.push(`highlight: not on this map: ${off.join(', ')}. Add them to "include" or pick another "flow".`);
      }
    }

    if (!this.embedded) {
      if (!this.panel) {
        this.panel = vscode.window.createWebviewPanel(
          'cursorWalkthrough.map',
          'Architecture Map',
          { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
          { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
        );
        this.panel.webview.html = webviewHtml(this.panel.webview, 'Architecture Map', MAP_CSS, MAP_BODY, MAP_SCRIPT);
        this.panel.onDidDispose(
          () => {
            // Closing the map mid-tour sends no tourEnd.
            this.panel = undefined;
            this.endTour();
          },
          null,
          this.subs,
        );
        this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.subs);
      } else {
        this.panel.reveal(undefined, true);
      }
    }
    this.post();
    this.onUpdate?.(this.scopedView(this.highlight[0] ?? this.flowStart ?? undefined));
    return this.describeMap(g, compact, unknown, warnings);
  }

  /** The map as text for the assistant: only what is on screen, and in compact mode only names. */
  private describeMap(g: ArchGraph, compact: boolean, unknown: string[], warnings: string[]) {
    const view = (this.flowStart && g.flows.find((f) => f.start === this.flowStart)) || undefined;
    const pos = new Map((view ? view.nodes : g.nodes).map((n) => [n.id, n]));
    const nodes = g.nodes.filter((n) => pos.has(n.id)).sort((a, b) => pos.get(a.id)!.y - pos.get(b.id)!.y || pos.get(a.id)!.x - pos.get(b.id)!.x);
    const edges: ModuleEdge[] = view ? view.edges : g.edges;
    // File cards are named by path so the assistant can pass them back unambiguously.
    const name = (id: string) => (g.level === 'files' ? id : (g.nodes.find((n) => n.id === id)?.label ?? id));
    const arrow = (e: ModuleEdge) => `${name(e.from)} → ${name(e.to)}${e.cycle ? ' [cycle]' : ''}${e.via ? ` [via ${e.via.join(' → ')}]` : ''}`;
    const scope = this.scope.include?.length
      ? `${Object.keys(g.moduleOf).length} chosen files (include)`
      : `${Object.keys(g.moduleOf).length} source files${this.excluded ? `, ${this.excluded} left out by exclude${this.scope.exclude === DEFAULT_EXCLUDE ? ' (tests, by default)' : ''}` : ''}`;
    const flowLabel = this.flowStart
      ? `${name(this.flowStart)}${view?.maxDepth ? ` (max_depth ${view.maxDepth})` : ''}`
      : this.scope.include?.length ? 'all chosen files' : 'whole map';
    const base = {
      flow: flowLabel,
      scope,
      highlighted: this.highlight.map(name),
      unknown: unknown.length ? unknown : undefined,
      warnings: warnings.length ? warnings : undefined,
    };
    if (compact) {
      return {
        ...base,
        level: g.level,
        cards: nodes.map((n) => name(n.id)),
        arrows: edges.slice(0, 60).map(arrow),
      };
    }

    const fileCard = (id: string) => g.level === 'files' || g.moduleOf[id] === id;
    // A folder's own description is its package docstring (folder/__init__.py), if it has one.
    const about = (id: string) => this.notes[id] ?? this.outlines[fileCard(id) ? id : `${id}/__init__.py`]?.doc;
    // What "from" calls in "to", as the map labels it: "buildGraph() → ArchGraph", "class Actions", "type Params".
    const calls = (from: string, to: string) => {
      const names = new Set<string>();
      for (const [file, takes] of Object.entries(this.flow)) {
        if (g.moduleOf[file] !== from) continue;
        for (const [target, list] of Object.entries(takes)) if (g.moduleOf[target] === to) list.forEach((x) => names.add(x));
      }
      const defs = (g.nodes.find((n) => n.id === to)?.files ?? []).flatMap((f) => this.outlines[f]?.symbols ?? []);
      return [...names].map((x) => {
        const d = defs.find((s) => s.name === x && s.kind !== 'method') ?? defs.find((s) => s.name === x);
        if (d?.kind === 'function' || d?.kind === 'method') return `${x}()${d.returns ? ` → ${d.returns}` : ''}`;
        return d?.kind === 'class' || d?.kind === 'type' ? `${d.kind} ${x}` : x;
      });
    };
    // START: nothing on screen calls it and it calls others. END: called, calls nothing. Cycle arrows do not count.
    const role = (id: string) => {
      const ins = edges.some((e) => e.to === id && !e.cycle), outs = edges.some((e) => e.from === id && !e.cycle);
      return outs && !ins ? ' [START]' : ins && !outs ? ' [END]' : '';
    };
    const shownFiles = new Set(nodes.flatMap((n) => n.files));
    // Functions other cards use but nobody has described: the assistant should write these.
    const undescribed = Object.entries(this.users)
      .filter(([file]) => shownFiles.has(file))
      .flatMap(([file, byName]) =>
        (this.outlines[file]?.symbols ?? [])
          .filter((x) => (x.kind === 'function' || x.kind === 'class') && !x.doc && !this.notes[`${file}#${x.name}`])
          .map((x) => ({ key: `${file}#${x.name}`, users: (byName[x.name] ?? []).filter((u) => g.moduleOf[u] !== g.moduleOf[file]).length })),
      )
      .filter((x) => x.users > 0)
      .sort((a, b) => b.users - a.users)
      .slice(0, 30)
      .map((x) => x.key);
    const starts = g.flows.filter((f) => f.edges.length);
    return {
      root: g.root || '(workspace)',
      level: g.level,
      depth: g.depth,
      ...base,
      starting_points: starts.slice(0, STARTS_MAX).map((f) => `${name(f.start)} (${f.nodes.length} cards)`),
      more_starting_points: starts.length > STARTS_MAX ? starts.length - STARTS_MAX : undefined,
      cards: nodes.map((n) => {
        const users = edges.filter((e) => e.to === n.id).length;
        const size = g.level === 'files' ? `${this.outlines[n.id]?.symbols.length ?? 0} definitions` : `${n.files.length} files, entry ${n.entry}`;
        const text = about(n.id);
        return `${name(n.id)}${role(n.id)} (${size}${users ? `, used by ${users}` : ''})${text ? `: ${text}` : ''}`;
      }),
      dependencies: [...edges]
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 60)
        // Written the way the map's arrows point: from the caller to the card it calls.
        .map((e) => {
          const list = calls(e.from, e.to);
          const what = list.length ? `: ${list.slice(0, 6).join(', ')}${list.length > 6 ? ` +${list.length - 6} more` : ''}` : '';
          return `${arrow(e)}${what}`;
        }),
      without_description: nodes.filter((n) => !about(n.id)).map((n) => name(n.id)).slice(0, 40),
      functions_without_description: undescribed.length ? undescribed : undefined,
      current_card: this.currentModule() ? name(this.currentModule()!) : undefined,
      hint: 'cards and dependencies list only what is on screen. To show just the files a change touches, pass "include" (paths or globs) and "flow" (the card to put on top); "max_depth" limits how far a flow follows imports; "functions" ({"path": ["fn"]}) picks what a card lists and the tour spotlights; "compact": true returns names only. Arrows point from caller to callee, labelled with the calls. Write "notes" for without_description and functions_without_description, and "highlight" a path in narration order.',
    };
  }

  /** A file on the map as a workspace URI (undefined if it is not on the map). */
  private uriOf(rel: string | undefined): vscode.Uri | undefined {
    if (!rel || !this.graph || !Object.prototype.hasOwnProperty.call(this.graph.moduleOf, rel)) return undefined;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const multi = folders.length > 1;
    const folder = multi ? folders.find((f) => rel.startsWith(f.name + '/')) : folders[0];
    if (!folder) return undefined;
    return vscode.Uri.joinPath(folder.uri, multi ? rel.slice(folder.name.length + 1) : rel);
  }

  /**
   * Open the card's file in the code column and spotlight the key functions the caption lists: the
   * first in full, with the step's plain-language bullets in a panel above it, the others as marked
   * lines. Focus stays on the map. The webview picks the file, the functions (for a folder, the file
   * holding its most-used function) and the bullets.
   */
  private async showTourStep(id: string | undefined, file: string | undefined, defs: { line: number; name?: string; note?: string }[], explain?: string[], title?: string) {
    const seq = ++this.tourSeq;
    const n = this.graph?.nodes.find((x) => x.id === id);
    const rel = file && n && this.graph?.moduleOf[file] === n.id ? file : n?.entry;
    const uri = this.uriOf(rel);
    if (!n || !rel || !uri) return;
    const doc = await vscode.workspace.openTextDocument(uri);
    if (seq !== this.tourSeq) return;
    this.touring = true;
    const [first, ...rest] = defs.filter((d) => Number.isInteger(d.line) && d.line >= 1 && d.line <= doc.lineCount);
    const note = (d: { note?: unknown }) => (typeof d.note === 'string' ? d.note : undefined);
    if (first) {
      const fn = typeof first.name === 'string' ? first.name : undefined;
      const ex = (fn && (this.examples[`${rel}#${fn}`] ?? this.examples[`${n.id}#${fn}`])) || this.examples[rel] || this.examples[n.id];
      await this.actions.showUri(uri, rel, first.line, estimateBlockEnd(doc, first.line - 1) + 1, {
        note: title ?? note(first),
        heading: explain?.length ? 'On the map' : undefined,
        explain: explain?.length ? explain : undefined,
        fallbackHeading: 'On the map',
        fallbackExplain: [`${fn ? `\`${fn}\`` : 'This code'} is the key function in ${n.label}.`],
        example: ex,
        marks: rest.map((d) => ({ line: d.line, style: 'related', note: note(d) })),
        preserveFocus: true,
      });
    } else {
      this.hl.clear();
      await this.actions.show(uri, 1, true);
    }
    // The tour ended while the file was opening: take its spotlight back off.
    if (seq !== this.tourSeq && !this.touring) return this.hl.clear();
    this.postFocus();
  }

  /** Drop a step still opening, and the tour's spotlight (the file stays open). */
  private endTour() {
    this.tourSeq++;
    if (this.touring) this.hl.clear();
    this.touring = false;
  }

  /** Rebuild after the user changed folder, card size or focus in the map; on failure the current map stays. */
  private rebuildFromUser(root: string | undefined, level: ArchGraph['level'] | undefined, scope: Scope) {
    return this.scan(root, undefined, level, scope).then(
      (b) => {
        const changed = scope.include !== this.scope.include;
        this.scope = scope;
        this.root = root;
        this.level = level;
        this.depth = undefined;
        this.commit(b, changed);
        this.post();
      },
      (e: Error) => void vscode.window.showErrorMessage(e.message),
    );
  }

  private async onMessage(m: {
    type: string;
    id?: string;
    file?: string;
    defs?: { line: number; name?: string; note?: string }[];
    explain?: unknown;
    title?: unknown;
    path?: string;
    line?: number;
    root?: string;
    level?: ArchGraph['level'];
    start?: string | null;
  }) {
    if (m.type === 'ready') return this.post();
    const g = this.graph;
    if (!g) return;
    // The map draws the picked flow itself; this only remembers it for the next map sent and for the assistant.
    if (m.type === 'pickFlow') {
      this.flowStart = g.flows.some((f) => f.start === m.start) ? m.start : null;
      return;
    }
    // Opening a folder leaves the chosen files for the whole folder; the card size keeps the focus.
    if (m.type === 'reroot') return this.rebuildFromUser(m.root || undefined, undefined, { ...this.scope, include: undefined });
    if (m.type === 'level') return this.rebuildFromUser(this.root, m.level, this.scope);
    if (m.type === 'clearFocus') {
      this.custom = undefined;
      return this.rebuildFromUser(undefined, undefined, { ...this.scope, include: undefined });
    }
    if (m.type === 'tourStep') {
      const title = typeof m.title === 'string' ? m.title.slice(0, 120) : undefined;
      return this.showTourStep(m.id, m.file, Array.isArray(m.defs) ? m.defs : [], bullets(m, 'explain'), title).catch((e: Error) => void vscode.window.showErrorMessage(e.message));
    }
    if (m.type === 'tourEnd') return this.endTour();
    const target = m.type === 'openModule' ? g.nodes.find((n) => n.id === m.id)?.entry : m.type === 'openFile' ? m.path : undefined;
    const uri = this.uriOf(target);
    if (!uri) return;
    const doc = await vscode.workspace.openTextDocument(uri);
    const at = typeof m.line === 'number' ? new vscode.Range(Math.max(0, m.line - 1), 0, Math.max(0, m.line - 1), 0) : undefined;
    const ed = await vscode.window.showTextDocument(doc, { viewColumn: codeColumn(), preview: true, selection: at });
    if (at) ed.revealRange(at, vscode.TextEditorRevealType.InCenter);
  }

  dispose(): void {
    this.panel?.dispose();
    this.subs.forEach((s) => s.dispose());
  }
}
