/**
 * A plain "what changed" summary for a diff step, shown in the panel above the code until the
 * assistant writes its own explanation. Built only from the hunks, so it is there the moment the
 * user clicks Next. No vscode import, so the tests can load it.
 */
export interface ChangeHunk {
  newStart: number;
  /** Git's guess at the enclosing function (text after the second @@). */
  context: string;
  /** Raw hunk body lines, each starting with ' ', '+', '-' or '\'. */
  lines: string[];
}

/** Line edits in reading order: a run of removed lines next to a run of added ones pairs up line by line. */
interface Edit {
  /** New-side line number (for a removal: the line it sat above). */
  line: number;
  old?: string;
  now?: string;
}

const MAX = 4;

function short(s: string, max = 60): string {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

/** Inline code that survives backticks in the text. */
function code(s: string): string {
  const fence = '`'.repeat(Math.max(0, ...(s.match(/`+/g) ?? []).map((t) => t.length)) + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return fence + pad + s + pad + fence;
}

function edits(h: ChangeHunk): Edit[] {
  const out: Edit[] = [];
  let n = h.newStart;
  let removed: string[] = [];
  let added: { line: number; text: string }[] = [];
  const flush = () => {
    const pairs = Math.max(removed.length, added.length);
    for (let i = 0; i < pairs; i++) {
      const a = added[i];
      out.push({ line: a?.line ?? added[added.length - 1]?.line ?? n, old: removed[i], now: a?.text });
    }
    removed = [];
    added = [];
  };
  for (const l of h.lines) {
    const kind = l[0];
    const text = l.slice(1);
    if (kind === '-') {
      // A removal after additions starts a new run.
      if (added.length) flush();
      removed.push(text);
    } else if (kind === '+') {
      added.push({ line: n, text });
      n++;
    } else if (kind === ' ') {
      flush();
      n++;
    }
  }
  flush();
  // Blank-line churn says nothing.
  return out.filter((e) => (e.old ?? '').trim() || (e.now ?? '').trim());
}

/**
 * Up to 4 bullets: where the change is, then the edited lines as "was → now" (added and removed lines
 * on their own), then the lines flagged for review.
 */
export function changeBullets(hunks: ChangeHunk[], opts: { newFile?: boolean; lines?: number; risky?: number[] } = {}): string[] {
  const out: string[] = [];
  const where = hunks.find((h) => h.context.trim())?.context;
  if (opts.newFile) out.push(`**New file**${opts.lines ? ` with ${opts.lines} lines` : ''}: everything here is added.`);
  else if (where) out.push(`**Inside** ${code(short(where, 70))}`);

  const all = opts.newFile ? [] : hunks.flatMap(edits);
  const budget = MAX - out.length - (opts.risky?.length ? 1 : 0);
  const shown = all.slice(0, all.length > budget ? budget - 1 : budget);
  for (const e of shown) {
    if (e.old !== undefined && e.now !== undefined) out.push(`**Changed** line ${e.line}: ${code(short(e.old, 50))} → ${code(short(e.now, 50))}`);
    else if (e.now !== undefined) out.push(`**Added** line ${e.line}: ${code(short(e.now))}`);
    else out.push(`**Removed** above line ${e.line}: ${code(short(e.old!))}`);
  }
  if (all.length > shown.length) out.push(`… and ${all.length - shown.length} more changed line${all.length - shown.length > 1 ? 's' : ''} (marked in the code)`);

  if (opts.risky?.length) {
    const list = opts.risky.slice(0, 6).join(', ') + (opts.risky.length > 6 ? ' …' : '');
    out.push(`**Check** line${opts.risky.length > 1 ? 's' : ''} ${list}: secrets, shell/eval, destructive SQL, debug leftovers or TODOs`);
  }
  if (out.length === 0) out.push('Only whitespace or blank lines changed here.');
  return out.slice(0, MAX);
}
