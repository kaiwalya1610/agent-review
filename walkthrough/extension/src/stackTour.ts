import * as vscode from 'vscode';
import { Actions, int, Params, str } from './actions';
import { findFilesCached, isDenied, toRel, UserError } from './paths';
import { matchFrame, parseStackTrace } from './stacktrace';
import { DEFINITION_KINDS, documentSymbols } from './symbols';
import { TourStep } from './tour';

/** Workspace files as workspace-relative paths, minus secrets. Shared by the trace and map features. */
export async function workspaceFiles(glob = '**/*', limit = 20000): Promise<string[]> {
  const found = await findFilesCached(glob, limit);
  return found.map(toRel).filter((r) => !isDenied(r));
}

/** The innermost function/class around a line, if the outline knows one. */
export async function enclosingSymbol(doc: vscode.TextDocument, line: number) {
  const syms = await documentSymbols(doc);
  return syms.filter((s) => s.start <= line && s.end >= line && DEFINITION_KINDS.has(s.kind)).pop();
}

/**
 * Paste an error (or select it in Cursor): every frame that lands in the workspace becomes a
 * step, ordered from the entry point down to the line that threw, which is marked as a warning.
 */
/** One line of code as inline code for a panel bullet. */
function clip(text: string): string {
  const t = text.trim().replace(/`/g, "'");
  return '`' + (t.length > 70 ? t.slice(0, 69) + '…' : t) + '`';
}

export async function startStackTraceTour(a: Actions, p: Params) {
  let text = str(p, 'trace', false);
  if (!text) {
    const ed = vscode.window.activeTextEditor;
    if (ed && !ed.selection.isEmpty) {
      const uri = ed.document.uri;
      // Same confinement as every other read: a selection inside .env must not leak through here.
      if (uri.scheme === 'file') await a.resolve(uri.fsPath);
      else if (uri.scheme !== 'untitled') throw new UserError('Select the trace in a file or an untitled editor tab, or pass it as "trace".');
      text = ed.document.getText(ed.selection);
    }
  }
  if (!text) throw new UserError('Pass the stack trace as "trace", or ask the user to select it in Cursor (any editor tab, even an untitled one) and call again.');
  const maxSteps = Math.min(Math.max(int(p, 'max_steps', 12)!, 1), 40);

  const parsed = parseStackTrace(text);
  if (parsed.frames.length === 0) throw new UserError('No stack frames recognised in that text (expected lines like "at fn (file.ts:12:5)" or File "x.py", line 3).');

  const files = await workspaceFiles();
  const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  let library = 0;
  let buildOutput = 0;
  let notFound = 0;
  const hits: { path: string; line: number; fn?: string; raw: string; ambiguous: number }[] = [];
  for (const f of parsed.frames) {
    const m = matchFrame(f, files, roots);
    if (m.kind === 'workspace') hits.push({ path: m.path, line: f.line, fn: f.fn, raw: f.raw, ambiguous: m.ambiguous });
    else if (m.kind === 'library') library++;
    else if (m.kind === 'build-output') buildOutput++;
    else notFound++;
  }
  if (hits.length === 0) {
    const why = buildOutput
      ? `The frames point at build output (dist/, build/, …), not source. Enable source maps (e.g. node --enable-source-maps) and reproduce the error to get source paths.`
      : library
        ? 'Every frame is in library or runtime code; none are in this workspace.'
        : 'None of the frame paths match files in this workspace. Is the right project open?';
    throw new UserError(`${parsed.frames.length} frames found but none map to workspace source. ${why}`);
  }

  // Keep the crash end of the path when the trace is longer than max_steps.
  const kept = hits.slice(-maxSteps);
  const steps: TourStep[] = [];
  for (const [i, h] of kept.entries()) {
    const crash = i === kept.length - 1;
    const doc = await vscode.workspace.openTextDocument((await a.resolve(h.path)).uri);
    const line = Math.min(h.line, doc.lineCount);
    const sym = await enclosingSymbol(doc, line);
    const [start, end] = sym && sym.end - sym.start <= 60 ? [sym.start, sym.end] : [Math.max(1, line - 6), Math.min(doc.lineCount, line + 6)];
    const name = h.fn ?? sym?.name ?? h.path.split('/').pop()!;
    steps.push({
      path: h.path,
      start,
      end,
      style: 'related',
      title: `${crash ? 'Error raised' : `Frame ${i + 1}`}: ${name}`,
      note: crash ? (parsed.message || 'error raised here').slice(0, 80) : `line ${line} calls ${kept[i + 1].fn ?? 'the next frame'}`,
      marks: [{ line, style: crash ? 'warning' : 'focus', note: crash ? undefined : `calls ${kept[i + 1].fn ?? 'next frame'}` }],
      summary: {
        heading: crash ? 'Where it failed' : 'How the error got here',
        bullets: [
          crash ? `**Raised here**, line ${line}: ${clip(doc.lineAt(line - 1).text)}` : `**Line ${line} calls** ${kept[i + 1].fn ? `\`${kept[i + 1].fn}\`` : 'the next frame'} (the next step): ${clip(doc.lineAt(line - 1).text)}`,
          ...(crash && parsed.message ? [`**Error:** ${parsed.message.length > 110 ? parsed.message.slice(0, 109) + '…' : parsed.message}`] : []),
        ],
      },
      detail: `Frame line ${line}: ${doc.lineAt(line - 1).text.trim()}\nTrace: ${h.raw}${h.ambiguous ? `\n(${h.ambiguous} other files share this path suffix; picked the shortest)` : ''}`,
    });
  }

  return a.startGenerated(`Stack trace: ${parsed.message.slice(0, 60) || 'error'}`, 'stacktrace', steps, {
    error: parsed.message,
    language: parsed.language,
    frames_total: parsed.frames.length,
    frames_in_workspace: hits.length,
    skipped: { library, build_output: buildOutput, not_found: notFound, beyond_max_steps: hits.length - kept.length },
  });
}
