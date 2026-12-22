#!/usr/bin/env node
// Quick connectivity check without any AI client:
//   CW_HOME=/tmp/test-cw CW_WINDOW_ID=<id> node walkthrough/scripts/smoke.mjs ide_status
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [tool = 'ide_status', json = '{}'] = process.argv.slice(2);
const expectedWindowId = process.env.CW_WINDOW_ID || '';

// Explicitly pass CW_HOME (StdioClientTransport's default env allowlist omits it).
const childEnv = { ...process.env };
if (process.env.CW_HOME) childEnv.CW_HOME = process.env.CW_HOME;

const client = new Client({ name: 'smoke', version: '0' });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, 'server', 'dist', 'index.js'), 'stdio'],
    env: childEnv,
    stderr: 'ignore',
  }),
);

if (expectedWindowId) {
  const listRes = await client.callTool({ name: 'list_windows', arguments: {} });
  const listText = listRes.content.map((c) => c.text).join('\n');
  if (!listText.includes(expectedWindowId)) {
    console.error(`Expected window_id "${expectedWindowId}" not found; failing closed.`);
    await client.close();
    process.exit(1);
  }
}

const r = await client.callTool({ name: tool, arguments: JSON.parse(json) });
console.log(r.content.map((c) => c.text).join('\n'));
await client.close();
process.exit(r.isError ? 1 : 0);
