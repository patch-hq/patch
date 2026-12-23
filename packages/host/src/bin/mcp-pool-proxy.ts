#!/usr/bin/env node
// One chat's way into a shared MCP server (`sharedMcp.ts`): an ordinary stdio MCP server that
// forwards each message to the host's pool over its Unix socket. The agent starts it; the socket's
// private folder is what lets it in, so no address or token is worth reading off a process list.

import { runPoolProxy } from '../mcpPoolProxy.js';

const [socketPath, id] = process.argv.slice(2);
if (!socketPath || !id) {
  console.error('usage: mcp-pool-proxy <socket> <server id>');
  process.exit(64);
}
runPoolProxy({ socketPath, id, input: process.stdin, output: process.stdout }).catch(
  (err: unknown) => {
    console.error('[mcp-pool-proxy] fatal:', err);
    process.exit(1);
  },
);
