import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/** An error whose message is safe and useful to show to the assistant. */
export class UserError extends Error {}

export const EXCLUDE_GLOB =
  '**/{node_modules,.git,dist,build,out,.next,.nuxt,.venv,venv,env,__pycache__,.mypy_cache,.pytest_cache,.ruff_cache,target,coverage,.turbo,.cache,.idea,.gradle,Pods,.worktrees,.*/worktrees}/**';

/** Copies of the project that coding agents check out inside it, such as .claude/worktrees. */
export const inWorktree = (rel: string): boolean => /(^|\/)(\.worktrees|\.[^/]+\/worktrees)\//.test(rel);

const DENIED: RegExp[] = [
  /(^|\/)\.(ssh|aws|gnupg|azure|kube|docker)(\/|$)/i,
  /(^|\/)\.git\//,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|asc|gpg)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i,
  /(^|\/)\.(npmrc|netrc|pypirc|pgpass)$/i,
  /(^|\/)(credentials|secrets?|service[-_]?account)[^/]*\.(json|ya?ml|toml|ini)$/i,
];

export interface ResolvedPath {
  uri: vscode.Uri;
  abs: string;
  /** Path shown to the assistant: workspace-relative, forward slashes. */
  rel: string;
}

function folders(): vscode.WorkspaceFolder[] {
  const all = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
  if (all.length === 0) throw new UserError('No folder is open in this Cursor window. Open the project folder first.');
  return all;
}

function realRoots(): { folder: vscode.WorkspaceFolder; root: string }[] {
  return folders().map((folder) => {
    let root = folder.uri.fsPath;
    try {
      root = fs.realpathSync(root);
    } catch {
      /* keep as-is */
    }
    return { folder, root };
  });
}

/** The user's extra deny patterns, compiled once; watchCaches() drops them when the setting changes. */
let extraCache: RegExp[] | undefined;

function extraDenied(): RegExp[] {
  if (extraCache) return extraCache;
  const raw = vscode.workspace.getConfiguration('cursorWalkthrough').get<string[]>('extraDeniedPatterns') ?? [];
  const out: RegExp[] = [];
  for (const p of raw) {
    try {
      out.push(new RegExp(p, 'i'));
    } catch {
      /* ignore invalid user regex */
    }
  }
  return (extraCache = out);
}

/** Called once per file in workspace scans, so it must stay cheap: no settings read, no regex compile. */
export function isDenied(rel: string): boolean {
  const posix = rel.split(path.sep).join('/');
  const base = path.posix.basename(posix);
  if (/^\.env(\..+)?$/i.test(base) && !/\.(example|sample|template|dist)$/i.test(base)) return true;
  return DENIED.some((re) => re.test(posix)) || extraDenied().some((re) => re.test(posix));
}

/**
 * File listings by glob. The assistant calls search_code, list_files and friends many times in a row
 * while planning, and each one used to re-list the whole workspace. A listing is kept until a file is
 * created or deleted (watchCaches), with a time limit in case the watcher misses an event.
 */
const LIST_TTL_MS = 60_000;
const listCache = new Map<string, { at: number; files: Promise<vscode.Uri[]> }>();

/** findFiles with the usual excludes, from the cache when it is fresh. Treat the result as read-only. */
export function findFilesCached(glob: string, max: number): Promise<vscode.Uri[]> {
  const key = `${max}\0${glob}`;
  const hit = listCache.get(key);
  if (hit && Date.now() - hit.at < LIST_TTL_MS) return hit.files;
  const files = Promise.resolve(vscode.workspace.findFiles(glob, EXCLUDE_GLOB, max));
  files.catch(() => listCache.delete(key));
  listCache.set(key, { at: Date.now(), files });
  return files;
}

