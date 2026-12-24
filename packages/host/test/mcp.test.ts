// The MCP child's UDS shim (`udsRequest`) and its stdio server. We exercise
// the network round-trip from the MCP-child side without involving the full
// McpServer transport (that is tested upstream by the MCP SDK).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { udsRequest, runPatchToolsServerStdio } from '../src/mcp.js';
import { testChatToken } from './helpers/controlDeps.js';

// The socket is gated as a whole (spec/02 § Control IPC): the MCP child
// presents its chat's token as a Bearer on every call.

describe('udsRequest — raw UDS transport edge cases', () => {
  it('resolves undefined for a 200 with an empty body', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-mcp-uds-'));
    const socketPath = join(home, 'raw.sock');
    const server = createServer((_req, res) => {
      res.writeHead(200);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      const result = await udsRequest(socketPath, { method: 'GET', path: '/anything' });
      expect(result).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('rejects with a clear message for a 200 with malformed JSON', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-mcp-uds-'));
    const socketPath = join(home, 'raw.sock');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{not valid json');
    });
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));
    try {
      await expect(udsRequest(socketPath, { method: 'GET', path: '/anything' })).rejects.toThrow(
        /bad JSON from host/,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('runPatchToolsServerStdio', () => {
  const NAMES = ['PATCH_HOST_SOCKET', 'PATCH_CHAT_BEARER'] as const;
  const savedEnv = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

  beforeEach(() => {
    process.env['PATCH_HOST_SOCKET'] = '/tmp/does-not-matter.sock';
    process.env['PATCH_CHAT_BEARER'] = testChatToken('some-chat');
  });
  afterEach(() => {
    for (const n of NAMES) {
      if (savedEnv[n] === undefined) delete process.env[n];
      else process.env[n] = savedEnv[n];
    }
  });

  // A child with no token was not started inside a chat's agent, and every
  // call it made would be refused. Failing here puts the reason where it is legible.
  it('throws when PATCH_CHAT_BEARER is missing (NO FALLBACK)', async () => {
    delete process.env['PATCH_CHAT_BEARER'];
    await expect(runPatchToolsServerStdio()).rejects.toThrow(/PATCH_CHAT_BEARER/);
  });

  it('throws when the host socket env is missing (NO FALLBACK)', async () => {
    delete process.env['PATCH_HOST_SOCKET'];
    await expect(runPatchToolsServerStdio()).rejects.toThrow(/PATCH_HOST_SOCKET/);
  });

  it('builds the server and connects a stdio transport when both env vars are set', async () => {
    // Mock ONLY the stdio transport's `start`/`close`/send plumbing — real
    // stdin/stdout in a test process is not a pipe we want a live MCP server
    // parked on. `server.connect(transport)` just calls `transport.start()`
    // and wires message handlers; it does not block waiting for input, so a
    // minimal stub that resolves immediately is enough to prove the wiring
    // (env parsing -> buildPatchToolsServer -> new StdioServerTransport ->
    // server.connect) runs end-to-end without touching real process streams.
    const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
    const startSpy = vi
      .spyOn(StdioServerTransport.prototype, 'start')
      .mockImplementation(async () => undefined);
    const closeSpy = vi
      .spyOn(StdioServerTransport.prototype, 'close')
      .mockImplementation(async () => undefined);
    // The server asks the host for the user's tool-description edits as it starts.
    const home = mkdtempSync(join(tmpdir(), 'patch-mcp-stdio-'));
    const socketPath = join(home, 'host.sock');
    const seen: string[] = [];
    const bearers: string[] = [];
    const host = createServer((req, res) => {
      seen.push(`${req.method ?? ''} ${req.url ?? ''}`);
      bearers.push(req.headers.authorization ?? '');
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/internal/browser/tabs' ? '{"tabs":[]}' : '{}');
    });
    await new Promise<void>((resolve) => host.listen(socketPath, resolve));
    process.env['PATCH_HOST_SOCKET'] = socketPath;
    try {
      await runPatchToolsServerStdio();
      expect(startSpy).toHaveBeenCalledTimes(1);
      expect(seen).toEqual(['GET /internal/tool-prompts', 'GET /internal/browser/tabs']);
      const bearer = `Bearer ${testChatToken('some-chat')}`;
      expect(bearers).toEqual([bearer, bearer]);
    } finally {
      await new Promise<void>((resolve) => host.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
      startSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
});
