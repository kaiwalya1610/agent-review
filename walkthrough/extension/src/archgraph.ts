/**
 * Module dependency graph for the architecture map: import parsing (JS/TS, Python, Go, Java/Kotlin,
 * Rust, C/C++, Ruby), import resolution, grouping files into modules and a layered layout, for the
 * whole map and for each starting point's own flow.
 * Pure (no vscode) so it is unit-tested directly.
 */
import * as path from 'path';

const P = path.posix;

export const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|go|java|kt|kts|scala|rs|c|cc|cpp|cxx|h|hh|hpp|rb|swift|cs|php)$/i;
const JS_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|vue|svelte)$/i;

export function parseImports(file: string, text: string): string[] {
  const out: string[] = [];
  const push = (re: RegExp, g = 1) => {
    for (const m of text.matchAll(re)) if (m[g]) out.push(m[g]);
  };
  if (JS_EXT.test(file)) {
    push(/\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"]+)['"]/g);
    push(/\bexport\s+(?:type\s+)?[\w*{}\s,$]+?\s+from\s+['"]([^'"]+)['"]/g);
    push(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g);
    push(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g);
  } else if (/\.py$/i.test(file)) {
    for (const m of text.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|([\w*, \t]+))/gm)) {
      out.push(m[1]);
      // "from pkg import module": each imported name may itself be a submodule.
      const names = (m[2] ?? m[3]).split(',').map((n) => n.trim().split(/\s+/)[0]).filter((n) => n && n !== '*');
      for (const n of names) out.push(m[1].endsWith('.') ? `${m[1]}${n}` : `${m[1]}.${n}`);
    }
    for (const m of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) for (const n of m[1].split(',')) out.push(n.trim().split(/\s+/)[0]);
  } else if (/\.go$/i.test(file)) {
    for (const m of text.matchAll(/\bimport\s*\(([\s\S]*?)\)/g)) for (const s of m[1].matchAll(/"([^"]+)"/g)) out.push(s[1]);
    push(/\bimport\s+(?:\w+\s+)?"([^"]+)"/g);
  } else if (/\.(java|kt|kts|scala)$/i.test(file)) {
    push(/^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.\*)?\s*;?\s*$/gm);
  } else if (/\.rs$/i.test(file)) {
    for (const m of text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm)) out.push(`mod:${m[1]}`);
    for (const m of text.matchAll(/\buse\s+crate::([\w:]+)/g)) out.push(`crate::${m[1]}`);
  } else if (/\.(c|cc|cpp|cxx|h|hh|hpp)$/i.test(file)) {
    push(/^\s*#\s*include\s+"([^"]+)"/gm);
  } else if (/\.rb$/i.test(file)) {
    push(/\brequire_relative\s+['"]([^'"]+)['"]/g);
  }
  return out;
}

export interface ResolveContext {
  files: Set<string>;
  /** tsconfig "paths": "@/*" → ["src/*"] (relative to the workspace root). */
  aliases: { prefix: string; targets: string[] }[];
  /** go.mod module path. */
  goModule?: string;
  /** basename → files, for suffix lookups. */
  byBase: Map<string, string[]>;
}

export function makeContext(files: string[], aliases: ResolveContext['aliases'] = [], goModule?: string): ResolveContext {
  const byBase = new Map<string, string[]>();
  for (const f of files) {
    const b = P.basename(f);
    byBase.set(b, [...(byBase.get(b) ?? []), f]);
  }
  return { files: new Set(files), aliases, goModule, byBase };
}

const JS_TRY = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '/index.ts', '/index.tsx', '/index.js', '/index.jsx', '/index.mjs'];

function tryJs(base: string, ctx: ResolveContext): string | undefined {
  const variants = [base, base.replace(/\.(m|c)?js$/, '')];
  for (const b of variants) for (const ext of JS_TRY) if (ctx.files.has(b + ext)) return b + ext;
  return undefined;
}

function bySuffix(suffix: string, ctx: ResolveContext): string | undefined {
  const hits = (ctx.byBase.get(P.basename(suffix)) ?? []).filter((f) => f === suffix || f.endsWith('/' + suffix));
  return hits.sort((a, b) => a.length - b.length)[0];
}

/** Resolve one import to a workspace file (or "dir:<path>" for Go packages), or undefined for external packages. */
export function resolveImport(spec: string, from: string, ctx: ResolveContext): string | undefined {
  const dir = P.dirname(from);
  if (JS_EXT.test(from)) {
    if (spec.startsWith('.')) return tryJs(P.normalize(P.join(dir, spec)), ctx);
    for (const a of ctx.aliases) {
      if (a.prefix === spec || (a.prefix.endsWith('/') && spec.startsWith(a.prefix))) {
        for (const t of a.targets) {
          const hit = tryJs(P.normalize(t + spec.slice(a.prefix.length)), ctx);
          if (hit) return hit;
        }
      }
    }
    return undefined;
  }
  if (/\.py$/i.test(from)) {
    let rel: string;
    if (spec.startsWith('.')) {
      const dots = /^\.+/.exec(spec)![0].length;
      let base = dir;
      for (let i = 1; i < dots; i++) base = P.dirname(base);
      rel = P.join(base === '.' ? '' : base, spec.slice(dots).replace(/\./g, '/'));
      for (const c of [`${rel}.py`, `${rel}/__init__.py`]) if (ctx.files.has(P.normalize(c))) return P.normalize(c);
      return undefined;
    }
    rel = spec.replace(/\./g, '/');
    return bySuffix(`${rel}.py`, ctx) ?? bySuffix(`${rel}/__init__.py`, ctx);
  }
  if (/\.go$/i.test(from)) {
    if (ctx.goModule && (spec === ctx.goModule || spec.startsWith(ctx.goModule + '/'))) {
      const d = spec.slice(ctx.goModule.length + 1);
      return `dir:${d || '.'}`;
    }
    return undefined;
  }
  if (/\.(java|kt|kts|scala)$/i.test(from)) {
    const rel = spec.replace(/\./g, '/');
    return bySuffix(`${rel}.java`, ctx) ?? bySuffix(`${rel}.kt`, ctx) ?? bySuffix(`${rel}.scala`, ctx);
  }
  if (/\.rs$/i.test(from)) {
    if (spec.startsWith('mod:')) {
      const name = spec.slice(4);
      const stem = P.basename(from, '.rs');
      const base = ['main', 'lib', 'mod'].includes(stem) ? dir : P.join(dir, stem);
      for (const c of [`${base}/${name}.rs`, `${base}/${name}/mod.rs`]) if (ctx.files.has(P.normalize(c))) return P.normalize(c);
      return undefined;
    }
    const segs = spec.slice('crate::'.length).split('::');
    for (let k = segs.length; k >= 1; k--) {
      const rel = segs.slice(0, k).join('/');
      const hit = bySuffix(`src/${rel}.rs`, ctx) ?? bySuffix(`src/${rel}/mod.rs`, ctx);
      if (hit) return hit;
    }
    return undefined;
  }
  if (/\.(c|cc|cpp|cxx|h|hh|hpp)$/i.test(from)) {
    const local = P.normalize(P.join(dir, spec));
    return ctx.files.has(local) ? local : bySuffix(spec, ctx);
  }
  if (/\.rb$/i.test(from)) {
    const local = P.normalize(P.join(dir, spec.endsWith('.rb') ? spec : `${spec}.rb`));
    return ctx.files.has(local) ? local : undefined;
  }
  return undefined;
}

