// What an MCP server says about itself at connect is kept (BUILD-PLAN § 2, capture point 5): Patch's
// own client used to drop the `instructions` field.

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServerConfig } from '@patch/wire';
import { afterEach, describe, expect, it } from 'vitest';
import {
  connectMcpClient,
  forgetMcpInstructions,
  mcpServerInstructions,
} from '../../src/mcpClient.js';

const server = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'instructions-mcp-server.mjs',
);
afterEach(() => forgetMcpInstructions());

const spec = (name: string, arg: string): McpServerConfig => ({
  name,
  enabled: true,
  voice: false,
  voiceOff: [],
  command: process.execPath,
  args: [server, arg],
  env: {},
});

describe('connectMcpClient', () => {
  it('keeps the instructions a server gives at connect, by server name', async () => {
    const client = await connectMcpClient(spec('docs', 'with'), { timeoutMs: 15_000 });
    try {
      expect(mcpServerInstructions()).toEqual({ docs: 'Search before you answer.' });
    } finally {
      await client.close();
    }
  });

  it('records that a server gave none, which is not the same as never having connected', async () => {
    const client = await connectMcpClient(spec('quiet', 'none'), { timeoutMs: 15_000 });
    try {
      expect(mcpServerInstructions()).toEqual({ quiet: null });
      expect('never-connected' in mcpServerInstructions()).toBe(false);
    } finally {
      await client.close();
    }
  });
});
