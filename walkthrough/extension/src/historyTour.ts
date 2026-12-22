import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Actions, bool, int, Params, str } from './actions';
import { differsFromHead, isTracked, LOG_FORMAT, NO_EXTERNAL, parseLog, prRefs, repoRoot, runGit } from './git';
import { ResolvedPath, UserError } from './paths';
import { confineRepoPath, revUri } from './revisions';
import { findSymbol } from './symbols';
import { StepMark, TourStep } from './tour';
import { changeBullets } from './changes';

export function realpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Repo root + repo-relative path for a resolved workspace file. */
export async function repoLocation(r: ResolvedPath): Promise<{ root: string; repoPath: string }> {
  const root = realpath(await repoRoot(path.dirname(r.abs)));
  return { root, repoPath: path.relative(root, r.abs).split(path.sep).join('/') };
}

/** Render one hunk as unified-diff text for the assistant, capped so huge rewrites stay readable. */
export function hunkText(lines: string[], header: string, cap = 60): string {
  const body = lines.slice(0, cap);
  if (lines.length > cap) body.push(`… (${lines.length - cap} more diff lines)`);
  return [header, ...body].join('\n');
}

/**
 * "Why does this function look like this?" — one step per commit that touched the function
 * (git log -L), each shown as a diff of the function at that commit, then the current version.
 */
export async function startHistoryTour(a: Actions, p: Params) {
  const symbol = str(p, 'symbol', false);
  const file = str(p, 'path', false);
  let start = int(p, 'start_line');
  let end = int(p, 'end_line');
  const maxCommits = Math.min(Math.max(int(p, 'max_commits', 8)!, 1), 30);
  const newestFirst = bool(p, 'newest_first', false);
  if (!symbol && !(file && start)) throw new UserError('Give "symbol", or "path" + "start_line" (and optionally "end_line").');

  let r: ResolvedPath;
  let label: string;
  if (symbol && !start) {
    const hit = (await a.locateSymbol(symbol, file))[0];
    r = await a.resolve(hit.path);
    start = hit.start;
    end = hit.end;
    const bare = hit.name.replace(/\(.*\)$/, '');
    label = hit.container && !bare.includes('.') ? `${hit.container}.${bare}` : bare;
  } else {
    r = await a.resolve(file!);
    end = end ?? start;
    label = symbol ?? `${r.rel}:${start}-${end}`;
  }

  const { root, repoPath } = await repoLocation(r);
  if (!(await isTracked(root, repoPath))) throw new UserError(`${r.rel} is not committed yet, so it has no history.`);

  // git log -L counts lines in HEAD; the live buffer may differ, so re-locate the symbol in HEAD.
  let headStart = start!;
  let headEnd = end!;
  const doc = await vscode.workspace.openTextDocument(r.uri);
  if (doc.isDirty || (await differsFromHead(root, repoPath))) {
    if (!symbol) {
      throw new UserError(`${r.rel} has uncommitted changes, so these line numbers don't match the last commit. Pass "symbol" instead.`);
    }
    const inHead = await findSymbol(symbol, revUri(root, 'HEAD', repoPath));
    if (inHead.length === 0) throw new UserError(`"${symbol}" is not in the last commit of ${r.rel} (is it new?).`);
    headStart = inHead[0].start;
    headEnd = inHead[0].end;
  }

  const out = await runGit(
    root,
    ['log', `-L${headStart},${headEnd}:${repoPath}`, ...NO_EXTERNAL, '-M', `-n${maxCommits}`, LOG_FORMAT, '--end-of-options', 'HEAD'],
    { timeoutMs: 100_000 },
  );
  const commits = parseLog(out).filter((c) => c.files.length > 0);
  if (commits.length === 0) throw new UserError(`git found no commits touching ${label}.`);

  const steps: TourStep[] = [];
  const summaries: Record<string, unknown>[] = [];
  for (const c of commits) {
    const fd = c.files[0];
    const newPath = fd.newPath ?? repoPath;
    const oldPath = fd.oldPath ?? newPath;
    const shown = confineRepoPath(root, newPath);
    // Skip the whole commit if either side is outside the workspace or a secret: the patch carries both sides.
    if (!shown || !confineRepoPath(root, oldPath)) continue;
    const short = c.hash.slice(0, 7);
    const hunk = fd.hunks[0];
    const hs = hunk ? Math.max(1, hunk.newStart) : 1;
    const he = hunk ? Math.max(hs, hunk.newStart + hunk.newLines - 1) : 1;
    const added = hunk?.added ?? [];
    const marks: StepMark[] = added.length <= 40 ? added.map((line) => ({ line, style: 'focus' })) : [];
    const leftRef = fd.status === 'added' || c.parents.length === 0 ? '' : c.parents[0];
    const right = revUri(root, c.hash, newPath).toString();
    const prs = prRefs(`${c.subject}\n${c.body}`);
    const message = c.body ? `${c.subject}\n\n${c.body}` : c.subject;
    steps.push({
      path: `${shown} @ ${short}`,
      start: hs,
      end: he,
      title: `${short} · ${c.date} · ${c.author}`,
      note: c.subject.length > 70 ? c.subject.slice(0, 67) + '…' : c.subject,
      style: marks.length ? 'related' : 'focus',
      marks,
      summary: {
        heading: 'What this commit changed',
        bullets: [
          `**Commit message:** ${c.subject.length > 110 ? c.subject.slice(0, 109) + '…' : c.subject}`,
          ...(hunk ? changeBullets([hunk], { newFile: fd.status === 'added', lines: hunk.added.length }).slice(0, 3) : []),
        ],
      },
      uri: right,
      diff: { left: revUri(root, leftRef, oldPath).toString(), right, title: `${path.posix.basename(newPath)} @ ${short} — ${c.subject.slice(0, 60)}` },
      detail: [message, `+${hunk?.added.length ?? 0} −${hunk?.removed.length ?? 0} lines in this function${prs.length ? ` · ${prs.join(', ')}` : ''}${fd.status === 'renamed' ? ` · renamed from ${oldPath}` : ''}`].join('\n\n'),
      patch: hunk ? hunkText(hunk.lines, `@@ ${short} ${newPath} @@`) : undefined,
    });
    summaries.push({ hash: short, date: c.date, author: c.author, subject: c.subject, prs: prs.length ? prs : undefined });
  }
  if (steps.length === 0) throw new UserError('All commits for this code are outside the open workspace.');

  steps.reverse();
  summaries.reverse();
  steps.push({ path: r.rel, start: start!, end: end!, title: 'Now · working tree', note: 'How it looks today' });
  if (newestFirst) {
    steps.reverse();
    summaries.reverse();
  }

  return a.startGenerated(`History of ${label}`, 'history', steps, {
    function: label,
    file: r.rel,
    commits: summaries,
    more_history: commits.length >= maxCommits ? `Only the ${maxCommits} most recent commits are included; raise max_commits for older ones.` : undefined,
  });
}