/** Most names kept per (file, imported file) pair: the map resends them on every refresh. */
const FLOW_NAMES_MAX = 30;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * What a file takes from each workspace file it imports, keyed by that file: the names it imports
 * ("from db.queries import get_user" gives get_user), or for a module imported whole ("import x.y",
 * "import * as ns", "from pkg import module") the attributes it uses ("ns.save(" gives save).
 * "*" stands for a wildcard import or re-export. JS/TS and Python; other languages give nothing.
 */
export function importFlow(file: string, text: string, ctx: ResolveContext): Record<string, string[]> {
  const out = new Map<string, Set<string>>();
  // Resolve first, so external imports (json, vscode) never pay for an attribute scan.
  const add = (spec: string, names: () => string[]) => {
    const target = resolveImport(spec, file, ctx);
    if (!target || target.startsWith('dir:') || target === file) return;
    const set = out.get(target) ?? new Set<string>();
    for (const n of names()) set.add(n);
    out.set(target, set);
  };
  // "alias.name" where alias is not itself an attribute (self.db.x is not a use of module db).
  const attrs = (alias: string) => [...text.matchAll(new RegExp(`(?<![\\w.$])${escapeRe(alias)}\\.([A-Za-z_$][\\w$]*)`, 'g'))].map((m) => m[1]);

  if (JS_EXT.test(file)) {
    for (const m of text.matchAll(/\b(import|export)\s+(?:type\s+)?([\w*{}\s,$]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const [, verb, clause, spec] = m;
      add(spec, () => {
        const names: string[] = [];
        const braces = /\{([^}]*)\}/.exec(clause);
        if (braces) for (const part of braces[1].split(',')) names.push(part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]);
        const ns = /\*\s*as\s+([\w$]+)/.exec(clause);
        if (ns) names.push(...attrs(ns[1]));
        else if (/^\s*\*\s*$/.test(clause)) names.push('*');
        // Default import: the local name usually matches the exported one.
        const def = verb === 'import' ? /^\s*([\w$]+)\s*(?:,|$)/.exec(clause) : null;
        if (def) names.push(def[1]);
        return names.filter(Boolean);
      });
    }
    for (const m of text.matchAll(/\b(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const lhs = m[1];
      add(m[2], () => (lhs.startsWith('{') ? lhs.slice(1, -1).split(',').map((p) => p.trim().split(/\s*:\s*/)[0]).filter(Boolean) : attrs(lhs)));
    }
  } else if (/\.py$/i.test(file)) {
    for (const m of text.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|([\w*, \t]+))/gm)) {
      const base = m[1];
      const named: string[] = [];
      for (const part of (m[2] ?? m[3]).replace(/#.*$/gm, '').split(',')) {
        const [name, as, alias] = part.trim().split(/\s+/);
        if (!name) continue;
        const sub = base.endsWith('.') ? `${base}${name}` : `${base}.${name}`;
        const subFile = name === '*' ? undefined : resolveImport(sub, file, ctx);
        // "from pkg import module": a submodule, so what the file uses is module.attr.
        if (subFile && subFile !== resolveImport(base, file, ctx)) add(sub, () => attrs(as === 'as' && alias ? alias : name));
        else named.push(name);
      }
      add(base, () => named);
    }
    for (const m of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm)) {
      for (const part of m[1].split(',')) {
        const [mod, as, alias] = part.trim().split(/\s+/);
        if (mod) add(mod, () => attrs(as === 'as' && alias ? alias : mod));
      }
    }
  }
  const result: Record<string, string[]> = {};
  for (const [target, names] of out) result[target] = [...names].slice(0, FLOW_NAMES_MAX);
  return result;
}

/**
 * Who uses each name a file defines: file → name → importing files, from importFlow results. A name
 * an __init__.py re-exports also counts as used wherever the package's importers use it.
 */
export function symbolUsers(flow: Record<string, Record<string, string[]>>): Record<string, Record<string, string[]>> {
  const users = new Map<string, Map<string, Set<string>>>();
  const add = (file: string, name: string, user: string) => {
    const byName = users.get(file) ?? new Map<string, Set<string>>();
    byName.set(name, (byName.get(name) ?? new Set<string>()).add(user));
    users.set(file, byName);
  };
  for (const [user, targets] of Object.entries(flow)) for (const [file, names] of Object.entries(targets)) for (const n of names) add(file, n, user);
  for (const [pkg, targets] of Object.entries(flow)) {
    if (P.basename(pkg) !== '__init__.py') continue;
    for (const [file, names] of Object.entries(targets)) for (const n of names) for (const u of users.get(pkg)?.get(n) ?? []) if (u !== file) add(file, n, u);
  }
  const out: Record<string, Record<string, string[]>> = {};
  for (const [file, byName] of users) out[file] = Object.fromEntries([...byName].map(([n, s]) => [n, [...s]]));
  return out;
}

// ---- outline: what each file defines ---------------------------------------------------------