/** Keeps the caches above honest: call once on activation and dispose with the extension. */
export function watchCaches(): vscode.Disposable {
  const dropLists = () => listCache.clear();
  const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
  return vscode.Disposable.from(
    watcher,
    watcher.onDidCreate(dropLists),
    watcher.onDidDelete(dropLists),
    vscode.workspace.onDidChangeWorkspaceFolders(dropLists),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('cursorWalkthrough.extraDeniedPatterns')) extraCache = undefined;
      if (e.affectsConfiguration('files.exclude') || e.affectsConfiguration('search.exclude')) dropLists();
    }),
  );
}

/** Workspace-relative display path for any URI inside the workspace. Rejects outside URIs when confined. */
export function toRel(uri: vscode.Uri): string {
  const multi = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return uri.fsPath;
  const rel = path.relative(folder.uri.fsPath, uri.fsPath).split(path.sep).join('/');
  return multi ? `${folder.name}/${rel}` : rel;
}

/** Verify a URI resolves inside an open workspace folder (after symlink resolution) and is not denied. */
export function assertInWorkspace(uri: vscode.Uri): { abs: string; rel: string } {
  if (uri.scheme !== 'file') throw new UserError('Only workspace files can be accessed.');
  const roots = realRoots();
  let real: string;
  try {
    real = fs.realpathSync(uri.fsPath);
  } catch {
    throw new UserError(`File not found: "${uri.fsPath}".`);
  }
  const owner = roots.find(({ root }) => within(root, real));
  if (!owner) throw new UserError('Path is outside the open workspace folders.');
  const relInside = path.relative(owner.root, real).split(path.sep).join('/');
  if (isDenied(relInside)) throw new UserError(`Access to "${relInside}" is blocked.`);
  const multi = roots.length > 1;
  return { abs: real, rel: multi ? `${owner.folder.name}/${relInside}` : relInside };
}

function within(root: string, p: string): boolean {
  return p === root || p.startsWith(root + path.sep);
}

/**
 * Resolve a path given by the assistant. Accepts workspace-relative paths ("src/app.ts"),
 * multi-root prefixed paths ("api/src/app.ts") or absolute paths inside the workspace.
 * Symlinks are resolved so nothing outside the open folders can be reached.
 */
export function resolvePath(input: string): ResolvedPath {
  if (!input || typeof input !== 'string') throw new UserError('A file path is required.');
  const cleaned = input.trim().replace(/^\.\//, '').replace(/\\/g, '/');
  const roots = realRoots();

  const candidates: string[] = [];
  if (path.isAbsolute(cleaned)) {
    candidates.push(cleaned);
  } else {
    for (const { folder, root } of roots) {
      const prefix = folder.name + '/';
      if (cleaned.startsWith(prefix)) candidates.push(path.join(root, cleaned.slice(prefix.length)));
    }
    for (const { root } of roots) candidates.push(path.join(root, cleaned));
  }

  let sawOutside = false;
  for (const cand of candidates) {
    let real: string;
    try {
      real = fs.realpathSync(cand);
    } catch {
      continue;
    }
    const owner = roots.find(({ root }) => within(root, real));
    if (!owner) {
      sawOutside = true;
      continue;
    }
    const uri = vscode.Uri.file(real);
    const rel = toRel(uri);
    if (isDenied(path.relative(owner.root, real))) {
      throw new UserError(`Access to "${rel}" is blocked (looks like a secret/credential file).`);
    }
    if (fs.statSync(real).isDirectory()) throw new UserError(`"${rel}" is a directory, not a file. Use list_files.`);
    return { uri, abs: real, rel };
  }
  if (sawOutside) throw new UserError(`"${input}" is outside the open workspace folders.`);
  throw new UserError(`File not found: "${input}".`);
}

/** Suggest workspace files with the same basename (used to make "file not found" recoverable). */
export async function suggestSimilar(input: string): Promise<string[]> {
  const base = path.posix.basename(input.replace(/\\/g, '/'));
  if (!base) return [];
  const found = await vscode.workspace.findFiles(`**/${base}`, EXCLUDE_GLOB, 8);
  return found.map(toRel).filter((r) => !isDenied(r));
}
