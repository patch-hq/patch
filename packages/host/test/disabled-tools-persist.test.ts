// spec/02 § Tools switched off: the tools a person switched off for a chat stay off on every turn,
// whoever starts it, across a restart, and in what the chat starts.

import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { chatStateFromMeta } from '../src/chatState.js';
import { buildControl } from '../src/control/app.js';
import { MemoryJobsStore } from '../src/jobs-interface.js';
import { handleSpawn, handleSpawnRequest, type SpawnServices } from '../src/link/spawnRequest.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { createRemoteHost } from '../src/link/remoteHost.js';
import type { SendInputOptions } from '../src/sendOptions.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { chatAuth, testControlDeps } from './helpers/controlDeps.js';
import { testGate } from './helpers/gate.js';
import { serverAsksRig } from './helpers/server-asks.js';
import { withSessions } from './support/sessions.js';

const logger = pino({ level: 'silent' });
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

async function setup() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-tools-off-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(mkdtempSync(join(tmpdir(), 'patch-tools-off-home-')));
  const sdk = createMockSdkBackend();
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [],
  });
  const chatId = await daemon.spawner.spawn({ folder, permissionMode: 'default' });
  const send = async (over: Partial<SendInputOptions>) => {
    sdk.enqueue([{ type: 'result', sessionId: 's1' }]);
    await daemon.intake.sendInput({ chatId, message: 'go', localId: `L${++id}`, ...over });
    await settle();
  };
  const off = () => sdk.lastOptions()?.disabledTools ?? [];
  await send({ fromUser: true, disabledTools: ['Bash'] });
  expect(off()).toEqual(['Bash']);
  return { daemon, metaStore, sdk, events, folder, chatId, send, off };
}

describe('a chat’s switched-off tools', () => {
  it('stay off when a wake, a job, another chat or another device starts the turn', async () => {
    const { daemon, sdk, chatId, send, off } = await setup();
    sdk.enqueue([{ type: 'result', sessionId: 's1' }]);
    await daemon.wakes.deliver(chatId, 'wake up');
    await settle();
    expect(off()).toEqual(['Bash']);
    await send({ jobTrigger: true });
    expect(off()).toEqual(['Bash']);
    await send({ origin: 'machine', fromAgent: true });
    expect(off()).toEqual(['Bash']);
    await send({ fromUser: true });
    expect(off()).toEqual(['Bash']);
  });

  it('change only by a person’s message, whatever list anything else carries', async () => {
    const { send, off, events } = await setup();
    await send({ origin: 'machine', disabledTools: [] });
    await send({ jobTrigger: true, disabledTools: [] });
    await send({ from: { chatId: 'other', title: 'Other' }, disabledTools: [] });
    expect(off()).toEqual(['Bash']);
    await send({ fromUser: true, disabledTools: [] });
    expect(off()).toEqual([]);
    const reported = events.flatMap((e) => (e.type === 'chat.state' ? [e.disabledTools] : []));
    expect(reported).toContainEqual(['Bash']);
    expect(reported.at(-1)).toEqual([]);
  });

  it('survive a host restart', async () => {
    const { metaStore, chatId } = await setup();
    expect(chatStateFromMeta(metaStore.read(chatId)!).disabledTools).toEqual(['Bash']);
  });

  it('are named to the host it spawns a chat on', async () => {
    const { daemon, folder, chatId } = await setup();
    const frames: WireEvent[] = [];
    const rig = serverAsksRig({
      onSend: (e) => {
        frames.push(e);
        if (e.type === 'patch.spawn')
          rig.deliver({
            type: 'patch.spawn.response',
            requestId: e.requestId,
            ok: true,
            chatId: 'far',
          });
      },
    });
    const remote = createRemoteHost({
      asks: rig.asks,
      hostId: 'd1',
      configuredServerUrl: 'https://patch.example',
      logger,
      isRestricted: () => false,
    });
    const app = await buildControl(
      testControlDeps({
        localKey: 'local-secret',
        daemon,
        gate: testGate('approve'),
        jobs: new MemoryJobsStore({ now: () => 0 }),
        spawnViaServer: remote.spawnViaServer,
      }),
    );
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/spawn',
        headers: chatAuth(chatId),
        payload: { folder, host: 'host-b', prompt: 'go' },
      });
      expect(res.statusCode).toBe(200);
      expect(frames).toMatchObject([{ type: 'patch.spawn', disabledTools: ['Bash'] }]);
    } finally {
      await app.close();
    }
  });

  it('are off from the first turn of a chat another host’s chat spawned here', async () => {
    const { daemon, metaStore, folder, sdk, off } = await setup();
    sdk.enqueue([{ type: 'result', sessionId: 's2' }]);
    const answered = new Promise<WireEvent>((resolve) =>
      handleSpawn(
        {
          type: 'patch.spawn',
          sourceChatId: 'far-parent',
          hostId: 'd1',
          folder,
          prompt: 'go',
          requestId: 'r1',
          disabledTools: ['Write'],
        },
        { daemon, logger, heldAccounts: () => [] } as unknown as SpawnServices,
        resolve,
      ),
    );
    const answer = await answered;
    if (answer.type !== 'patch.spawn.response' || !answer.chatId) throw new Error('not spawned');
    await settle();
    expect(metaStore.read(answer.chatId)?.disabledTools).toEqual(['Write']);
    expect(off()).toEqual(['Write']);
  });

  it('are off from the first turn of a chat the server starts for a job or as a continuation', async () => {
    const { daemon, metaStore, folder, sdk, off } = await setup();
    sdk.enqueue([{ type: 'result', sessionId: 's2' }]);
    await handleSpawnRequest(
      {
        type: 'chat.spawn_request',
        hostId: 'd1',
        folder,
        chatId: 'started',
        prompt: 'go',
        localId: 'l-started',
        disabledTools: ['Write'],
      },
      { daemon, logger, heldAccounts: () => [] } as unknown as SpawnServices,
      () => undefined,
    );
    await settle();
    expect(metaStore.read('started')?.disabledTools).toEqual(['Write']);
    expect(off()).toEqual(['Write']);
  });

  it('stay off in a subagent spun off into its own chat', async () => {
    const { daemon, metaStore, sdk, chatId } = await setup();
    sdk.enqueue([{ type: 'result', sessionId: 's3' }]);
    const { id } = await daemon.delegates.prepare({ parentChatId: chatId, prompt: 'task' }).run();
    daemon.delegates.spinOff(chatId, id);
    expect(metaStore.read(id)?.disabledTools).toEqual(['Bash']);
  });

  it('stay off in a subagent an older host stored them on', async () => {
    const { metaStore, chatId } = await setup();
    const { disabledTools: _d, ...meta } = metaStore.read(chatId)!;
    const subagent = { parentChatId: 'p', label: 'a', disallowedTools: ['Bash'] };
    expect(chatStateFromMeta({ ...meta, subagent }).disabledTools).toEqual(['Bash']);
  });
});