export interface OutlineSymbol {
  name: string;
  kind: 'function' | 'class' | 'method' | 'type';
  /** Class a method belongs to. */
  container?: string;
  /** 1-based. */
  line: number;
  /** The definition line, trimmed, e.g. "export function buildGraph(files: string[], …". */
  signature: string;
  /** Declared return type of a function or method ("ArchGraph", "Promise<void>"), when the code states one. */
  returns?: string;
  /** First sentence of its doc comment. */
  doc?: string;
}

export interface FileOutline {
  /** What the file is for: its header comment, else the doc of its first documented export. */
  doc?: string;
  symbols: OutlineSymbol[];
}

const MAX_SYMBOLS = 40;

const DEFS: { re: RegExp; kind: OutlineSymbol['kind'] }[] = [
  { re: /^(?:export\s+)?(?:default\s+)?(?:(?:public|abstract|final|sealed|data|open)\s+)*class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
  { re: /^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/, kind: 'function' },
  { re: /^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, kind: 'type' },
  { re: /^(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait)\s+([A-Za-z_]\w*)/, kind: 'type' },
];
// One indent level inside a class: "  async build(root?: string): Promise<X> {", "    public void save(User u) {".
const METHOD =
  /^(?: {2}| {4}|\t)(?:(?:public|private|protected|static|async|override|abstract|final|synchronized|get|set)\s+)*(?:[\w$<>[\],.?]+\s+)?\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(.*\)\s*(?::\s*[^={;]+)?(?:throws [\w., ]+)?\s*\{\s*$/;
const PY_METHOD = /^(?: {4}|\t)(?:async\s+)?def\s+([A-Za-z_]\w*)/;
const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'with', 'super', 'new', 'constructor']);
const DOCSTRING = /^\s*[rbuRBU]?("""|''')([\s\S]*?)\1/;

/** First sentence of a comment, without comment markers or @tags. */
function sentence(lines: string[]): string | undefined {
  const text = lines
    .map((l) => l.trim().replace(/^(\/\*\*?|\*\/|\*|\/\/\/?|#+|"""|''')\s?/, '').replace(/(\*\/|"""|''')$/, '').trim())
    // Banner lines ("# ------- windows") are section dividers, not descriptions.
    .filter((l) => !l.startsWith('@') && !/[-=*_~#+]{4,}/.test(l))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || /^(copyright|\(c\)|©|spdx-license|licensed under)/i.test(text)) return undefined;
  const s = /^(.+?[.!?])(?=\s+[A-Z(`"']|$)/.exec(text)?.[1] ?? text;
  return s.length > 220 ? s.slice(0, 219) + '…' : s;
}

/** The comment right above line i (decorators skipped): a block comment or a run of line comments. */
function docAbove(lines: string[], i: number, lineComment: RegExp): string | undefined {
  let j = i - 1;
  while (j >= 0 && /^\s*@/.test(lines[j])) j--;
  if (j < 0) return undefined;
  if (/\*\/\s*$/.test(lines[j])) {
    let k = j;
    while (k > 0 && !lines[k].includes('/*')) k--;
    return sentence(lines.slice(k, j + 1));
  }
  let k = j;
  while (k >= 0 && lineComment.test(lines[k])) k--;
  return k < j ? sentence(lines.slice(k + 1, j + 1)) : undefined;
}

/** Python: the docstring under a def/class whose signature starts at line i. */
function docstring(lines: string[], i: number): string | undefined {
  let j = i;
  while (j < i + 8 && j < lines.length - 1 && !/:\s*(#.*)?$/.test(lines[j])) j++;
  const m = DOCSTRING.exec(lines.slice(j + 1, j + 12).join('\n'));
  return m ? sentence(m[2].split('\n')) : undefined;
}

/** The comment (or Python docstring) at the very top of a file. */
function fileHeader(lines: string[], py: boolean, lineComment: RegExp): string | undefined {
  let i = 0;
  while (i < lines.length && /^\s*$|^#!|^['"]use (strict|client|server)['"]/.test(lines[i])) i++;
  const m = py ? DOCSTRING.exec(lines.slice(i, i + 30).join('\n')) : null;
  if (m) return sentence(m[2].split('\n'));
  let k = i;
  if (/^\s*\/\*/.test(lines[i] ?? '')) {
    while (k < lines.length - 1 && !lines[k].includes('*/')) k++;
    return sentence(lines.slice(i, k + 1));
  }
  while (k < lines.length && lineComment.test(lines[k])) k++;
  return k > i ? sentence(lines.slice(i, k)) : undefined;
}

/**
 * The return type written after the parameter list of the definition at line i, which may span lines:
 * "): T {" (TS, Kotlin, Scala), "-> T:" (Python), "-> T {" (Rust, Swift), ") T {" (Go). Undefined when
 * the code states none.
 */
function returnType(lines: string[], i: number, name: string, file: string): string | undefined {
  const text = lines.slice(i, i + 12).join('\n');
  const at = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w$])`).exec(text);
  let j = text.indexOf('(', at ? at.index + name.length : 0);
  if (j < 0) return undefined;
  for (let depth = 0; j < text.length; j++) {
    if (text[j] === '(') depth++;
    else if (text[j] === ')' && --depth === 0) break;
  }
  const rest = text.slice(j + 1).split('\n')[0];
  const go = /\.go$/i.test(file);
  const lead = (/\.(py|rs|swift)$/i.test(file) ? /^\s*->\s*/ : go ? /^\s*/ : /^\s*:\s*/).exec(rest);
  if (!lead) return undefined;
  // The type runs to the body ("{", "=>", Python's ":") at bracket depth 0. A "{" before any type text
  // is a TS object type, not the body.
  let k = lead[0].length;
  for (let depth = 0; k < rest.length; k++) {
    const c = rest[k];
    if (c === '=' && rest[k + 1] === '>') {
      // "(y: string) => number" is a function type; any other "=>" starts an arrow function's body.
      if (depth === 0 && !/^\(.*\)$/.test(rest.slice(lead[0].length, k).trim())) break;
      k++;
    } else if (c === '{' && depth === 0 && (go || rest.slice(lead[0].length, k).trim())) break;
    else if ('<([{'.includes(c)) depth++;
    else if ('>)]}'.includes(c)) depth--;
    else if (depth === 0 && (c === ':' || c === ';' || c === '=')) break;
  }
  const t = rest.slice(lead[0].length, k).trim().replace(/\s+where\b.*$/, '');
  return t ? (t.length > 80 ? t.slice(0, 79) + '…' : t) : undefined;
}

/** Top-level functions, classes (with their methods) and types of one file, each with its doc comment. */
export function outline(file: string, text: string): FileOutline {
  const lines = text.split(/\r?\n/);
  const py = /\.py$/i.test(file);
  const lineComment = /\.(py|rb)$/i.test(file) ? /^\s*#/ : /^\s*\/\//;
  const symbols: OutlineSymbol[] = [];
  let cls: string | undefined;
  // Inside a multi-line template string (embedded HTML/CSS/JS), "function x" is text, not a definition.
  let inTemplate = false;
  for (let i = 0; i < lines.length && symbols.length < MAX_SYMBOLS; i++) {
    const line = lines[i];
    if (inTemplate) {
      if (line.includes('`')) inTemplate = false;
      continue;
    }
    if (JS_EXT.test(file) && /=\s*`[^`]*$/.test(line)) inTemplate = true;
    // Code at column 0 (including a class's closing "}") ends the current class.
    if (/^[^\s#@/*]/.test(line)) cls = undefined;
    let name: string | undefined;
    let kind: OutlineSymbol['kind'] = 'method';
    for (const d of DEFS) {
      const m = d.re.exec(line);
      if (m) {
        name = m[1];
        kind = d.kind;
        break;
      }
    }
    if (!name && cls) name = (py ? PY_METHOD : METHOD).exec(line)?.[1];
    if (!name || NOT_A_NAME.has(name)) continue;
    let signature = line.trim().replace(/\s*[{:]\s*$/, '');
    if (/[(,]$/.test(signature)) signature += ' …';
    symbols.push({
      name,
      kind,
      container: kind === 'method' ? cls : undefined,
      line: i + 1,
      signature: signature.length > 140 ? signature.slice(0, 139) + '…' : signature,
      returns: kind === 'function' || kind === 'method' ? returnType(lines, i, name, file) : undefined,
      doc: (py ? docstring(lines, i) : undefined) ?? docAbove(lines, i, lineComment),
    });
    if (kind === 'class') cls = name;
  }
  const doc = fileHeader(lines, py, lineComment) ?? symbols.find((s) => s.doc && /^export\b/.test(s.signature))?.doc;
  return { doc, symbols };
}

// ---- scope: which files the map is drawn from ------------------------------------------------

/** Left out by default: test files would otherwise count as callers and hide real entry points. */
export const DEFAULT_EXCLUDE = [
  '**/test_*.py',
  '**/*_test.py',
  '**/conftest.py',
  '**/tests/**',
  '**/test/**',
  '**/__tests__/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*_test.go',
  '**/*Test.java',
  '**/*Test.kt',
];

const GLOB_CHARS = /[*?[\]{}]/;

/** "**\/" matches zero or more folders, "**" anything, "*" and "?" stay inside one path segment. */
export function globRe(glob: string): RegExp {
  const g = glob.trim().replace(/^\.?\//, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') {
        re += '(?:.*/)?';
        i += 2;
      } else {
        re += '.*';
        i += 1;
      }
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

/** A plain path (no wildcards) names a file exactly or by a path suffix ("cadence.py", "lib/cadence.py"). */
function plainHits(name: string, files: string[]): string[] {
  const n = name.trim().replace(/^\.?\//, '').replace(/\/$/, '');
  if (files.includes(n)) return [n];
  // A folder name means every file under it.
  const under = files.filter((f) => f.startsWith(n + '/'));
  if (under.length) return under;
  return files.filter((f) => f.endsWith('/' + n));
}

export interface ScopeMatch {
  files: string[];
  /** Patterns that matched no file. */
  unknown: string[];
  /** Plain names that matched more than one file: name → candidates. All of them are kept. */
  ambiguous: Record<string, string[]>;
}

/** The files a list of paths and globs names. */
export function matchPaths(patterns: string[], files: string[]): ScopeMatch {
  const out = new Set<string>();
  const unknown: string[] = [];
  const ambiguous: Record<string, string[]> = {};
  for (const p of patterns) {
    const hits = GLOB_CHARS.test(p) ? files.filter((f) => globRe(p).test(f)) : plainHits(p, files);
    if (!hits.length) unknown.push(p);
    else if (!GLOB_CHARS.test(p) && hits.length > 1 && !hits.every((h) => h.startsWith(p.replace(/\/$/, '') + '/'))) ambiguous[p] = hits;
    hits.forEach((h) => out.add(h));
  }
  return { files: [...out].sort(), unknown, ambiguous };
}

/**
 * The files the map is drawn from: with include, exactly those files (exclude does not apply to files
 * named explicitly); otherwise every file except the excluded ones.
 */
export function scopeFiles(files: string[], include: string[] | undefined, exclude: string[]): ScopeMatch {
  if (include?.length) return matchPaths(include, files);
  const res = exclude.map(globRe);
  return { files: files.filter((f) => !res.some((r) => r.test(f))), unknown: [], ambiguous: {} };
}

/**
 * A card named by its exact id/path or a unique path suffix, never a fuzzy match: the assistant must
 * get the card it asked for or an error listing the candidates.
 */
export function resolveCard(graph: ArchGraph, name: string): { id?: string; candidates: string[]; ambiguous?: boolean } {
  const n = name.trim().replace(/^\.?\/|\/$/g, '');
  const lower = n.toLowerCase();
  const exact = graph.nodes.find((x) => x.id === n) ?? graph.nodes.find((x) => x.id.toLowerCase() === lower);
  if (exact) return { id: exact.id, candidates: [] };
  const suffix = graph.nodes.filter((x) => x.id.toLowerCase().endsWith('/' + lower) || x.label.toLowerCase() === lower);
  if (suffix.length === 1) return { id: suffix[0].id, candidates: [] };
  if (suffix.length > 1) return { candidates: suffix.map((x) => x.id), ambiguous: true };
  // Nothing matches: suggest cards that share the name's stem.
  const stem = P.basename(lower).replace(/\.\w+$/, '');
  const words = stem.split(/[_\-.]+/).filter((w) => w.length > 2);
  const scored = graph.nodes
    .map((x) => ({ id: x.id, score: words.filter((w) => x.id.toLowerCase().includes(w)).length + (stem && x.id.toLowerCase().includes(stem) ? 3 : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.id.length - b.id.length);
  return { candidates: scored.slice(0, 6).map((x) => x.id) };
}

// ---- modules --------------------------------------------------------------------------------

/** Card size on the map; the webview draws cards at exactly this size. */
export const NODE_W = 264;
export const NODE_H = 184;
/** Up to this many source files, every file is its own card (a real flowchart); above it, folders are. */
export const FILE_LEVEL_MAX = 60;
/** Wide layers wrap after this many cards, so a side panel shows the map at a readable zoom. */
const ROW_MAX = 3;
/** One flow is small, so its layers wrap later: a script calling five files keeps them on one row. */
const FLOW_ROW_MAX = 6;

export interface ModuleNode {
  id: string;
  label: string;
  files: string[];
  entry: string;
  /** Folder it belongs to (its colour on the map). */
  group: string;
  layer: number;
  order: number;
  x: number;
  y: number;
  /** Outgoing/incoming import counts. */
  out: number;
  in: number;
}

export interface ModuleEdge {
  from: string;
  to: string;
  weight: number;
  /** Part of a dependency cycle (drawn dashed, upward). */
  cycle: boolean;
  /**
   * An indirect link (only with buildGraph's "indirect"): "from" reaches "to" only through these files,
   * which are not on the map. Drawn dotted, labelled "via …".
   */
  via?: string[];
  /**
   * Route as flat x,y pairs from the bottom of "from" to the top of "to". Two points between
   * neighbouring rows (drawn as a curve); otherwise a right-angled route through a lane beside the
   * cards, so no arrow crosses a card.
   */
  points: number[];
}

export interface ArchGraph {
  root: string;
  depth: number;
  /** "files": one card per file. "folders": one card per folder (big projects). */
  level: 'files' | 'folders';
  nodes: ModuleNode[];
  edges: ModuleEdge[];
  width: number;
  height: number;
  /** Module id for every file in the graph. */
  moduleOf: Record<string, string>;
  /** One flow per START card (sorted by id), then one per card with no arrows at all. */
  flows: Flow[];
}

/**
 * One starting point and every card it reaches, laid out on their own with the start on top. A card
 * reached two ways is drawn once, with an arrow from each caller.
 */
export interface Flow {
  start: string;
  /** Imports followed from the start, when limited (max_depth). */
  maxDepth?: number;
  /** Made on request for a card that is not a START card (or with a depth limit). */
  custom?: boolean;
  /** Where each card sits in this flow (the rest of the card is in ArchGraph.nodes). */
  nodes: { id: string; x: number; y: number }[];
  /** Routed for this flow; cycle flags are worked out from the start. */
  edges: ModuleEdge[];
  width: number;
  height: number;
}

function commonDir(files: string[]): string {
  if (files.length === 0) return '';
  let parts = P.dirname(files[0]).split('/');
  for (const f of files) {
    const d = P.dirname(f).split('/');
    let i = 0;
    while (i < parts.length && i < d.length && parts[i] === d[i]) i++;
    parts = parts.slice(0, i);
  }
  return parts.filter((x) => x && x !== '.').join('/');
}

export function moduleId(file: string, root: string, depth: number): string {
  const rel = root ? file.slice(root.length + 1) : file;
  const dirs = P.dirname(rel) === '.' ? [] : P.dirname(rel).split('/');
  const take = dirs.slice(0, depth);
  return [root, ...take].filter(Boolean).join('/') || '.';
}

/** Pick a directory depth that gives a readable number of boxes (ideally 5–18). */
export function chooseDepth(files: string[], root: string): number {
  let best = 1;
  let prev = -1;
  for (let d = 1; d <= 5; d++) {
    const n = new Set(files.map((f) => moduleId(f, root, d))).size;
    if (n > 24 || n === prev) break;
    best = d;
    prev = n;
    if (n >= 6) break;
  }
  return best;
}

const ENTRY = /^(index|main|__init__|mod|lib|app|server|cli|manage)\.\w+$/i;

export function buildGraph(
  files: string[],
  imports: Map<string, string[]>,
  opts: {
    root?: string;
    depth?: number;
    level?: 'files' | 'folders';
    /** Also link cards that reach each other only through files left off the map (dotted "via" arrows). */
    indirect?: boolean;
  } = {},
): ArchGraph {
  const code = files.filter((f) => CODE_EXT.test(f));
  const root = opts.root?.replace(/^\.?\/|\/$/g, '') ?? commonDir(code);
  const scoped = root ? code.filter((f) => f.startsWith(root + '/')) : code;
  const depth = opts.depth ?? chooseDepth(scoped, root);
  // Folder boxes hide every import between files of the same folder, so small projects get one card per file.
  const level = opts.level ?? (opts.depth === undefined && scoped.length <= FILE_LEVEL_MAX ? 'files' : 'folders');

  // A few loose files at the top (index.ts, types.ts) get a box each: lumping the entry point together
  // with shared types would invent a cycle (index → routes → … → types).
  const atTop = (f: string) => P.dirname(f) === (root || '.');
  const splitTop = scoped.filter(atTop).length <= 8;
  const moduleOf: Record<string, string> = {};
  const groupOf = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const f of scoped) {
    const folder = moduleId(f, root, depth);
    const id = level === 'files' || (splitTop && atTop(f)) ? f : folder;
    moduleOf[f] = id;
    groupOf.set(id, folder);
    members.set(id, [...(members.get(id) ?? []), f]);
  }

  const weights = new Map<string, number>();
  const incomingByFile = new Map<string, number>();
  for (const [from, targets] of imports) {
    const a = moduleOf[from];
    if (!a) continue;
    for (const t of targets) {
      const tFiles = t.startsWith('dir:') ? scoped.filter((f) => P.dirname(f) === t.slice(4)) : [t];
      for (const tf of tFiles.slice(0, 1)) {
        incomingByFile.set(tf, (incomingByFile.get(tf) ?? 0) + 1);
        const b = moduleOf[tf];
        if (!b || a === b) continue;
        const k = `${a}\u0000${b}`;
        weights.set(k, (weights.get(k) ?? 0) + 1);
      }
    }
  }

  const ids = [...members.keys()].sort();
  const edges: ModuleEdge[] = [...weights.entries()].map(([k, w]) => {
    const [from, to] = k.split('\u0000');
    return { from, to, weight: w, cycle: false, points: [] };
  });
  if (opts.indirect) edges.push(...indirectEdges(scoped, imports, moduleOf, weights));
  const nodes: ModuleNode[] = ids.map((id) => {
    const fs = members.get(id)!.sort();
    const entry =
      fs.find((f) => ENTRY.test(P.basename(f))) ??
      [...fs].sort((a, b) => (incomingByFile.get(b) ?? 0) - (incomingByFile.get(a) ?? 0))[0];
    const label =
      level === 'files' ? P.basename(id) : id === '.' ? '(root)' : root && id === root ? `${P.basename(root)} (top)` : root ? id.slice(root.length + 1) : id;
    return {
      id,
      label,
      files: fs,
      entry,
      group: groupOf.get(id)!,
      layer: 0,
      order: 0,
      x: 0,
      y: 0,
      out: edges.filter((e) => e.from === id).reduce((s, e) => s + e.weight, 0),
      in: edges.filter((e) => e.to === id).reduce((s, e) => s + e.weight, 0),
    };
  });
  const size = arrange(nodes, edges, ROW_MAX);
  return { root, depth, level, nodes, edges, ...size, moduleOf, flows: flowsOf(nodes, edges) };
}

/** Hops followed through files that are off the map when looking for indirect links. */
const VIA_HOPS = 3;

/**
 * For each card, the cards it reaches only through files that are off the map (shortest route, up to
 * VIA_HOPS files in between), where no direct arrow exists. Go folder imports are not followed.
 */
function indirectEdges(scoped: string[], imports: Map<string, string[]>, moduleOf: Record<string, string>, direct: Map<string, number>): ModuleEdge[] {
  const found = new Map<string, string[]>();
  for (const start of scoped) {
    const a = moduleOf[start];
    // Breadth-first through off-map files only; stop at the first on-map file on each route.
    const seen = new Set<string>([start]);
    let frontier: { file: string; via: string[] }[] = (imports.get(start) ?? []).filter((t) => !t.startsWith('dir:') && !moduleOf[t]).map((t) => ({ file: t, via: [t] }));
    frontier.forEach((x) => seen.add(x.file));
    for (let hop = 0; hop < VIA_HOPS && frontier.length; hop++) {
      const next: typeof frontier = [];
      for (const { file, via } of frontier) {
        for (const t of imports.get(file) ?? []) {
          if (t.startsWith('dir:') || seen.has(t)) continue;
          seen.add(t);
          const b = moduleOf[t];
          if (b) {
            const k = `${a}\u0000${b}`;
            if (b !== a && !direct.has(k) && !found.has(k)) found.set(k, via);
          } else next.push({ file: t, via: [...via, t] });
        }
      }
      frontier = next;
    }
  }
  return [...found].map(([k, via]) => {
    const [from, to] = k.split('\u0000');
    return { from, to, weight: 1, cycle: false, via, points: [] };
  });
}

/**
 * Lay the cards out top-down: break cycles (visiting cards in the order given), put each card one layer
 * below its lowest caller, order layers to cut crossings, wrap layers wider than rowMax, route the arrows.
 * Sets each card's layer, order, x and y, sorts the cards into reading order and returns the map's size.
 */
function arrange(nodes: ModuleNode[], edges: ModuleEdge[], rowMax: number) {
  const ids = nodes.map((n) => n.id);
  // Break cycles with a DFS so the rest can be layered: importers on top, foundations at the bottom.
  const adj = new Map<string, ModuleEdge[]>();
  for (const e of edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e]);
  const state = new Map<string, 0 | 1 | 2>();
  const visit = (v: string) => {
    state.set(v, 1);
    for (const e of adj.get(v) ?? []) {
      const s = state.get(e.to) ?? 0;
      if (s === 1) e.cycle = true;
      else if (s === 0) visit(e.to);
    }
    state.set(v, 2);
  };
  for (const id of ids) if (!state.get(id)) visit(id);

  const dag = edges.filter((e) => !e.cycle);
  const layer = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let changed = false;
    for (const e of dag) {
      const want = layer.get(e.from)! + 1;
      if (layer.get(e.to)! < want) {
        layer.set(e.to, want);
        changed = true;
      }
    }
    if (!changed) break;
  }
  // Files that import nothing and that nothing imports (scripts, standalone tests) get their own bottom row
  // instead of crowding the top one.
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  if (linked.size) {
    const bottom = Math.max(...[...linked].map((id) => layer.get(id)!)) + 1;
    for (const id of ids) if (!linked.has(id)) layer.set(id, bottom);
  }

  // Order within layers by the barycenter of neighbours to reduce crossings.
  const layers: string[][] = [];
  for (const id of ids) (layers[layer.get(id)!] ??= []).push(id);
  const pos = new Map<string, number>();
  layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  const neighbours = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of edges) {
    neighbours.get(e.from)!.push(e.to);
    neighbours.get(e.to)!.push(e.from);
  }
  for (let it = 0; it < 8; it++) {
    for (const l of layers) {
      if (!l) continue;
      const bc = new Map(l.map((id) => {
        const ns = neighbours.get(id)!;
        return [id, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : pos.get(id)!];
      }));
      l.sort((a, b) => bc.get(a)! - bc.get(b)!);
      l.forEach((id, i) => pos.set(id, i));
    }
  }

  const rows: { layer: number; ids: string[]; first: number }[] = [];
  layers.forEach((l, li) => {
    for (let i = 0; l && i < l.length; i += rowMax) rows.push({ layer: li, ids: l.slice(i, i + rowMax), first: i });
  });
  const widest = Math.max(1, ...rows.map((r) => r.ids.length));
  const width = widest * (NODE_W + GX) + GX;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rowOf = new Map<string, number>();
  rows.forEach((r, ri) => {
    const offset = (width - r.ids.length * (NODE_W + GX) + GX) / 2;
    r.ids.forEach((id, i) => {
      const n = byId.get(id)!;
      n.layer = r.layer;
      n.order = r.first + i;
      n.x = offset + i * (NODE_W + GX);
      rowOf.set(id, ri);
    });
  });
  const size = routeEdges(nodes, edges, rowOf, rows.length, width);
  nodes.sort((a, b) => a.y - b.y || a.x - b.x);
  return size;
}

/**
 * The flow of every START card (calls others, nothing calls it; arrows that loop back up do not count,
 * as for the map's tags), then a one-card flow for every card with no arrows, so each card is in one.
 */
function flowsOf(nodes: ModuleNode[], edges: ModuleEdge[]): Flow[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const callees = new Map<string, string[]>();
  for (const e of edges) callees.set(e.from, [...(callees.get(e.from) ?? []), e.to]);
  const calls = new Set(edges.filter((e) => !e.cycle).map((e) => e.from));
  const called = new Set(edges.filter((e) => !e.cycle).map((e) => e.to));
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
  const ids = [...byId.keys()].sort();
  const starts = ids.filter((id) => calls.has(id) && !called.has(id)).concat(ids.filter((id) => !linked.has(id)));
  return starts.map((start) => layoutFlow(byId, edges, start, reachFrom(callees, start)));
}

function reachFrom(callees: Map<string, string[]>, start: string, maxDepth?: number): Set<string> {
  const reach = new Set([start]);
  let frontier = [start];
  for (let d = 0; frontier.length && (maxDepth === undefined || d < maxDepth); d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const to of callees.get(id) ?? []) {
        if (!reach.has(to)) {
          reach.add(to);
          next.push(to);
        }
      }
    }
    frontier = next;
  }
  return reach;
}

function layoutFlow(byId: Map<string, ModuleNode>, edges: ModuleEdge[], start: string, reach: Set<string>): Flow {
  // Copies, laid out again with the start visited first, so it is the one card on the top layer.
  const own = [start, ...[...reach].filter((id) => id !== start).sort()].map((id) => ({ ...byId.get(id)! }));
  const ownEdges = edges.filter((e) => reach.has(e.from) && reach.has(e.to)).map((e) => ({ ...e, cycle: false, points: [] }));
  const size = arrange(own, ownEdges, FLOW_ROW_MAX);
  return { start, nodes: own.map((n) => ({ id: n.id, x: n.x, y: n.y })), edges: ownEdges, ...size };
}

/**
 * The flow from any card, START or not: the card on top and what it calls, following imports at most
 * maxDepth hops (all of them when undefined). With all, every card of the map is kept (cards it does not
 * reach sit beside it), for a map that is already just the cards the assistant chose.
 */
export function flowFrom(graph: ArchGraph, start: string, opts: { maxDepth?: number; all?: boolean } = {}): Flow {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const callees = new Map<string, string[]>();
  for (const e of graph.edges) callees.set(e.from, [...(callees.get(e.from) ?? []), e.to]);
  const reach = opts.all && opts.maxDepth === undefined ? new Set([start, ...byId.keys()]) : reachFrom(callees, start, opts.maxDepth);
  return { ...layoutFlow(byId, graph.edges, start, reach), maxDepth: opts.maxDepth, custom: true };
}

/** Put a custom flow into the map's list, replacing the one with the same start. */
export function withFlow(graph: ArchGraph, flow: Flow): void {
  const i = graph.flows.findIndex((f) => f.start === flow.start);
  if (i >= 0) graph.flows[i] = flow;
  else graph.flows.unshift(flow);
}

/** Gap between cards in a row; also room for a couple of lanes. */
const GX = 60;
/** Smallest gap between rows. It grows when many arrows run sideways through it. */
const GY = 90;
/** Space between parallel lanes, and between sideways tracks in a row gap. */
const LANE = 10;
const TRACK = 8;
/** Kept clear above and below each card for the names on its arrows. */
const LABEL_ROOM = 32;
/** Lanes keep this far from cards. */
const CLEAR = 14;

/**
 * Give every edge a route and every card its y, and return the map's size. Arrows between
 * neighbouring rows are drawn straight across the gap. Longer ones (and cycle arrows going back up)
 * run down a vertical lane placed where no card is, so they never cross a card; all such arrows into
 * the same card share one lane, which keeps the number of lines down. Sideways runs through a row
 * gap get their own track, and a gap grows taller when it needs more tracks.
 */
function routeEdges(nodes: ModuleNode[], edges: ModuleEdge[], rowOf: Map<string, number>, nRows: number, width: number) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const cx = (id: string) => byId.get(id)!.x + NODE_W / 2;
  const near = (e: ModuleEdge) => rowOf.get(e.to)! === rowOf.get(e.from)! + 1;

  // One lane per (target, direction). Gap k lies between rows k and k+1 (-1 is the top margin); a lane
  // runs from gap lo to gap hi, beside rows lo+1..hi.
  type Lane = { edges: ModuleEdge[]; lo: number; hi: number; x: number };
  const lanes = new Map<string, Lane>();
  const laneOf = new Map<ModuleEdge, Lane>();
  for (const e of edges) {
    if (near(e)) continue;
    const ra = rowOf.get(e.from)!, rb = rowOf.get(e.to)!;
    const key = `${e.to}\u0000${rb > ra ? 'down' : 'up'}`;
    const lane = lanes.get(key) ?? { edges: [], lo: Infinity, hi: -Infinity, x: 0 };
    lane.edges.push(e);
    lane.lo = Math.min(lane.lo, ra, rb - 1);
    lane.hi = Math.max(lane.hi, ra, rb - 1);
    lanes.set(key, lane);
    laneOf.set(e, lane);
  }
  // Longest lanes first: they have the fewest free spots. Each takes the free x nearest its card.
  const placed: Lane[] = [];
  for (const lane of [...lanes.values()].sort((a, b) => b.hi - b.lo - (a.hi - a.lo))) {
    const want = cx(lane.edges[0].to);
    const blocked: [number, number][] = [];
    for (const n of nodes) {
      const r = rowOf.get(n.id)!;
      if (r > lane.lo && r <= lane.hi) blocked.push([n.x - CLEAR, n.x + NODE_W + CLEAR]);
    }
    for (const o of placed) if (o.lo <= lane.hi && lane.lo <= o.hi) blocked.push([o.x - LANE, o.x + LANE]);
    blocked.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const b of blocked) {
      const last = merged[merged.length - 1];
      if (last && b[0] <= last[1]) last[1] = Math.max(last[1], b[1]);
      else merged.push([b[0], b[1]]);
    }
    const hit = merged.find((b) => want > b[0] && want < b[1]);
    lane.x = !hit ? want : want - hit[0] <= hit[1] - want ? hit[0] : hit[1];
    placed.push(lane);
  }

  // Ports: a card's arrows leave its bottom and enter its top at spread-out points, in the order of
  // where they go, so they do not all meet in one spot. A lane enters its card at one shared port.
  const port = new Map<ModuleEdge, [number, number]>();
  const otherX = (e: ModuleEdge, end: 'from' | 'to') => laneOf.get(e)?.x ?? cx(end === 'from' ? e.to : e.from);
  const spread = (n: ModuleNode, groups: ModuleEdge[][], end: 'from' | 'to') => {
    groups.sort((a, b) => otherX(a[0], end) - otherX(b[0], end));
    groups.forEach((g, i) => {
      const x = n.x + NODE_W * (0.15 + (0.7 * (i + 1)) / (groups.length + 1));
      for (const e of g) {
        const p = port.get(e) ?? [0, 0];
        p[end === 'from' ? 0 : 1] = x;
        port.set(e, p);
      }
    });
  };
  for (const n of nodes) {
    spread(n, edges.filter((e) => e.from === n.id).map((e) => [e]), 'from');
    const into = edges.filter((e) => e.to === n.id);
    const shared = [...new Set(into.map((e) => laneOf.get(e)).filter((l): l is Lane => !!l))].map((l) => l.edges);
    spread(n, into.filter((e) => !laneOf.has(e)).map((e) => [e]).concat(shared), 'to');
  }

  // Sideways tracks per gap: runs from a card down to its lane at the top of the gap, runs from a
  // lane into its card at the bottom, each on a track no other run overlaps.
  const exitTrack = new Map<ModuleEdge, number>();
  const entryTrack = new Map<Lane, number>();
  /** Greedy interval colouring: each run gets the first track whose last run ended before it starts. */
  const tracks = <T>(runs: { a: number; b: number; item: T }[], into: Map<T, number>) => {
    const ends: number[] = [];
    for (const r of runs.map((x) => ({ lo: Math.min(x.a, x.b), hi: Math.max(x.a, x.b), item: x.item })).sort((x, y) => x.lo - y.lo)) {
      let t = ends.findIndex((end) => end < r.lo - TRACK);
      if (t < 0) t = ends.push(r.hi) - 1;
      else ends[t] = r.hi;
      into.set(r.item, t);
    }
    return ends.length;
  };
  const gapH = new Map<number, number>();
  for (let k = -1; k < nRows; k++) {
    const exits = edges.filter((e) => laneOf.has(e) && rowOf.get(e.from) === k);
    const entries = [...lanes.values()].filter((l) => rowOf.get(l.edges[0].to)! - 1 === k);
    const nExit = tracks(exits.map((e) => ({ a: port.get(e)![0], b: laneOf.get(e)!.x, item: e })), exitTrack);
    const nEntry = tracks(entries.map((l) => ({ a: l.x, b: port.get(l.edges[0])![1], item: l })), entryTrack);
    const edge = k === -1 || k === nRows - 1 ? GY / 2 : GY;
    gapH.set(k, Math.max(edge, nExit + nEntry ? 2 * LABEL_ROOM + (nExit + nEntry) * TRACK + 8 : 0));
  }

  // Rows top to bottom, then the routes.
  const gapTop = new Map<number, number>([[-1, 0]]);
  const rowTop: number[] = [];
  for (let r = 0; r < nRows; r++) {
    rowTop[r] = gapTop.get(r - 1)! + gapH.get(r - 1)!;
    gapTop.set(r, rowTop[r] + NODE_H);
  }
  for (const n of nodes) n.y = rowTop[rowOf.get(n.id)!];
  for (const e of edges) {
    const a = byId.get(e.from)!, b = byId.get(e.to)!;
    const [px, qx] = port.get(e)!;
    const lane = laneOf.get(e);
    if (!lane) {
      e.points = [px, a.y + NODE_H, qx, b.y];
      continue;
    }
    const ra = rowOf.get(e.from)!, rb = rowOf.get(e.to)!;
    const yOut = gapTop.get(ra)! + LABEL_ROOM + exitTrack.get(e)! * TRACK;
    const yIn = gapTop.get(rb - 1)! + gapH.get(rb - 1)! - LABEL_ROOM - entryTrack.get(lane)! * TRACK;
    e.points = [px, a.y + NODE_H, px, yOut, lane.x, yOut, lane.x, yIn, qx, yIn, qx, b.y];
  }

  // Lanes outside the cards widen the map; shift everything right if one went past the left edge.
  const xs = [...lanes.values()].map((l) => l.x);
  const shift = Math.max(0, GX / 2 - Math.min(GX / 2, ...xs));
  if (shift) {
    for (const n of nodes) n.x += shift;
    for (const e of edges) for (let i = 0; i < e.points.length; i += 2) e.points[i] += shift;
  }
  return { width: Math.max(width, ...xs.map((x) => x + GX / 2)) + shift, height: gapTop.get(nRows - 1)! + gapH.get(nRows - 1)! };
}

/** Accept a module id, its label, or a unique suffix ("billing" for "src/services/billing"). */
export function findModule(graph: ArchGraph, name: string): ModuleNode | undefined {
  const n = name.trim().replace(/^\.?\/|\/$/g, '').toLowerCase();
  return (
    graph.nodes.find((x) => x.id.toLowerCase() === n || x.label.toLowerCase() === n) ??
    graph.nodes.find((x) => x.id.toLowerCase().endsWith('/' + n)) ??
    graph.nodes.find((x) => x.label.toLowerCase().includes(n))
  );
}
