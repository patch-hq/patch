// What the AGENT sees when a spawn fails (spec/03 § Cross-chat tools).
//
// The live defect ended here: `mcp__patch__patch_spawn` returned
// `{"host":"host-logged-out","created":"remote"}` for a spawn the target had
// refused. The tool result IS the agent's only view, so it has to carry the
// failure — named host, real reason — not a success shape.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { RemoteSpawnError } from '../src/control/errors.js';
import { testGate } from './helpers/gate.js';
import { testControlDeps, testChatToken } from './helpers/controlDeps.js';
import { loopbackServer } from './helpers/loopbackServer.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { createMetaStore } from '../src/meta.js';
import { buildPatchToolsServer } from '../src/mcp.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const LOCAL_KEY = 'test-local-key';
const silent = pino({ level: 'silent' });

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}

describe('patch_spawn as the agent sees it', () => {
  const home = mkdtempSync(join(tmpdir(), 'patch-mcp-spawn-err-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-mcp-spawn-folder-')));
  let spawned = 0;
  const socketPath = join(home, 'host.sock');
  const daemon = new Daemon({
    hostId: 'host-a',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: silent,
    generateChatId: () => (spawned++ === 0 ? 'caller-1' : `chat-${spawned}`),
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;

  beforeAll(async () => {
    await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    app = await buildControl(
      testControlDeps({
        localKey: LOCAL_KEY,
        daemon,
        jobs: new MemoryJobsStore(),
        gate: testGate('approve'),
        spawnViaServer: async (req) => {
          if (req.host === 'host-logged-out') {
            throw new RemoteSpawnError(
              'no_model_catalogue',
              `patch_spawn: host ${req.host} refused: host ${req.host} has never read a model catalogue, so it has no last-used model`,
            );
          }
          return req.host === 'host-b'
            ? { chatId: 'chat-on-b' }
            : loopbackServer(daemon).spawnViaServer(req);
        },
      }),
    );
    await app.listen({ path: socketPath });
    const server = buildPatchToolsServer({
      hostSocketPath: socketPath,
      chatToken: testChatToken('caller-1'),
    });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test', version: '0.0.0' });
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
  });

  afterAll(async () => {
    await client?.close();
    await app?.close();
  });

  it('a refused cross-host spawn is a tool ERROR naming the host and the reason', async () => {
    const res = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder, host: 'host-logged-out' },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    const text = res.content.map((c) => c.text).join('\n');
    expect(text).toContain('host-logged-out');
    expect(text).toContain('no chat was created');
    expect(text).toContain('never read a model catalogue');
    // The old silent-success shape must be gone.
    expect(text).not.toContain('"created":"remote"');
  });

  it('a successful cross-host spawn still returns the chat it made', async () => {
    const res = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder, host: 'host-b' },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text)).toEqual({
      host: 'host-b',
      chatId: 'chat-on-b',
      link: 'patch://chats/chat-on-b',
    });
  });

  it('a spawn naming no host returns the new chatId on this host', async () => {
    const res = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(res.content[0]!.text) as { chatId: string; host: string };
    expect(body.host).toBe('host-a');
    expect(daemon.chatState.has(body.chatId)).toBe(true);
  });

  it('a spawn into a folder that does not exist is an error, not a fake chat', async () => {
    const res = (await client.callTool({
      name: 'patch_spawn',
      arguments: { folder: '/no/such-folder-99' },
    })) as ToolResult;
    expect(res.isError).toBe(true);
    const text = res.content.map((c) => c.text).join('\n');
    expect(text).toContain('no chat was created');
    expect(text).toContain('/no/such-folder-99');
  });
});
