import { execFile } from 'child_process';

/**
 * Read-only git access. Every call goes through runGit, which neutralises the repo-config hooks
 * that can make even "read-only" git commands run code (fsmonitor, external diff, textconv) and
 * never takes the index lock, so it cannot interfere with the user's own git operations.
 * No vscode import: this module is unit-tested under plain node.
 */

export class GitError extends Error {}

const SAFE_CONFIG = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'diff.external=',
  '-c', 'core.quotepath=off',
  '-c', 'diff.noprefix=false',
  '-c', 'diff.mnemonicPrefix=false',
  '-c', 'color.ui=false',
  '--no-pager',
];

/** Flags that stop diff-producing commands from running repo-configured programs. */
export const NO_EXTERNAL = ['--no-ext-diff', '--no-textconv', '--no-color'];

export function runGit(
  cwd: string,
  args: string[],
  opts: { timeoutMs?: number; okCodes?: number[] } = {},
): Promise<string> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' };
  delete env.GIT_EXTERNAL_DIFF;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...SAFE_CONFIG, ...args],
      { cwd, env, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const e = err as NodeJS.ErrnoException & { code?: number | string; killed?: boolean };
        if (typeof e.code === 'number' && opts.okCodes?.includes(e.code)) return resolve(stdout);
        if (e.code === 'ENOENT') return reject(new GitError('git is not installed or not on PATH.'));
        if (e.killed) return reject(new GitError('git took too long and was stopped. Narrow the request (fewer commits, a smaller range).'));
        const msg = (stderr || e.message).trim().split('\n').slice(0, 3).join(' ');
        reject(new GitError(msg || 'git failed.'));
      },
    );
  });
}

/** Branch names, tags, SHAs, HEAD~3, origin/main, @{u}. Never options, ranges or rev:path. */
export function validateRef(ref: string): string {
  const r = ref.trim();
  if (!r || r.length > 200 || r.startsWith('-') || r.includes('..') || r.includes(':') || !/^[A-Za-z0-9@][A-Za-z0-9._/@{}~^+-]*$/.test(r)) {
    throw new GitError(`"${ref}" is not a valid git ref (use a branch, tag, commit SHA or something like HEAD~3).`);
  }
  return r;
}

export async function repoRoot(cwd: string): Promise<string> {
  try {
    return (await runGit(cwd, ['rev-parse', '--show-toplevel'])).trim();
  } catch (e) {
    throw new GitError(`This folder is not inside a git repository (${(e as Error).message}).`);
  }
}

