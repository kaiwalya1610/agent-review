import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Actions, bool, int, Params, str } from './actions';
import { CODE_EXT, makeContext, parseImports, resolveImport } from './archgraph';
import {
  currentBranch,
  defaultBranch,
  FileDiff,
  GitError,
  Hunk,
  mergeBase,
  NO_EXTERNAL,
  parseUnifiedDiff,
  repoRoot,
  revParse,
  runGit,
  untrackedFiles,
  validateRef,
} from './git';
import { hunkText, realpath } from './historyTour';
import { UserError } from './paths';
import { confineRepoPath, revUri } from './revisions';
import { workspaceFiles } from './stackTour';
import { changeBullets } from './changes';
import { StepMark, TourStep } from './tour';

const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|go\.sum|composer\.lock|Gemfile\.lock)$|\.(min\.js|min\.css|map|snap)$/i;
const TEST = /(^|\/)(tests?|__tests__|spec|specs|e2e)\/|\.(test|spec)\.\w+$|_test\.(go|py)$|(^|\/)test_\w+\.py$/i;
const DOC = /\.(md|mdx|rst|txt|adoc)$/i;
/** Added lines worth a second look in review. */
const RISKY =
  /\b(password|passwd|secret|api[_-]?key|token|private[_-]?key|eval\(|exec\(|innerHTML|dangerouslySetInnerHTML|DROP\s+TABLE|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|chmod|sudo|rm\s+-rf|shell\s*=\s*True|subprocess|child_process|disable[_-]?(auth|csrf|ssl|verify)|verify\s*=\s*False|TODO|FIXME|XXX|HACK|console\.log|debugger|\.only\()/i;

function category(p: string): number {
  if (TEST.test(p)) return 2;
  if (DOC.test(p)) return 3;
  if (CODE_EXT.test(p)) return 0;
  return 1;
}

interface Group {
  hunks: Hunk[];
  start: number;
  end: number;
}

/** Merge hunks that sit close together so one step covers one coherent change. */
function groupHunks(hunks: Hunk[], gap = 10): Group[] {
  const out: Group[] = [];
  for (const h of hunks) {
    const start = Math.max(1, h.newStart);
    const end = Math.max(start, h.newStart + h.newLines - 1);
    const last = out[out.length - 1];
    if (last && start - last.end <= gap) {
      last.hunks.push(h);
      last.end = Math.max(last.end, end);
    } else out.push({ hunks: [h], start, end });
  }
  return out;
}

/** Order changed files so a file comes after the changed files it imports; tests and docs last. */
async function flowOrder(paths: string[]): Promise<string[]> {
  const all = await workspaceFiles('**/*', 40000);
  const ctx = makeContext(all.filter((f) => CODE_EXT.test(f)));
  const set = new Set(paths);
  const deps = new Map<string, Set<string>>(paths.map((p) => [p, new Set<string>()]));
  const folders = vscode.workspace.workspaceFolders ?? [];
  const multi = folders.length > 1;
  for (const p of paths) {
    if (!CODE_EXT.test(p)) continue;
    const folder = multi ? folders.find((f) => p.startsWith(f.name + '/')) : folders[0];
    if (!folder) continue;
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, multi ? p.slice(folder.name.length + 1) : p));
      for (const spec of parseImports(p, Buffer.from(bytes).toString('utf8'))) {
        const t = resolveImport(spec, p, ctx);
        if (t && t !== p && set.has(t)) deps.get(p)!.add(t);
      }
    } catch {
      /* deleted or unreadable: no edges */
    }
  }
  const out: string[] = [];
  const left = new Set(paths);
  const key = (p: string) => `${category(p)}\u0000${p}`;
  while (left.size) {
    const ready = [...left].filter((p) => [...deps.get(p)!].every((d) => !left.has(d)));
    const pick = (ready.length ? ready : [...left]).sort((a, b) => key(a).localeCompare(key(b)))[0];
    out.push(pick);
    left.delete(pick);
  }
  return out;
}

/**
 * Walk through a change set: uncommitted work, the current branch against its base (PR-style,
 * from the merge-base), or the working tree against any ref. Each step is a changed region shown
 * in Cursor's diff view with added lines marked and risky-looking lines flagged.
 */
