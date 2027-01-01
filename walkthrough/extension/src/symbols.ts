import * as vscode from 'vscode';
import { findFilesCached, inWorktree, isDenied, toRel } from './paths';

export interface SymbolHit {
  name: string;
  kind: string;
  container?: string;
  path: string;
  uri: vscode.Uri;
  /** 1-based, inclusive full extent of the symbol. */
  start: number;
  end: number;
  depth: number;
  source: 'lsp' | 'regex';
}

const FALLBACK_PATTERNS: { re: RegExp; kind: string }[] = [
  { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'Function' },
  { re: /^\s*class\s+([A-Za-z_$][\w$]*)/, kind: 'Class' },
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'Class' },
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, kind: 'Function' },
  { re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/, kind: 'Function' },
  { re: /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, kind: 'Interface' },
  { re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, kind: 'Function' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'Function' },
  { re: /^\s*(?:pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/, kind: 'Struct' },
  {
    re: /^\s*(?:(?:public|private|protected|static|async|override|readonly|final|virtual)\s+)+(?:[\w<>\[\],.?]+\s+)?([A-Za-z_$][\w$]*)\s*\(/,
    kind: 'Method',
  },
  // Indented "name(args) {" / "name(args): Type {" — class methods without modifiers (TS/JS/Java/C#).
  { re: /^\s+(?:async\s+)?\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^={;]+)?\{\s*$/, kind: 'Method' },
];

const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'with', 'super', 'new']);