export async function revParse(cwd: string, ref: string): Promise<string> {
  return (await runGit(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${validateRef(ref)}^{commit}`])).trim();
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  try {
    return (await revParse(cwd, ref)).length > 0;
  } catch {
    return false;
  }
}

/** origin/HEAD → main → master → trunk → develop, whichever exists first. */
export async function defaultBranch(cwd: string): Promise<string | undefined> {
  try {
    const sym = (await runGit(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])).trim();
    if (sym) return sym;
  } catch {
    /* no origin/HEAD */
  }
  for (const b of ['main', 'master', 'trunk', 'develop', 'origin/main', 'origin/master']) if (await refExists(cwd, b)) return b;
  return undefined;
}

export async function currentBranch(cwd: string): Promise<string> {
  return (await runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
}

export async function mergeBase(cwd: string, a: string, b = 'HEAD'): Promise<string> {
  return (await runGit(cwd, ['merge-base', '--end-of-options', validateRef(a), validateRef(b)])).trim();
}

/** Contents of `repoPath` (repo-root-relative) at `ref`. */
export async function showFile(root: string, ref: string, repoPath: string): Promise<string> {
  return runGit(root, ['show', '--no-textconv', '--end-of-options', `${validateRef(ref)}:${repoPath}`]);
}

/** True if the file has staged, unstaged or untracked changes relative to HEAD. */
export async function differsFromHead(root: string, repoPath: string): Promise<boolean> {
  const out = await runGit(root, ['status', '--porcelain', '--untracked-files=all', '--', repoPath]);
  return out.trim().length > 0;
}

export async function isTracked(root: string, repoPath: string): Promise<boolean> {
  const out = await runGit(root, ['ls-files', '--', repoPath]);
  return out.trim().length > 0;
}

export async function untrackedFiles(root: string): Promise<string[]> {
  const out = await runGit(root, ['ls-files', '--others', '--exclude-standard', '-z']);
  return out.split('\0').filter(Boolean);
}

// ---- unified diff parsing -------------------------------------------------------------------

export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Text after the second @@ (git's guess at the enclosing function). */
  context: string;
  /** Raw hunk body lines, each starting with ' ', '+', '-' or '\'. */
  lines: string[];
  /** 1-based new-side line numbers of added lines. */
  added: number[];
  /** 1-based old-side line numbers of removed lines. */
  removed: number[];
}

export interface FileDiff {
  /** Repo-relative; undefined for an added file. */
  oldPath?: string;
  /** Repo-relative; undefined for a deleted file. */
  newPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  binary: boolean;
  hunks: Hunk[];
  additions: number;
  deletions: number;
}

function unquote(p: string): string {
  const t = p.trim();
  if (t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t').replace(/\\n/g, '\n');
  }
  return t;
}

function stripPrefix(p: string): string | undefined {
  const u = unquote(p);
  if (u === '/dev/null') return undefined;
  return u.replace(/^[ab]\//, '');
}

export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | undefined;
  let hunk: Hunk | undefined;
  let oldNo = 0;
  let newNo = 0;
  let remOld = 0;
  let remNew = 0;

  const finish = () => {
    if (cur) files.push(cur);
    cur = undefined;
    hunk = undefined;
  };

  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      finish();
      const m = /^diff --git ("?a\/.+?"?) ("?b\/.+"?)$/.exec(line);
      cur = {
        oldPath: m ? stripPrefix(m[1]) : undefined,
        newPath: m ? stripPrefix(m[2]) : undefined,
        status: 'modified',
        binary: false,
        hunks: [],
        additions: 0,
        deletions: 0,
      };
      continue;
    }
    if (!cur) continue;
    if (hunk && (remOld > 0 || remNew > 0 || line.startsWith('\\')) && /^[ +\-\\]/.test(line)) {
      hunk.lines.push(line);
      if (line[0] === ' ') {
        remOld--;
        remNew--;
      } else if (line[0] === '-') remOld--;
      else if (line[0] === '+') remNew--;
      if (line[0] === '+') {
        hunk.added.push(newNo++);
        cur.additions++;
      } else if (line[0] === '-') {
        hunk.removed.push(oldNo++);
        cur.deletions++;
      } else if (line[0] === ' ') {
        oldNo++;
        newNo++;
      }
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (h) {
      hunk = {
        oldStart: +h[1],
        oldLines: h[2] === undefined ? 1 : +h[2],
        newStart: +h[3],
        newLines: h[4] === undefined ? 1 : +h[4],
        context: h[5].trim(),
        lines: [],
        added: [],
        removed: [],
      };
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      remOld = hunk.oldLines;
      remNew = hunk.newLines;
      cur.hunks.push(hunk);
      continue;
    }
    if (line.startsWith('new file mode')) cur.status = 'added';
    else if (line.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = unquote(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      cur.status = 'renamed';
      cur.newPath = unquote(line.slice('rename to '.length));
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) cur.binary = true;
    else if (line.startsWith('--- ')) cur.oldPath = stripPrefix(line.slice(4));
    else if (line.startsWith('+++ ')) cur.newPath = stripPrefix(line.slice(4));
  }
  finish();
  for (const f of files) {
    if (!f.oldPath && f.newPath) f.status = 'added';
    else if (f.oldPath && !f.newPath) f.status = 'deleted';
    else if (f.status === 'added') f.oldPath = undefined;
    else if (f.status === 'deleted') f.newPath = undefined;
  }
  return files;
}

// ---- git log -L parsing ---------------------------------------------------------------------

export interface Commit {
  hash: string;
  parents: string[];
  author: string;
  date: string;
  subject: string;
  body: string;
  files: FileDiff[];
}

const REC = '\x1eCWCOMMIT\x1f';
/** --format for log commands parsed by parseLog. */
export const LOG_FORMAT = `--format=${'%x1eCWCOMMIT%x1f'}%H%x1f%P%x1f%an%x1f%as%x1f%s%x1f%b%x1f`;

export function parseLog(text: string): Commit[] {
  const out: Commit[] = [];
  for (const chunk of text.split(REC)) {
    if (!chunk.trim()) continue;
    const parts = chunk.split('\x1f');
    if (parts.length < 7) continue;
    const [hash, parents, author, date, subject, body] = parts;
    const patch = parts.slice(6).join('\x1f');
    out.push({
      hash: hash.trim(),
      parents: parents.trim() ? parents.trim().split(/\s+/) : [],
      author: author.trim(),
      date: date.trim(),
      subject: subject.trim(),
      body: body.trim(),
      files: parseUnifiedDiff(patch),
    });
  }
  return out;
}

/** "Fix rounding (#123)" / "Merge pull request #45 from x" → ["#123"]. */
export function prRefs(message: string): string[] {
  return [...new Set([...message.matchAll(/(?:^|[\s(])(#\d{1,7})\b/g)].map((m) => m[1]))];
}
