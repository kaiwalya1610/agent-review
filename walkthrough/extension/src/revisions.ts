import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { showFile } from './git';
import { isDenied, UserError } from './paths';

/**
 * Read-only documents for "this file at commit X", used as diff sides in history and diff tours.
 * URI: walkthrough-rev:/<repo-relative path>?{"root":"<repo root>","ref":"<sha>"}. An empty ref
 * is an empty document (the missing side of an added or deleted file).
 */
export const REV_SCHEME = 'walkthrough-rev';

interface RevQuery {
  root: string;
  ref: string;
}

export function revUri(root: string, ref: string, repoPath: string): vscode.Uri {
  return vscode.Uri.from({ scheme: REV_SCHEME, path: '/' + repoPath, query: JSON.stringify({ root, ref } satisfies RevQuery) });
}

export function parseRevUri(uri: vscode.Uri): RevQuery & { repoPath: string } {
  const q = JSON.parse(uri.query) as RevQuery;
  return { ...q, repoPath: uri.path.replace(/^\//, '') };
}

function realRoots(): { name: string; root: string }[] {
  return (vscode.workspace.workspaceFolders ?? [])
    .filter((f) => f.uri.scheme === 'file')
    .map((f) => {
      try {
        return { name: f.name, root: fs.realpathSync(f.uri.fsPath) };
      } catch {
        return { name: f.name, root: f.uri.fsPath };
      }
    });
}

/**
 * Repo-relative path → workspace-relative path, or undefined when the file lies outside every
 * open workspace folder or looks like a secret. Git's toplevel can sit above the open folder, so
 * everything git reports passes through here before it reaches the assistant or the screen.
 */
export function confineRepoPath(root: string, repoPath: string): string | undefined {
  const abs = path.resolve(root, repoPath);
  for (const { name, root: r } of realRoots()) {
    if (abs === r || abs.startsWith(r + path.sep)) {
      const rel = path.relative(r, abs).split(path.sep).join('/');
      if (isDenied(rel)) return undefined;
      const multi = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
      return multi ? `${name}/${rel}` : rel;
    }
  }
  return undefined;
}

export class RevisionProvider implements vscode.TextDocumentContentProvider {
  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const { root, ref, repoPath } = parseRevUri(uri);
    if (!ref) return '';
    if (!confineRepoPath(root, repoPath)) throw new UserError(`"${repoPath}" is outside the workspace or blocked.`);
    try {
      return await showFile(root, ref, repoPath);
    } catch {
      return '';
    }
  }
}
