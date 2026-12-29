import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import pino from 'pino';
import type { SensitiveUse } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import type { SdkPermissionMode } from '../src/chatState.js';
import { digestOf } from '../src/permission/work.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

async function setup(
  permissionMode: SdkPermissionMode = 'plan',
  options: Partial<ConstructorParameters<typeof Daemon>[0]> = {},
) {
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
    ...options,
  });
  const parentChatId = await daemon.spawner.spawn({ folder, permissionMode });
  return { daemon, metaStore, parentChatId, folder, beneath, outside };
}

const watch = { command: 'sleep 5', description: 'w', timeoutSec: 5 };
const uses = (work: { uses: SensitiveUse[] }) => work.uses.map((u) => u.action);

describe('a sub-agent starts under its parent', () => {
  it("takes the parent's mode and folder, and its switched-off tools with the request's", async () => {
    const { daemon, metaStore, parentChatId, folder } = await setup();
    daemon.chatState.require(parentChatId).disabledTools = ['Bash'];
    const work = daemon.delegates.prepare({
      parentChatId,
      prompt: 'task',
      disallowedTools: ['Write', 'Bash'],
    });
    expect(uses(work)).toEqual([]);
    const { id } = await work.run();
    expect(metaStore.read(id)).toMatchObject({
      folder,
      permissionMode: 'plan',
      disabledTools: ['Bash', 'Write'],
      subagent: { parentChatId },
    });
    expect(daemon.disabledTools(id)).toEqual(expect.arrayContaining(['Bash', 'Write']));
  });

  it("runs beneath the parent's folder unasked, and outside it needs leave", async () => {
    const { daemon, metaStore, parentChatId, beneath, outside } = await setup();
    const inFolder = (folder: string) =>
      daemon.delegates.prepare({ parentChatId, prompt: 'task', folder });
    const inside = inFolder(beneath);
    expect(uses(inside)).toEqual([]);
    expect(metaStore.read((await inside.run()).id)?.folder).toBe(beneath);
    const wider = inFolder(outside);
    expect(uses(wider)).toEqual(['start.outside-folder']);
    expect(metaStore.read((await wider.run()).id)?.folder).toBe(outside);
  });

  it('is judged by the model it gets when the request names none', async () => {
    const agentDefaultModel = () => 'openai/gpt-5.5';
    const { daemon, parentChatId } = await setup('default', { agentDefaultModel });
    const { uses: needs } = daemon.delegates.prepare({ parentChatId, prompt: 'task' });
    expect(needs).toMatchObject([
      { action: 'start.wider-mode', subject: { model: 'openai/gpt-5.5', mode: 'default' } },
    ]);
  });

  it('says the model and account it was asked to run on', async () => {
    const { daemon, parentChatId, outside } = await setup();
    const work = daemon.delegates.prepare({
      parentChatId,
      prompt: 'task',
      folder: outside,
      model: 'm',
      preferredAccountId: 'a1',
    });
    expect(work.uses[0]?.subject).toMatchObject({ model: 'm', account: 'a1' });
  });

  it('is the same request when another tool call sends it again', async () => {
    const { daemon, parentChatId, outside } = await setup();
    const from = (callId: string, prompt = 'task') =>
      digestOf(daemon.delegates.prepare({ parentChatId, prompt, folder: outside, callId }));
    expect(from('toolu_1')).toBe(from('toolu_2'));
    expect(from('toolu_1')).not.toBe(from('toolu_1', 'another task'));
  });
});

