import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { StartRefused } from '../src/chat/confinement.js';
import type { SdkPermissionMode } from '../src/chatState.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

async function setup(agentsControlChats: boolean, permissionMode: SdkPermissionMode = 'plan') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'patch-start-')));
  const folder = join(root, 'own');
  const beneath = join(folder, 'pkg');
  const outside = join(root, 'other');
  for (const dir of [beneath, outside]) mkdirSync(dir, { recursive: true });
  const metaStore = createMetaStore(mkdtempSync(join(tmpdir(), 'patch-start-home-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(createMockSdkBackend()),
    ...withAvailability(fakeAccountService()),
    emit: () => undefined,
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    discoverMcpServers: () => [],
    agentsControlChats: () => agentsControlChats,
  });
  const parentChatId = await daemon.spawner.spawn({ folder, permissionMode });
  return { daemon, metaStore, parentChatId, folder, beneath, outside };
}

const watch = { command: 'true', description: 'w', timeoutSec: 5 };

describe('a sub-agent starts under its parent', () => {
  it("takes the parent's mode and folder, and its switched-off tools with the request's", async () => {
    const { daemon, metaStore, parentChatId, folder } = await setup(false);
    daemon.chatState.require(parentChatId).disabledTools = ['Bash'];
    const { id } = await daemon.delegates.create({
      parentChatId,
      prompt: 'task',
      disallowedTools: ['Write', 'Bash'],
    });
    expect(metaStore.read(id)).toMatchObject({
      folder,
      permissionMode: 'plan',
      disabledTools: ['Bash', 'Write'],
      subagent: { parentChatId },
    });
    expect(daemon.disabledTools(id)).toEqual(expect.arrayContaining(['Bash', 'Write']));
  });

  it("runs beneath the parent's folder, and outside it only with the switch", async () => {
    const off = await setup(false);
    const inside = await off.daemon.delegates.create({
      parentChatId: off.parentChatId,
      prompt: 'task',
      folder: off.beneath,
    });
    expect(off.metaStore.read(inside.id)?.folder).toBe(off.beneath);
    await expect(
      off.daemon.delegates.create({
        parentChatId: off.parentChatId,
        prompt: 'task',
        folder: off.outside,
      }),
    ).rejects.toMatchObject({ code: 'agents_control_chats_off' });

    const on = await setup(true);
    const { id } = await on.daemon.delegates.create({
      parentChatId: on.parentChatId,
      prompt: 'task',
      folder: on.outside,
    });
    expect(on.metaStore.read(id)?.folder).toBe(on.outside);
  });
});

describe('a watch starts under its chat', () => {
  it("runs in the chat's folder or beneath it, and outside it only with the switch", async () => {
    const off = await setup(false, 'default');
    const { daemon, parentChatId: chatId } = off;
    expect(daemon.watches.start(chatId, watch).cwd).toBe(off.folder);
    expect(daemon.watches.start(chatId, { ...watch, cwd: 'pkg' }).cwd).toBe(off.beneath);
    expect(() => daemon.watches.start(chatId, { ...watch, cwd: off.outside })).toThrow(
      StartRefused,
    );
    expect(daemon.watches.list(chatId)).toHaveLength(2);

    const on = await setup(true, 'default');
    expect(on.daemon.watches.start(on.parentChatId, { ...watch, cwd: on.outside }).cwd).toBe(
      on.outside,
    );
    for (const d of [off, on]) {
      for (const rec of d.daemon.watches.list(d.parentChatId)) {
        d.daemon.watches.stop(d.parentChatId, rec.taskId);
      }
    }
  });

  it('does not start for a chat or sub-agent whose shell tool is off, nor run again after a reboot', async () => {
    const { daemon, parentChatId, folder } = await setup(true, 'bypassPermissions');
    const { id } = await daemon.delegates.create({
      parentChatId,
      prompt: 'task',
      disallowedTools: ['Bash'],
    });
    daemon.chatState.require(parentChatId).disabledTools = ['Bash'];
    for (const chatId of [parentChatId, id]) {
      expect(() => daemon.watches.start(chatId, watch)).toThrow(
        expect.objectContaining({
          code: 'start_exceeds_parent',
          message: expect.stringContaining('shell tool (Bash) is switched off'),
        }),
      );
      expect(daemon.watches.list(chatId)).toEqual([]);
    }
    // What a reboot asks before it re-runs a watch that started while the tool was on.
    expect(() => daemon.watches.confine(parentChatId, 'true', folder)).toThrow(
      'shell tool (Bash) is switched off',
    );
  });

  it('does not start for a chat in plan mode', async () => {
    const { daemon, parentChatId } = await setup(true);
    expect(() => daemon.watches.start(parentChatId, watch)).toThrow(
      expect.objectContaining({ code: 'start_exceeds_parent' }),
    );
    expect(daemon.watches.list(parentChatId)).toEqual([]);
  });
});
