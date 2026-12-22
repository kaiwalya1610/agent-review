import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { GitError } from './git';
import { UserError } from './paths';

export function homeDir(): string {
  return process.env.CW_HOME || path.join(os.homedir(), '.cursor-walkthrough');
}

export interface RegistryEntry {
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
}

/** One JSON file per Cursor window (extension host) under ~/.cursor-walkthrough/bridges/. */
export class Registry {
  private readonly file: string;
  private entry: RegistryEntry | undefined;

  constructor() {
    const dir = path.join(homeDir(), 'bridges');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, `${process.pid}.json`);
  }

  get path(): string {
    return this.file;
  }

  write(entry: RegistryEntry): void {
    this.entry = entry;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  update(patch: Partial<RegistryEntry>): void {
    if (this.entry) this.write({ ...this.entry, ...patch });
  }

  remove(): void {
    if (!this.entry) return;
    try {
      // Only remove the registry record if it still belongs to this exact host instance.
      const disk = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<RegistryEntry>;
      const sameOwner = this.entry.windowId
        ? disk.windowId === this.entry.windowId
        : disk.token === this.entry.token && disk.startedAt === this.entry.startedAt;
      if (!sameOwner) return;
      fs.unlinkSync(this.file);
    } catch {
      /* already gone or replaced */
    }
  }
}

type Handler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

/** Loopback-only JSON-RPC-ish server. Every call needs the per-window token. */
export class BridgeServer {
  readonly token = crypto.randomBytes(32).toString('hex');
  private server: http.Server | undefined;
  port = 0;

  constructor(private readonly handler: Handler, private readonly log: (msg: string) => void) {}

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => void this.handle(req, res));
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.port = (server.address() as { port: number }).port;
        this.server = server;
        resolve(this.port);
      });
    });
  }

  stop(): void {
    this.server?.close();
  }

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // Browsers always send Origin on cross-site POSTs; the MCP server never does.
    if (req.headers.origin) return this.send(res, 403, { ok: false, error: 'Forbidden' });
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return this.send(res, 403, { ok: false, error: 'Forbidden host' });

    if (req.method === 'GET' && req.url === '/health') return this.send(res, 200, { ok: true });
    if (req.method !== 'POST' || req.url !== '/rpc') return this.send(res, 404, { ok: false, error: 'Not found' });

    const given = Buffer.from(String(req.headers['x-bridge-token'] ?? ''));
    const want = Buffer.from(this.token);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      return this.send(res, 401, { ok: false, error: 'Bad token' });
    }

    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2_000_000) return this.send(res, 413, { ok: false, error: 'Body too large' });
    }
    let body: { method?: string; params?: Record<string, unknown> };
    try {
      body = JSON.parse(raw || '{}');
    } catch {
      return this.send(res, 400, { ok: false, error: 'Invalid JSON' });
    }
    const method = String(body.method ?? '');
    const started = Date.now();
    try {
      const result = await this.handler(method, body.params ?? {});
      this.log(`${method} ok (${Date.now() - started}ms)`);
      this.send(res, 200, { ok: true, result });
    } catch (e) {
      const msg = e instanceof UserError || e instanceof GitError ? e.message : `Internal error in ${method}: ${(e as Error).message}`;
      this.log(`${method} failed: ${(e as Error).stack ?? msg}`);
      this.send(res, 200, { ok: false, error: msg });
    }
  }
}