export async function startDiffTour(a: Actions, p: Params) {
  const baseIn = str(p, 'base', false);
  const direct = bool(p, 'direct', false);
  const maxSteps = Math.min(Math.max(int(p, 'max_steps', 20)!, 1), 60);
  const order = str(p, 'order', false) ?? 'flow';
  const prefix = str(p, 'path_prefix', false)?.replace(/^\.?\//, '');

  const folder = (vscode.workspace.workspaceFolders ?? []).find((f) => f.uri.scheme === 'file');
  if (!folder) throw new UserError('No folder is open in this Cursor window.');
  let root: string;
  try {
    root = realpath(await repoRoot(realpath(folder.uri.fsPath)));
  } catch (e) {
    throw new UserError((e as Error).message);
  }

  let baseRef: string;
  let what: string;
  const branch = await currentBranch(root).catch(() => 'HEAD');
  const dirty = (await runGit(root, ['status', '--porcelain', '--untracked-files=all'])).trim().length > 0;
  try {
    if (baseIn && ['uncommitted', 'working', 'working-tree', 'head'].includes(baseIn.toLowerCase())) {
      baseRef = 'HEAD';
      what = 'uncommitted changes';
    } else if (baseIn) {
      baseRef = validateRef(baseIn);
      what = `${branch} (working tree) vs ${baseRef}${direct ? '' : ' (from merge-base)'}`;
    } else {
      const def = await defaultBranch(root);
      const onDefault = !def || branch === def || branch === def.replace(/^origin\//, '') || branch === 'HEAD';
      if (!onDefault) {
        baseRef = def!;
        what = `branch ${branch} vs ${def} (PR view: commits + uncommitted)`;
      } else if (dirty) {
        baseRef = 'HEAD';
        what = 'uncommitted changes';
      } else {
        baseRef = 'HEAD~1';
        what = 'the last commit';
      }
    }
    const base = direct || baseRef === 'HEAD' ? await revParse(root, baseRef) : await mergeBase(root, baseRef, 'HEAD');
    if (!base) throw new UserError(`Could not resolve "${baseRef}".`);

    const raw = await runGit(root, ['diff', ...NO_EXTERNAL, '-M', '-U3', '--src-prefix=a/', '--dst-prefix=b/', '--end-of-options', base, '--'], { timeoutMs: 60_000 });
    const diffs = parseUnifiedDiff(raw);
    for (const u of await untrackedFiles(root)) {
      if (diffs.some((d) => d.newPath === u)) continue;
      let lines = 0;
      try {
        const st = fs.statSync(path.join(root, u));
        if (st.isFile() && st.size < 1_000_000) lines = fs.readFileSync(path.join(root, u), 'utf8').split('\n').length;
      } catch {
        continue;
      }
      const all = Array.from({ length: lines }, (_, i) => i + 1);
      diffs.push({
        newPath: u,
        status: 'added',
        binary: lines === 0,
        additions: lines,
        deletions: 0,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines, context: '', lines: [], added: all, removed: [] }],
      });
    }

    const skipped: string[] = [];
    const files = new Map<string, FileDiff>();
    for (const d of diffs) {
      const repoPath = d.newPath ?? d.oldPath!;
      const rel = confineRepoPath(root, repoPath);
      // Outside the open folder or a secret: never shown or mentioned. Check the old side of a
      // rename too, or ".env.prod → .env.example" would leak the old file's lines in the patch.
      if (!rel || (d.oldPath && !confineRepoPath(root, d.oldPath))) continue;
      if (prefix && !rel.startsWith(prefix)) continue;
      if (GENERATED.test(rel) || d.binary) {
        skipped.push(`${rel} (${d.binary ? 'binary' : 'generated'})`);
        continue;
      }
      files.set(rel, d);
    }
    if (files.size === 0) {
      throw new UserError(`No reviewable changes in ${what}${prefix ? ` under ${prefix}` : ''}.${skipped.length ? ` Skipped: ${skipped.join(', ')}.` : ''}`);
    }

    const ordered = order === 'files' ? [...files.keys()].sort() : await flowOrder([...files.keys()]);
    const short = base.slice(0, 7);
    const perFile: TourStep[][] = [];
    for (const rel of ordered) {
      const d = files.get(rel)!;
      const name = path.posix.basename(rel);
      if (d.status === 'deleted') {
        const removed = d.hunks.flatMap((h) => h.removed);
        perFile.push([
          {
            path: `${rel} (deleted)`,
            start: 1,
            end: Math.max(1, removed.length ? removed[removed.length - 1] : 1),
            style: 'warning',
            title: `Deleted: ${name}`,
            note: `file deleted (−${d.deletions})`,
            uri: revUri(root, base, d.oldPath!).toString(),
            detail: `${rel} was deleted. This shows its last version at ${short}.`,
            summary: { heading: 'What changed', bullets: [`This whole file was deleted (−${d.deletions} lines). This is its last version.`] },
          },
        ]);
        continue;
      }
      const left = revUri(root, d.status === 'added' ? '' : base, d.oldPath ?? d.newPath!).toString();
      const right = (await a.resolve(rel)).uri.toString();
      const groups = groupHunks(d.hunks);
      perFile.push(
        groups.map((g, i) => {
          const added = g.hunks.flatMap((h) => h.added);
          const removed = g.hunks.reduce((s, h) => s + h.removed.length, 0);
          const risky = new Set<number>();
          g.hunks.forEach((h) => {
            let n = h.newStart;
            for (const l of h.lines) {
              if (l[0] === '+' && RISKY.test(l)) risky.add(n);
              if (l[0] === '+' || l[0] === ' ') n++;
            }
          });
          const marks: StepMark[] =
            d.status === 'added' ? [] : added.slice(0, 80).map((line) => (risky.has(line) ? { line, style: 'warning', note: 'check this' } : { line, style: 'focus' }));
          if (d.status === 'added') for (const line of [...risky].slice(0, 20)) marks.push({ line, style: 'warning', note: 'check this' });
          const kind = d.status === 'added' ? 'New file' : d.status === 'renamed' ? `Renamed from ${d.oldPath}` : added.length === 0 ? 'Removed code' : 'Changed';
          const end = d.status === 'added' ? Math.min(g.end, g.start + 59) : g.end;
          return {
            path: rel,
            start: g.start,
            end,
            style: d.status === 'added' ? 'focus' : added.length === 0 ? 'warning' : 'related',
            title: `${kind}: ${name}${groups.length > 1 ? ` (${i + 1}/${groups.length})` : ''}`,
            note: `+${added.length} −${removed}${risky.size ? ` · ${risky.size} to check` : ''}`,
            marks,
            summary: {
              heading: 'What changed',
              bullets: changeBullets(g.hunks, { newFile: d.status === 'added', lines: d.additions, risky: [...risky].sort((x, y) => x - y) }),
            },
            diff: { left, right, title: `${name} (${short} ↔ working tree)` },
            detail: [
              `${kind}. Lines ${g.start}-${g.end} on the right side.`,
              g.hunks[0].context ? `Inside: ${g.hunks[0].context}` : '',
              risky.size ? `Flagged for review (secrets, shell/eval, destructive SQL, debug leftovers, TODOs): lines ${[...risky].join(', ')}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            patch: d.status === 'added' ? undefined : hunkText(g.hunks.flatMap((h) => [`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${h.context}`, ...h.lines]), `--- ${rel}`, 80),
          } satisfies TourStep;
        }),
      );
    }

    // Too many regions: collapse each file to its first region, then cut.
    let steps = perFile.flat();
    let collapsed = false;
    if (steps.length > maxSteps) {
      steps = perFile.map((s) => s[0]);
      collapsed = true;
    }
    const omitted = steps.slice(maxSteps).map((s) => s.path);
    steps = steps.slice(0, maxSteps);

    let commits: string[] = [];
    if (baseRef !== 'HEAD') {
      const log = await runGit(root, ['log', '--format=%h %as %an: %s', '-n', '30', '--end-of-options', `${base}..HEAD`]);
      commits = log.split('\n').filter(Boolean);
    }

    return a.startGenerated(`Changes: ${what}`, 'diff', steps, {
      comparing: what,
      base: `${baseRef} → ${short}`,
      commits: commits.length ? commits : undefined,
      files: ordered.map((rel) => {
        const d = files.get(rel)!;
        return `${rel} ${d.status} +${d.additions} −${d.deletions}`;
      }),
      skipped: skipped.length ? skipped : undefined,
      collapsed_to_one_step_per_file: collapsed || undefined,
      omitted_files: omitted.length ? omitted : undefined,
      order: order === 'files' ? 'alphabetical' : 'dependencies first (a file comes after the changed files it imports); tests and docs last',
    });
  } catch (e) {
    if (e instanceof GitError) throw new UserError(e.message);
    throw e;
  }
}
