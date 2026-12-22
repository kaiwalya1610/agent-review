import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export function homeDir(): string {
  return process.env.CW_HOME || path.join(os.homedir(), '.cursor-walkthrough');
}

export interface Bridge {
  pid: number;
  port: number;
  token: string;
  app: string;
  workspaceFolders: string[];
  startedAt: number;
  focusedAt: number;
  windowId?: string;
  protocolVersion?: number;
  capabilities?: string[];
  file: string;
}

export class BridgeError extends Error {}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** All live Cursor windows running the bridge extension, most recently focused first. */
export function listBridges(): Bridge[] {
  const dir = path.join(homeDir(), 'bridges');
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Bridge[] = [];
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const b = { ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Omit<Bridge, 'file'>), file };
      if (!alive(b.pid)) {
        fs.rmSync(file, { force: true });
        continue;
      }
      out.push(b);
    } catch {
      /* partially written or corrupt; skip */
    }
  }
  return out.sort((a, b) => b.focusedAt - a.focusedAt || b.startedAt - a.startedAt);
}

let preference: string | undefined = process.env.CW_WORKSPACE || undefined;

/** Pin a window by workspace path/folder name substring or pid. `undefined` = follow focus. */
export function setPreference(p: string | undefined): void {
  preference = p;
}

export function getPreference(): string | undefined {
  return preference;
}

function matches(b: Bridge, pref: string): boolean {
  if (String(b.pid) === pref) return true;
  const needle = pref.toLowerCase();
  return b.workspaceFolders.some((f) => f.toLowerCase() === needle || path.basename(f).toLowerCase() === needle || f.toLowerCase().includes(needle));
}

export function pickBridge(): Bridge {
  const all = listBridges();
  if (all.length === 0) {
    throw new BridgeError(
      'Cursor is not connected. Open Cursor with the "Cursor Walkthrough Bridge" extension installed and a project folder open.',
    );
  }
  if (preference) {
    const hit = all.find((b) => matches(b, preference!));
    if (hit) return hit;
    throw new BridgeError(
      `No open Cursor window matches "${preference}". Open windows: ${all.map((b) => b.workspaceFolders.join(', ') || '(no folder)').join(' | ')}. Call use_window with "auto" to follow focus.`,
    );
  }
  // Windows without a folder (e.g. Cursor's Agents window) can't show code; only use one as a last resort.
  return all.find((b) => b.workspaceFolders.length > 0) ?? all[0];
}

function post(b: Bridge, body: string, timeoutMs: number): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: b.port,
        path: '/rpc',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-bridge-token': b.token },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new BridgeError(`Bridge returned HTTP ${res.statusCode} with a non-JSON body.`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new BridgeError(`Cursor did not answer within ${timeoutMs / 1000}s.`)));
    req.on('error', reject);
    req.end(body);
  });
}

function removeIfStillOwned(b: Bridge): void {
  try {
    const disk = JSON.parse(fs.readFileSync(b.file, 'utf8')) as Partial<Bridge>;
    const sameOwner = b.windowId
      ? disk.windowId === b.windowId
      : disk.pid === b.pid && disk.token === b.token && disk.startedAt === b.startedAt;
    if (sameOwner) fs.rmSync(b.file, { force: true });
  } catch {
    /* already gone or replaced */
  }
}

async function sendToBridge(b: Bridge, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  const body = JSON.stringify({ method, params });
  let res;
  try {
    res = await post(b, body, timeoutMs);
  } catch (e) {
    if (e instanceof BridgeError) throw e;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET') {
      removeIfStillOwned(b);
      throw new BridgeError('That Cursor window just closed or reloaded. Try again in a moment.');
    }
    throw new BridgeError(`Could not reach Cursor: ${(e as Error).message}`);
  }
  if (!res.ok) throw new BridgeError(res.error ?? 'Unknown bridge error');
  return res.result;
}

/** Call an IDE action in the selected Cursor window. Throws BridgeError with an assistant-readable message. */
export async function callBridge(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
  return sendToBridge(pickBridge(), method, params, timeoutMs);
}

/** Call an exact window by window_id; never falls back to focus or global preference. */
export async function callBridgeExact(
  windowId: string,
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 30_000,
): Promise<unknown> {
  if (!windowId || typeof windowId !== 'string') {
    throw new BridgeError('An explicit window_id is required.');
  }
  const hit = listBridges().find((b) => b.windowId === windowId);
  if (!hit) {
    throw new BridgeError(`No live window matches window_id "${windowId}". Refusing to fall back to another window.`);
  }
  return sendToBridge(hit, method, params, timeoutMs);
}
