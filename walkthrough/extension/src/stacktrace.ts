/**
 * Stack-trace parsing for JS/TS (V8 + Firefox), Python, Java/Kotlin/Scala, C#, Go, Rust, Ruby,
 * PHP and generic "file:line" compiler output. Pure (no vscode) so it is unit-tested directly.
 */

export interface Frame {
  /** Path as written in the trace (normalised slashes, URL prefixes stripped). */
  file: string;
  line: number;
  column?: number;
  fn?: string;
  /** Java-style frames only name the file; the package gives its directory. */
  packageDir?: string;
  raw: string;
}

export interface ParsedTrace {
  /** The error line(s), e.g. "TypeError: Cannot read properties of undefined (reading 'id')". */
  message: string;
  language: string;
  /** Frames ordered from the entry point down to where the error was raised. */
  frames: Frame[];
}

function clean(p: string): string {
  let s = p.trim().replace(/\\/g, '/');
  s = s.replace(/^file:\/\//, '');
  s = s.replace(/^webpack(-internal)?:\/\/\/(\([^)]*\)\/)?/, '');
  s = s.replace(/^\/?\.\//, '');
  s = s.replace(/[?#].*$/, '');
  return s;
}

type Rule = { lang: string; re: RegExp; build: (m: RegExpExecArray, prev: string) => Omit<Frame, 'raw'> | null };

const RULES: Rule[] = [
  { lang: 'python', re: /^\s*File "(.+?)", line (\d+)(?:, in (.+))?/, build: (m) => ({ file: clean(m[1]), line: +m[2], fn: m[3]?.trim() }) },
  {
    lang: 'csharp',
    re: /^\s*at (.+?) in (.+?):line (\d+)/,
    build: (m) => ({ file: clean(m[2]), line: +m[3], fn: m[1].replace(/\(.*$/, '') }),
  },
  {
    lang: 'java',
    re: /^\s*at ([\w$.<>/]+)\(([\w$-]+\.(?:java|kt|kts|scala|groovy|clj)):(\d+)\)/,
    build: (m) => {
      const parts = m[1].split('.');
      const pkg = parts.slice(0, -2).filter((x) => /^[a-z_][\w]*$/.test(x));
      return { file: m[2], line: +m[3], fn: parts.slice(-2).join('.'), packageDir: pkg.length ? pkg.join('/') : undefined };
    },
  },
  {
    lang: 'javascript',
    re: /^\s*at (?:(?:async )?(.*?) \()?((?:file:\/\/|webpack(?:-internal)?:\/\/\/)?[^()\s][^()]*?):(\d+):(\d+)\)?\s*$/,
    build: (m) => {
      const file = clean(m[2]);
      if (/^(node:|internal\/|<anonymous>|native)/.test(file)) return null;
      return { file, line: +m[3], column: +m[4], fn: m[1]?.trim() || undefined };
    },
  },
  {
    lang: 'javascript',
    re: /^\s*(?:(.*?)@)((?:https?|file|webpack):\/\/\S+?|\/\S+?):(\d+):(\d+)\s*$/,
    build: (m) => ({ file: clean(m[2].replace(/^https?:\/\/[^/]+\//, '')), line: +m[3], column: +m[4], fn: m[1] || undefined }),
  },
  {
    lang: 'go',
    re: /^\s+((?:[A-Za-z]:)?\/?[^\s:]+\.go):(\d+)(?: \+0x[0-9a-f]+)?\s*$/,
    build: (m, prev) => ({ file: clean(m[1]), line: +m[2], fn: prev.trim().replace(/\(.*$/, '') || undefined }),
  },
  {
    lang: 'rust',
    re: /^\s+at (.+?\.rs):(\d+)(?::(\d+))?\s*$/,
    build: (m, prev) => ({ file: clean(m[1]), line: +m[2], column: m[3] ? +m[3] : undefined, fn: prev.replace(/^\s*\d+:\s*/, '').trim() || undefined }),
  },
  {
    lang: 'ruby',
    re: /^\s*(?:from )?(.+?\.rb):(\d+):in [`'](.+?)'/,
    build: (m) => ({ file: clean(m[1]), line: +m[2], fn: m[3] }),
  },
  { lang: 'php', re: /^#\d+ (.+?\.php)\((\d+)\): (.+)$/, build: (m) => ({ file: clean(m[1]), line: +m[2], fn: m[3].replace(/\(.*$/, '') }) },
  { lang: 'php', re: /\b(?:in|thrown in) (\/\S+?\.php)(?::| on line )(\d+)/, build: (m) => ({ file: clean(m[1]), line: +m[2] }) },
];

const GENERIC = /((?:[A-Za-z]:)?[\w.@~/\\-]*[\w-]+\.[A-Za-z][\w]{0,5})(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))/;

/** Languages whose traces list the innermost (crashing) frame first. */
const INNER_FIRST = new Set(['javascript', 'java', 'csharp', 'go', 'rust', 'ruby', 'php']);

export function parseStackTrace(text: string): ParsedTrace {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const frames: Frame[] = [];
  const nonFrame: string[] = [];
  const langs = new Map<string, number>();
  let prev = '';

  for (const raw of lines) {
    let matched = false;
    for (const rule of RULES) {
      const m = rule.re.exec(raw);
      if (!m) continue;
      matched = true;
      const f = rule.build(m, prev);
      if (f && f.line > 0) {
        frames.push({ ...f, raw: raw.trim() });
        langs.set(rule.lang, (langs.get(rule.lang) ?? 0) + 1);
      }
      break;
    }
    if (!matched) {
      const t = raw.trim();
      if (t && !/^(Traceback \(most recent call last\):|stack backtrace:|goroutine \d+|note: |\.\.\. \d+ more|The above exception)/.test(t)) {
        // Go/Rust print the function on the line before its location; don't treat it as message text.
        if (!/^\s*\d+:\s+\S/.test(raw) && !/^[\w./*()-]+\(.*\)$/.test(t)) nonFrame.push(t);
      }
    }
    prev = raw;
  }

  let language = [...langs.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!language) {
    language = 'generic';
    for (const raw of lines) {
      const m = GENERIC.exec(raw);
      if (!m) continue;
      const line = +(m[2] ?? m[4]);
      if (!(line > 0)) continue;
      frames.push({ file: clean(m[1]), line, column: m[3] ? +m[3] : m[5] ? +m[5] : undefined, raw: raw.trim() });
    }
  }

  const ordered = INNER_FIRST.has(language) ? [...frames].reverse() : frames;
  const deduped = ordered.filter((f, i) => i === 0 || f.file !== ordered[i - 1].file || f.line !== ordered[i - 1].line);
  const message = (language === 'python' ? nonFrame.slice(-2).reverse() : nonFrame.slice(0, 2)).find((l) => /\w/.test(l)) ?? '';
  return { message: message.slice(0, 400), language, frames: deduped };
}

const LIBRARY = /(^|\/)(node_modules|site-packages|dist-packages|vendor|\.cargo|\.rustup|rustc|go\/pkg\/mod|gems|jdk|usr\/lib|usr\/local\/lib|Library\/Frameworks)\//;
const BUILD_OUTPUT = /(^|\/)(dist|build|out|\.next|\.nuxt|target|bin|obj|__pycache__)\//;

export type FrameMatch =
  | { kind: 'workspace'; path: string; ambiguous: number }
  | { kind: 'library' | 'build-output' | 'not-found' };

/**
 * Map a frame's path to a workspace file. Absolute paths under a workspace root map directly;
 * anything else (container paths like /app/src/x.py, bundler URLs) matches by the longest unique
 * path suffix, so traces from Docker or CI still land on the right local file.
 */
export function matchFrame(f: Frame, files: string[], roots: string[]): FrameMatch {
  const p = f.packageDir ? `${f.packageDir}/${f.file}` : f.file;
  if (LIBRARY.test(p)) return { kind: 'library' };
  const set = new Set(files);
  for (const root of roots) {
    const r = root.replace(/\\/g, '/').replace(/\/$/, '');
    if (p.startsWith(r + '/')) {
      const rel = p.slice(r.length + 1);
      if (set.has(rel)) return { kind: 'workspace', path: rel, ambiguous: 0 };
      if (BUILD_OUTPUT.test(rel)) return { kind: 'build-output' };
    }
  }
  const segs = p.split('/').filter((s) => s && s !== '.' && s !== '..');
  for (let k = segs.length; k >= 1; k--) {
    const suffix = segs.slice(-k).join('/');
    const hits = files.filter((x) => x === suffix || x.endsWith('/' + suffix));
    if (hits.length === 1) return { kind: 'workspace', path: hits[0], ambiguous: 0 };
    if (hits.length > 1) {
      if (k === 1 && !f.packageDir) return { kind: 'not-found' };
      const best = [...hits].sort((a, b) => a.length - b.length)[0];
      return { kind: 'workspace', path: best, ambiguous: hits.length - 1 };
    }
  }
  return { kind: BUILD_OUTPUT.test(p) ? 'build-output' : 'not-found' };
}
