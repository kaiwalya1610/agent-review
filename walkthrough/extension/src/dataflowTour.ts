import * as vscode from 'vscode';
import { Actions, bool, int, Params, str } from './actions';
import { classifyBlock, classifyLine, nameVariants, occurrenceRegex, relevance, Stage, STAGE_LABEL, stageRank } from './dataflow';
import { findFilesCached, inWorktree, isDenied, toRel, UserError } from './paths';
import { enclosingSymbol } from './stackTour';
import { TourStep } from './tour';

const NOISE = /\.(md|mdx|txt|lock|map|snap|min\.js|svg|png|jpg|csv|log)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|CHANGELOG)/i;
const TESTS = /(^|\/)(tests?|__tests__|spec|specs|fixtures?|e2e)\/|\.(test|spec)\.\w+$|_test\.(go|py)$|(^|\/)test_\w+\.py$/i;

interface Occ {
  path: string;
  line: number;
  text: string;
  stage: Stage;
  write: boolean;
  score: number;
}

/**
 * "Follow order.total from the API to the database": find every place the value is defined,
 * received, validated, computed, stored and used, group them per function and tour them in
 * lifecycle order.
 */
export async function startDataFlowTour(a: Actions, p: Params) {
  const expression = str(p, 'expression')!;
  const maxSteps = Math.min(Math.max(int(p, 'max_steps', 12)!, 1), 40);
  const includeTests = bool(p, 'include_tests', false);
  let v;
  try {
    v = nameVariants(expression);
  } catch (e) {
    throw new UserError((e as Error).message);
  }
  const re = occurrenceRegex(v);

  const found = new Map<string, Occ>();
  // A bare "total: number" only counts if it sits inside a type named after the owner (interface Order).
  const fieldDecls: { path: string; line: number; text: string }[] = [];
  const add = (path: string, line: number, text: string, boost = 0) => {
    const key = `${path}:${line}`;
    if (found.has(key)) return;
    const score = relevance(text, path, v) + boost;
    const c = classifyLine(text, path, v);
    if (score < 2) {
      if (v.owner && c.stage === 'schema' && fieldDecls.length < 200) fieldDecls.push({ path, line, text });
      return;
    }
    found.set(key, { path, line, text: text.trim().slice(0, 200), score, ...c });
  };

  // Language-server references are exact; seed with them when the caller points at one usage.
  const atPath = str(p, 'path', false);
  const atLine = int(p, 'line');
  if (atPath && atLine) {
    const r = await a.resolve(atPath);
    const doc = await vscode.workspace.openTextDocument(r.uri);
    const lineText = doc.lineAt(Math.min(atLine, doc.lineCount) - 1).text;
    const col = lineText.search(re);
    if (col >= 0) {
      const locs =
        (await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeReferenceProvider', r.uri, new vscode.Position(atLine - 1, col))) ?? [];
      for (const l of locs.slice(0, 400)) {
        if (l.uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(l.uri)) continue;
        const rel = toRel(l.uri);
        if (isDenied(rel) || inWorktree(rel)) continue;
        const d = await vscode.workspace.openTextDocument(l.uri);
        add(rel, l.range.start.line + 1, d.lineAt(l.range.start.line).text, 3);
      }
    }
  }

  // Text scan for every naming variant (catches other layers: SQL columns, JSON keys, DTOs).
  const files = await findFilesCached(str(p, 'glob', false) ?? '**/*', 6000);
  let scanned = 0;
  for (let i = 0; i < files.length && found.size < 600; i += 32) {
    const batch = files.slice(i, i + 32).filter((f) => {
      const rel = toRel(f);
      return !isDenied(rel) && !NOISE.test(rel) && (includeTests || !TESTS.test(rel));
    });
    const contents = await Promise.all(
      batch.map(async (f) => {
        try {
          const bytes = await vscode.workspace.fs.readFile(f);
          if (bytes.length > 1_000_000 || bytes.subarray(0, 8000).includes(0)) return null;
          return { rel: toRel(f), text: Buffer.from(bytes).toString('utf8') };
        } catch {
          return null;
        }
      }),
    );
    for (const c of contents) {
      if (!c) continue;
      scanned++;
      if (!re.test(c.text)) continue;
      c.text.split(/\r?\n/).forEach((t, n) => {
        if (t.length < 400 && re.test(t)) add(c.rel, n + 1, t);
      });
    }
  }
  const ownerKey = v.owner?.toLowerCase().replace(/[_-]/g, '');
  for (const d of fieldDecls) {
    const doc = await vscode.workspace.openTextDocument((await a.resolve(d.path)).uri);
    const sym = await enclosingSymbol(doc, d.line);
    const typeName = (sym?.name ?? '').toLowerCase().replace(/[_-]/g, '');
    if (ownerKey && typeName && (typeName === ownerKey || typeName.endsWith(ownerKey) || typeName.startsWith(ownerKey))) {
      found.set(`${d.path}:${d.line}`, { path: d.path, line: d.line, text: d.text.trim().slice(0, 200), score: 3, stage: 'schema', write: false });
    }
  }
  if (found.size === 0) {
    throw new UserError(
      `No relevant uses of "${expression}" found (searched ${v.names.join(', ')}${v.owner ? ` near "${v.owner}"` : ''}). Try a different spelling, or pass "path"+"line" of one usage so the language server can find references.`,
    );
  }

  // Group by enclosing function so one step covers e.g. "computeTotals" rather than 4 separate lines.
  interface Group {
    path: string;
    start: number;
    end: number;
    name?: string;
    occ: Occ[];
    stage: Stage;
  }
  const byFile = new Map<string, Occ[]>();
  for (const o of found.values()) byFile.set(o.path, [...(byFile.get(o.path) ?? []), o]);
  const groups: Group[] = [];
  const fileList = [...byFile.entries()].sort((x, y) => Math.max(...y[1].map((o) => o.score)) - Math.max(...x[1].map((o) => o.score))).slice(0, 80);
  for (const [path, occs] of fileList) {
    const doc = await vscode.workspace.openTextDocument((await a.resolve(path)).uri);
    const local = new Map<string, Group>();
    for (const o of occs.sort((x, y) => x.line - y.line)) {
      const sym = await enclosingSymbol(doc, o.line);
      const useSym = sym && sym.end - sym.start <= 50;
      const key = useSym ? `s${sym!.start}` : `w${Math.floor(o.line / 25)}`;
      const g = local.get(key) ?? { path, start: useSym ? sym!.start : o.line, end: useSym ? sym!.end : o.line, name: sym?.name, occ: [], stage: o.stage };
      g.occ.push(o);
      if (!useSym) {
        g.start = Math.min(g.start, o.line);
        g.end = Math.max(g.end, o.line);
      }
      local.set(key, g);
    }
    for (const g of local.values()) {
      const nonRead = g.occ.filter((o) => o.stage !== 'output');
      g.stage = (nonRead.length ? nonRead : g.occ).map((o) => o.stage).sort((x, y) => stageRank(x) - stageRank(y))[0];
      if (!g.occ.some((o) => o.stage === 'schema')) {
        const body = doc.getText(new vscode.Range(g.start - 1, 0, Math.min(g.end, doc.lineCount) - 1, 0));
        g.stage = classifyBlock(body, g.stage);
      }
      if (!g.name) {
        g.start = Math.max(1, g.start - 3);
        g.end = Math.min(doc.lineCount, Math.max(g.end + 3, g.start + 6));
      }
      groups.push(g);
    }
  }

  const weight = (g: Group) => Math.max(...g.occ.map((o) => o.score)) + (g.occ.some((o) => o.write) ? 2 : 0) + (g.stage !== 'output' ? 1 : 0);
  const kept = [...groups].sort((x, y) => weight(y) - weight(x)).slice(0, maxSteps);
  kept.sort((x, y) => stageRank(x.stage) - stageRank(y.stage) || x.path.localeCompare(y.path) || x.start - y.start);

  const steps: TourStep[] = kept.map((g) => {
    const writes = g.occ.filter((o) => o.write).length;
    const reads = g.occ.length - writes;
    return {
      path: g.path,
      start: g.start,
      end: g.end,
      style: 'related',
      title: `${STAGE_LABEL[g.stage]}: ${g.name ?? g.path.split('/').pop()}`,
      note: `${STAGE_LABEL[g.stage].toLowerCase()} · ${[writes && `${writes} write${writes > 1 ? 's' : ''}`, reads && `${reads} read${reads > 1 ? 's' : ''}`].filter(Boolean).join(', ')}`,
      marks: g.occ.map((o) => ({ line: o.line, style: 'focus' as const, note: o.write ? 'writes' : undefined })),
      summary: {
        heading: 'How the value moves here',
        bullets: [
          `**Stage:** ${STAGE_LABEL[g.stage].toLowerCase()} (guessed from names and code patterns)`,
          ...g.occ.slice(0, 3).map((o) => {
            const t = o.text.trim().replace(/`/g, "'");
            return `**${o.write ? 'Sets it' : 'Reads it'}** on line ${o.line}: \`${t.length > 70 ? t.slice(0, 69) + '…' : t}\``;
          }),
        ],
      },
      detail: `Stage: ${g.stage}\n${g.occ.map((o) => `${o.line}${o.write ? ' (write)' : ''}: ${o.text}`).join('\n')}`,
    };
  });

  const byStage: Record<string, number> = {};
  for (const g of kept) byStage[g.stage] = (byStage[g.stage] ?? 0) + 1;
  return a.startGenerated(`Data flow of ${expression}`, 'dataflow', steps, {
    expression,
    searched_names: v.names,
    files_scanned: scanned,
    matches: found.size,
    stages: byStage,
    omitted_groups: groups.length - kept.length || undefined,
    caveat: 'Stages are inferred from naming and code patterns; say so if a step looks misplaced.',
  });
}