describe('a watch starts under its chat', () => {
  it("runs in the chat's folder or beneath it unasked, and outside it needs leave", async () => {
    const { daemon, parentChatId: chatId, folder, beneath, outside } = await setup('default');
    const cwds = [];
    for (const [cwd, needs] of [
      [undefined, []],
      ['pkg', []],
      [outside, ['start.outside-folder']],
    ] as const) {
      const work = daemon.watches.prepare(chatId, { ...watch, ...(cwd ? { cwd } : {}) });
      expect(uses(work)).toEqual(needs);
      cwds.push((await work.run()).cwd);
    }
    expect(cwds).toEqual([folder, beneath, outside]);
    for (const rec of daemon.watches.list(chatId)) daemon.watches.stop(chatId, rec.taskId);
  });

  it('needs leave from plan mode, starts nothing before it, and then keeps the mode allowed', async () => {
    const { daemon, parentChatId } = await setup();
    const work = daemon.watches.prepare(parentChatId, watch);
    expect(uses(work)).toEqual(['start.wider-mode']);
    expect(daemon.watches.list(parentChatId)).toEqual([]);
    const rec = await work.run();
    // What a run after a reboot goes by, with the chat still in plan mode.
    expect(rec.approvedMode).toBe('default');
    daemon.watches.stop(parentChatId, rec.taskId);
  });

  it("shows a watch's time limit, what wakes the chat and whether a restart runs it again", async () => {
    const { daemon, parentChatId, outside } = await setup('default');
    const subject = (more: object = {}) =>
      daemon.watches.prepare(parentChatId, { ...watch, cwd: outside, ...more }).uses[0]?.subject;
    // Left out, it runs again.
    expect(subject()).toMatchObject({ timeoutSec: 5, rerunOnReboot: true });
    expect(subject({ rerunOnReboot: false, wakeOnMatch: '^UP' })).toMatchObject({
      rerunOnReboot: false,
      wakeOnMatch: '^UP',
    });
  });

  it('does not start for a chat or sub-agent whose shell tool is off, nor run again after a reboot', async () => {
    const { daemon, parentChatId, folder } = await setup('bypassPermissions');
    const { id } = await daemon.delegates
      .prepare({ parentChatId, prompt: 'task', disallowedTools: ['Bash'] })
      .run();
    daemon.chatState.require(parentChatId).disabledTools = ['Bash'];
    for (const chatId of [parentChatId, id]) {
      // Refused, not asked: no approval turns the tool back on.
      expect(() => daemon.watches.prepare(chatId, watch)).toThrow(
        expect.objectContaining({
          code: 'start_exceeds_parent',
          message: expect.stringContaining('shell tool (Bash) is switched off'),
        }),
      );
      expect(daemon.watches.list(chatId)).toEqual([]);
    }
    // What a reboot asks before it re-runs a watch that started while the tool was on.
    expect(() => daemon.watches.confine(parentChatId, 'true', folder, false)).toThrow(
      'shell tool (Bash) is switched off',
    );
  });

  it('does not start once the shell tool is switched off while the person was asked', async () => {
    const { daemon, parentChatId, outside } = await setup('default');
    const work = daemon.watches.prepare(parentChatId, { ...watch, cwd: outside });
    daemon.chatState.require(parentChatId).disabledTools = ['Bash'];
    expect(() => work.run()).toThrow('shell tool (Bash) is switched off');
    expect(daemon.watches.list(parentChatId)).toEqual([]);
  });

  it('does not run again in plan mode, nor in a folder that now leads outside, unless that was approved', async () => {
    const { daemon, parentChatId, folder, beneath, outside } = await setup();
    const again = (cwd: string, approved?: 'default') =>
      daemon.watches.confine(parentChatId, 'true', cwd, false, approved);
    expect(() => again(folder)).toThrow('plan mode');
    expect(again(outside, 'default').cwd).toBe(outside);
    rmSync(beneath, { recursive: true });
    symlinkSync(outside, beneath);
    expect(() => again(beneath, 'default')).toThrow("outside the chat's folder");
  });

  it('does not run in a folder that was swapped while the person was asked', async () => {
    const { daemon, parentChatId, outside } = await setup('default');
    const work = daemon.watches.prepare(parentChatId, { ...watch, cwd: outside });
    renameSync(outside, `${outside}-was`);
    mkdirSync(outside);
    expect(() => work.run()).toThrow(
      expect.objectContaining({ body: expect.objectContaining({ error: 'folder_changed' }) }),
    );
    rmSync(outside, { recursive: true });
    symlinkSync(`${outside}-was`, outside);
    expect(() => work.run()).toThrow(
      expect.objectContaining({ body: expect.objectContaining({ error: 'folder_changed' }) }),
    );
    expect(daemon.watches.list(parentChatId)).toEqual([]);
  });
});
