#!/usr/bin/env node
// One chat's way into a shared MCP server (`sharedMcp.ts`): an ordinary stdio MCP server that
// forwards each message to the host's pool over its Unix socket. The agent starts it with
// the server's id in its environment, which is what lets it in.

import { POOL_ID_ENV, runPoolProxy } from '../mcpPoolProxy.js';

const socketPath = process.argv[2];
const id = process.env[POOL_ID_ENV];
if (!socketPath || !id) {
  console.error(`usage: ${POOL_ID_ENV}=<server id> mcp-pool-proxy <socket>`);
  process.exit(64);
}
runPoolProxy({ socketPath, id, input: process.stdin, output: process.stdout }).catch(
  (err: unknown) => {
    console.error('[mcp-pool-proxy] fatal:', err);
    process.exit(1);
  },
);