/** Best-effort end line of a block that starts at `startLine` (0-based). Returns 0-based. */
export function estimateBlockEnd(doc: vscode.TextDocument, startLine: number): number {
  const max = Math.min(doc.lineCount - 1, startLine + 800);
  const first = doc.lineAt(startLine).text;
  const indentOf = (s: string) => s.length - s.trimStart().length;

  if (doc.languageId === 'python' || /:\s*(#.*)?$/.test(first)) {
    const base = indentOf(first);
    let end = startLine;
    let i = startLine + 1;
    // Skip continuation lines of a multi-line signature.
    while (i <= max && !/:\s*(#.*)?$/.test(doc.lineAt(i - 1).text) && i - startLine < 10) i++;
    for (; i <= max; i++) {
      const t = doc.lineAt(i).text;
      if (t.trim() === '') continue;
      if (indentOf(t) <= base) break;
      end = i;
    }
    return end;
  }

  let depth = 0;
  let opened = false;
  for (let i = startLine; i <= max; i++) {
    const t = doc.lineAt(i).text.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '');
    for (const ch of t) {
      if (ch === '{') {
        depth++;
        opened = true;
      } else if (ch === '}') {
        depth--;
      }
    }
    if (opened && depth <= 0) return i;
    if (!opened && i - startLine > 4) return startLine;
  }
  return opened ? max : startLine;
}

function regexOutline(doc: vscode.TextDocument): SymbolHit[] {
  const out: SymbolHit[] = [];
  for (let i = 0; i < doc.lineCount; i++) {
    const text = doc.lineAt(i).text;
    for (const { re, kind } of FALLBACK_PATTERNS) {
      const m = re.exec(text);
      if (m && !NOT_A_NAME.has(m[1])) {
        const indent = text.length - text.trimStart().length;
        out.push({
          name: m[1],
          kind,
          path: toRel(doc.uri),
          uri: doc.uri,
          start: i + 1,
          end: estimateBlockEnd(doc, i) + 1,
          depth: indent > 0 ? 1 : 0,
          source: 'regex',
        });
        break;
      }
    }
  }
  return out;
}

export async function documentSymbols(doc: vscode.TextDocument): Promise<SymbolHit[]> {
  let raw: (vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined;
  try {
    raw = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
      'vscode.executeDocumentSymbolProvider',
      doc.uri,
    );
  } catch {
    raw = undefined;
  }
  const rel = toRel(doc.uri);
  const out: SymbolHit[] = [];
  const walk = (s: vscode.DocumentSymbol, depth: number, container?: string) => {
    out.push({
      name: s.name,
      kind: vscode.SymbolKind[s.kind],
      container,
      path: rel,
      uri: doc.uri,
      start: s.range.start.line + 1,
      end: s.range.end.line + 1,
      depth,
      source: 'lsp',
    });
    for (const c of s.children ?? []) walk(c, depth + 1, s.name);
  };
  for (const s of raw ?? []) {
    if ('children' in s) walk(s, 0);
    else
      out.push({
        name: s.name,
        kind: vscode.SymbolKind[s.kind],
        container: s.containerName || undefined,
        path: rel,
        uri: doc.uri,
        start: s.location.range.start.line + 1,
        end: s.location.range.end.line + 1,
        depth: s.containerName ? 1 : 0,
        source: 'lsp',
      });
  }
  if (out.length === 0) return regexOutline(doc);
  return out.sort((a, b) => a.start - b.start);
}

function nameScore(hit: { name: string; container?: string }, query: string): number {
  const parts = query.split(/[.#:]+/).filter(Boolean);
  const want = parts[parts.length - 1] ?? query;
  const wantContainer = parts.length > 1 ? parts[parts.length - 2] : undefined;
  const name = hit.name.replace(/\(.*$/, '').trim();
  let score = 0;
  if (name === want) score = 100;
  else if (name.toLowerCase() === want.toLowerCase()) score = 90;
  else if (name.endsWith('.' + want)) score = 80;
  else if (name.toLowerCase().includes(want.toLowerCase())) score = 40;
  else return 0;
  if (wantContainer && hit.container?.toLowerCase() === wantContainer.toLowerCase()) score += 15;
  return score;
}

export const DEFINITION_KINDS = new Set(['Function', 'Method', 'Class', 'Interface', 'Struct', 'Enum', 'Constructor', 'Module', 'Namespace']);

/** Smallest definition symbol whose range inclusively contains [start, end]; ties go to deeper, then earlier. */
export function enclosingDefinition(symbols: readonly SymbolHit[], start: number, end: number): SymbolHit | undefined {
  let best: SymbolHit | undefined;
  let bestSpan = Infinity;
  for (const s of symbols) {
    if (!DEFINITION_KINDS.has(s.kind) || s.start > start || s.end < end) continue;
    const span = s.end - s.start;
    if (!best || span < bestSpan || (span === bestSpan && s.depth > best.depth)) {
      best = s;
      bestSpan = span;
    }
  }
  return best;
}

function rank(hits: SymbolHit[], query: string): SymbolHit[] {
  return hits
    .map((h) => ({ h, s: nameScore(h, query) + (DEFINITION_KINDS.has(h.kind) ? 5 : 0) }))
    .filter((x) => x.s > 5)
    .sort((a, b) => b.s - a.s || a.h.path.length - b.h.path.length)
    .map((x) => x.h);
}

/** Find where a function/class/method is defined, preferring LSP and falling back to regex search. */
export async function findSymbol(query: string, inUri?: vscode.Uri): Promise<SymbolHit[]> {
  if (inUri) {
    const doc = await vscode.workspace.openTextDocument(inUri);
    return rank(await documentSymbols(doc), query);
  }

  const name = query.split(/[.#:]+/).filter(Boolean).pop() ?? query;
  let infos: vscode.SymbolInformation[] = [];
  try {
    infos = (await vscode.commands.executeCommand<vscode.SymbolInformation[]>('vscode.executeWorkspaceSymbolProvider', name)) ?? [];
  } catch {
    infos = [];
  }
  const fromLsp: SymbolHit[] = [];
  for (const s of infos) {
    if (s.location.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(s.location.uri)) continue;
    const rel = toRel(s.location.uri);
    if (isDenied(rel) || inWorktree(rel) || /(^|\/)(node_modules|\.venv|venv|site-packages|dist|build)\//.test(rel)) continue;
    fromLsp.push({
      name: s.name,
      kind: vscode.SymbolKind[s.kind],
      container: s.containerName || undefined,
      path: rel,
      uri: s.location.uri,
      start: s.location.range.start.line + 1,
      end: s.location.range.end.line + 1,
      depth: 0,
      source: 'lsp',
    });
  }
  let ranked = rank(fromLsp, query);

  if (ranked.length === 0) {
    // Regex fallback: scan source files for definition-looking lines.
    const files = (await findFilesCached('**/*.{py,ts,tsx,js,jsx,mjs,cjs,go,rs,java,kt,cs,rb,php,swift,scala,c,cc,cpp,h,hpp}', 4000)).filter(
      (f) => !isDenied(toRel(f)),
    );
    const needle = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    const hits: SymbolHit[] = [];
    // Read 32 files at a time (this used to read up to 4000 one by one); keep file order for ranking.
    for (let i = 0; i < files.length && hits.length < 20; i += 32) {
      const found = await Promise.all(
        files.slice(i, i + 32).map(async (f) => {
          try {
            const bytes = await vscode.workspace.fs.readFile(f);
            return bytes.length <= 1_000_000 && needle.test(Buffer.from(bytes).toString('utf8')) ? f : undefined;
          } catch {
            return undefined;
          }
        }),
      );
      for (const f of found) {
        if (!f || hits.length >= 20) continue;
        const doc = await vscode.workspace.openTextDocument(f);
        hits.push(...regexOutline(doc).filter((h) => nameScore(h, query) >= 90));
      }
    }
    ranked = rank(hits, query);
  }

  // Workspace symbol ranges are sometimes just the name; widen to the full body via the document outline.
  const refined: SymbolHit[] = [];
  for (const h of ranked.slice(0, 10)) {
    if (h.source === 'lsp' && h.end - h.start < 1) {
      const doc = await vscode.workspace.openTextDocument(h.uri);
      const outline = await documentSymbols(doc);
      const match = outline.find((o) => o.start <= h.start && o.end >= h.start && nameScore(o, h.name) >= 80);
      refined.push(match ? { ...h, start: match.start, end: match.end } : { ...h, end: estimateBlockEnd(doc, h.start - 1) + 1 });
    } else refined.push(h);
  }
  return refined;
}
