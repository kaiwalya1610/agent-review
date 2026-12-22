#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { homeDir, setPreference } from './bridgeClient.js';
import { createServer, SERVER_NAME, SERVER_VERSION } from './tools.js';

// stdout is the MCP channel in stdio mode: everything human-readable goes to stderr.
const log = (...a: unknown[]) => console.error(`[${SERVER_NAME}]`, ...a);

const USAGE = `Usage:
  cursor-walkthrough-mcp stdio [--workspace <name>]
      For Claude Desktop, Cursor/Claude Code, or OpenAI tunnel-client --mcp-command.
  cursor-walkthrough-mcp http [--port 8787] [--host 127.0.0.1] [--secret <s> | --no-secret] [--workspace <name>]
      Streamable HTTP for ChatGPT developer mode (expose via a tunnel).
      Endpoint: http://<host>:<port>/mcp/<secret>  (secret is generated once and stored in ~/.cursor-walkthrough/http-secret)`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function loadSecret(explicit?: string): string {
  if (explicit) return explicit;
  if (process.env.CW_HTTP_SECRET) return process.env.CW_HTTP_SECRET;
  const file = path.join(homeDir(), 'http-secret');
  try {
    const s = fs.readFileSync(file, 'utf8').trim();
    if (s.length >= 32) return s;
  } catch {
    /* create below */
  }
  const s = crypto.randomBytes(24).toString('base64url');
  fs.mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, s + '\n', { mode: 0o600 });
  return s;
}

async function runStdio(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
  log(`v${SERVER_VERSION} ready on stdio`);
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 4_000_000) req.destroy(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function runHttp(args: string[]): Promise<void> {
  const port = Number(flag(args, '--port') ?? process.env.PORT ?? 8787);
  const host = flag(args, '--host') ?? '127.0.0.1';
  const secret = args.includes('--no-secret') ? '' : loadSecret(flag(args, '--secret'));
  const mcpPath = secret ? `/mcp/${secret}` : '/mcp';

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    if (url.pathname !== mcpPath) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    if (req.method !== 'POST') {
      // Stateless server: no standalone SSE stream and no sessions to delete.
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json' }).end(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }),
      );
      return;
    }
    let body: unknown;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }),
      );
      return;
    }
    // Stateless mode: a fresh server + transport per request (window choice is process-global).
    const server = createServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      log('request failed:', e);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' }).end(
          JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null }),
        );
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, host, resolve);
  });
  const actualPort = (httpServer.address() as { port: number }).port;
  log(`v${SERVER_VERSION} listening (Streamable HTTP)`);
  if (secret) log('Authenticated endpoint ready (secret stored in CW_HOME/http-secret; never logged).');
  if (host !== '127.0.0.1' && host !== 'localhost') log('WARNING: bound to a non-loopback address; anyone on the network who knows the URL can read your workspace.');
  // Non-secret machine-readable ready line (never emits the secret path).
  console.error(`MCP_READY=${JSON.stringify({ host, port: actualPort })}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const mode = args[0] && !args[0].startsWith('-') ? args[0] : 'stdio';
  const ws = flag(args, '--workspace');
  if (ws) setPreference(ws);

  if (args.includes('--help') || args.includes('-h')) {
    console.error(USAGE);
    return;
  }
  if (mode === 'stdio') return runStdio();
  if (mode === 'http') return runHttp(args);
  console.error(USAGE);
  process.exit(2);
}

main().catch((e) => {
  log('fatal:', e);
  process.exit(1);
});
