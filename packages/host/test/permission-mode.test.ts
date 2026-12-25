// Permission mode (spec/02 § Permission mode).
//
// Three properties are under test here that nothing else covers:
//   1. `auto` is what a host reports until a default is chosen. Nothing anywhere
//      may fall back to a mode that skips the classifier.
//   2. A chat is STAMPED with a mode when it is created and keeps it. Changing
//      the host default afterwards steers the chats created next and must never
//      reach back into one that already exists.
//   3. That mode is stored WITH THE CHAT, not in the host process, so a
//      restart does not disturb it.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { chatStateFromMeta } from '../src/chatState.js';
import {
  fakeAccountService,
  withAvailability,
  okCredential,
} from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

function setup(
  opts: {
    permissionModeDefault?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'auto';
    token?: string;
  } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'patch-perm-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-perm-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(
      fakeAccountService({
        resolveCredential: okCredential(opts.token ?? 'fake-token'),
      }),
    ),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...(opts.permissionModeDefault !== undefined
      ? { permissionModeDefault: opts.permissionModeDefault }
      : {}),
  });
  return { daemon, sdk, events, home, folder, metaStore };
}

describe('permission mode: a chat is stamped at creation and keeps it', () => {
  it('a chat created on a host with no default is stamped auto', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    expect(daemon.permissionMode.of(chatId)).toBe('auto');
  });

  it('the host default reports auto when nothing has been set', () => {
    const { daemon } = setup();
    expect(daemon.permissionMode.default()).toBe('auto');
  });

  it('a chat takes the host default in force when it is created', async () => {
    const { daemon, folder } = setup({ permissionModeDefault: 'plan' });
    const chatId = await daemon.spawner.spawn({ folder });
    expect(daemon.permissionMode.of(chatId)).toBe('plan');
  });

  it('a chat on a model that cannot run the default is stamped Ask first; others keep it', async () => {
    const { daemon, folder } = setup({ permissionModeDefault: 'auto' });
    const codex = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5' });
    expect(daemon.permissionMode.of(codex)).toBe('default');
    const claude = await daemon.spawner.spawn({ folder });
    expect(daemon.permissionMode.of(claude)).toBe('auto');
  });

  it('a spawn naming a mode is stamped with that, not the host default', async () => {
    const { daemon, folder } = setup({ permissionModeDefault: 'plan' });
    const chatId = await daemon.spawner.spawn({ folder, permissionMode: 'bypassPermissions' });
    expect(daemon.permissionMode.of(chatId)).toBe('bypassPermissions');
  });

  it('setting the chat replaces its mode', async () => {
    const { daemon, folder } = setup({ permissionModeDefault: 'plan' });
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.permissionMode.set(chatId, 'bypassPermissions');
    expect(daemon.permissionMode.of(chatId)).toBe('bypassPermissions');
  });

  it('changing the host default LATER leaves an existing chat where it was', async () => {
    const { daemon, folder, metaStore } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder });
    expect(daemon.permissionMode.of(chatId)).toBe('auto');

    daemon.permissionMode.setDefault('bypassPermissions');

    // The chat that already exists is untouched, on disk as well as in memory.
    expect(daemon.permissionMode.of(chatId)).toBe('auto');
    expect(metaStore.read(chatId)?.permissionMode).toBe('auto');
    // ...and the NEXT chat takes the new default.
    const later = await daemon.spawner.spawn({ folder });
    expect(daemon.permissionMode.of(later)).toBe('bypassPermissions');
  });

  it('changing the host default does not disturb a chat that set its own mode', async () => {
    const { daemon, folder } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.permissionMode.set(chatId, 'plan');
    daemon.permissionMode.setDefault('bypassPermissions');
    expect(daemon.permissionMode.of(chatId)).toBe('plan');
  });

  it('a chat it does not know is refused rather than answered with a default', () => {
    const { daemon } = setup({ permissionModeDefault: 'plan' });
    expect(() => daemon.permissionMode.of('nope')).toThrow(/nope/);
  });

  it('auto reaches the SDK as the permissionMode for a turn', async () => {
    const { daemon, sdk, folder } = setup();
    await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.permissionMode).toBe('auto');
  });

  it("a chat's own mode reaches the SDK for the next turn", async () => {
    const { daemon, sdk, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    daemon.permissionMode.set(chatId, 'plan');
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.permissionMode).toBe('plan');
  });

  it('a host default raised after the chat started does NOT reach the SDK', async () => {
    const { daemon, sdk, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    daemon.permissionMode.setDefault('bypassPermissions');
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.permissionMode).toBe('auto');
  });
});

describe("permission mode: a chat's mode survives a host restart", () => {
  it('spawnChat writes the stamped mode to the chat meta', async () => {
    const { daemon, folder, metaStore } = setup({ permissionModeDefault: 'acceptEdits' });
    const chatId = await daemon.spawner.spawn({ folder });
    expect(metaStore.read(chatId)?.permissionMode).toBe('acceptEdits');
  });

  it('setChatPermissionMode writes the new mode to the chat meta', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.permissionMode.set(chatId, 'bypassPermissions');
    expect(metaStore.read(chatId)?.permissionMode).toBe('bypassPermissions');
  });

  it('a restarted host still reports the persisted mode', async () => {
    const { daemon, folder, metaStore, home } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    daemon.permissionMode.set(chatId, 'bypassPermissions');

    // A second host over the SAME patch home is a restart.
    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'unused',
    });
    restarted.startup.hydrate();

    expect(restarted.permissionMode.of(chatId)).toBe('bypassPermissions');
    expect(metaStore.read(chatId)?.permissionMode).toBe('bypassPermissions');
  });

  it('a restart under a NEW host default leaves the persisted mode alone', async () => {
    const { daemon, folder, metaStore, home } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder });

    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'unused',
      permissionModeDefault: 'bypassPermissions',
    });
    restarted.startup.hydrate();

    expect(restarted.permissionMode.of(chatId)).toBe('auto');
    expect(metaStore.read(chatId)?.permissionMode).toBe('auto');
  });

  it('a chat persisted with NO mode adopts the host default once, on disk', async () => {
    // Pre-existing data: chats written before a chat carried its own mode. They
    // adopt the default in force the first time a host loads them, and that
    // adoption is WRITTEN — a later change to the host default leaves them be.
    const { daemon, folder, metaStore, home } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    metaStore.update(chatId, (m) => {
      const next = { ...m };
      delete next.permissionMode;
      return next;
    });
    expect(metaStore.read(chatId)?.permissionMode).toBeUndefined();

    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'unused',
      permissionModeDefault: 'acceptEdits',
    });
    restarted.startup.hydrate();

    expect(restarted.permissionMode.of(chatId)).toBe('acceptEdits');
    expect(metaStore.read(chatId)?.permissionMode).toBe('acceptEdits');

    restarted.permissionMode.setDefault('bypassPermissions');
    expect(restarted.permissionMode.of(chatId)).toBe('acceptEdits');
  });

  it('a chat with no persisted mode hydrates with none, before the stamp runs', () => {
    const s = chatStateFromMeta({
      chatId: 'c1',
      folder: '/work',
      name: null,
      nextSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    expect(s.permissionMode).toBeUndefined();
  });

  it('a chat with a persisted mode hydrates carrying it', () => {
    const s = chatStateFromMeta({
      chatId: 'c1',
      folder: '/work',
      name: null,
      nextSeq: 0,
      createdAt: 1,
      updatedAt: 1,
      permissionMode: 'plan',
    });
    expect(s.permissionMode).toBe('plan');
  });
});

// ---------------------------------------------------------------------------
// The mode is resolved against the chat's MODEL before the turn runs
// (spec/02 § Permission mode).
//
// `auto` needs a model that supports it. Claude Code does not refuse the
// combination — it substitutes `default` and says nothing, so an unattended chat
// quietly starts asking a human to approve every tool call, in a chat nobody is
// watching. Patch resolves it up front instead, and SAYS SO: a degrade nobody is
// told about is the same bug it replaces.
// ---------------------------------------------------------------------------
describe('permission mode: degraded to fit the model, out loud', () => {
  const systemMessages = (events: WireEvent[]): string[] =>
    events
      .filter(
        (e): e is Extract<WireEvent, { type: 'chat.message' }> =>
          e.type === 'chat.message' && e.role === 'system',
      )
      .map((e) => e.content);

  it('runs `auto` on a model that cannot, as `default`, and says which', async () => {
    const { daemon, folder, events } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-haiku-4-5-20251001' });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    const notice = systemMessages(events).find((c) => c.includes('Permission mode'));
    expect(notice).toBeDefined();
    expect(notice).toContain("'auto'");
    expect(notice).toContain("'default'");
    expect(notice).toContain('claude-haiku-4-5-20251001');
  });

  it('degrades a ChatGPT chat the same way, from the same rule', async () => {
    const { daemon, folder, events } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5' });
    daemon.permissionMode.set(chatId, 'auto');
    const branchId = daemon.events.branchIdFor(chatId);
    expect(daemon.permissionMode.forTurn(chatId, 'openai/gpt-5', 'token', branchId, false)).toBe(
      'default',
    );
    expect(systemMessages(events).some((c) => c.includes("'auto'"))).toBe(true);
  });

  it('says it ONCE, not on every turn of a long chat', async () => {
    const { daemon, folder, events } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-haiku-4-5-20251001' });
    await daemon.intake.sendInput({ chatId, message: 'one' });
    await daemon.intake.sendInput({ chatId, message: 'two' });
    await daemon.intake.sendInput({ chatId, message: 'three' });
    expect(systemMessages(events).filter((c) => c.includes('Permission mode'))).toHaveLength(1);
  });

  it('says nothing when the model can honour the mode', async () => {
    const { daemon, folder, events } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-opus-5' });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(systemMessages(events).filter((c) => c.includes('Permission mode'))).toHaveLength(0);
  });

  it('leaves the chat CONFIGURED on the mode it was given — the degrade is per turn', async () => {
    // What the user chose is still what the chat says it is, so moving it to a
    // capable model starts honouring `auto` without them setting it again.
    const { daemon, folder } = setup({ permissionModeDefault: 'auto' });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-haiku-4-5-20251001' });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(daemon.permissionMode.of(chatId)).toBe('auto');
  });

  it('runs `auto` as `default` on an API-key account, says why, and keeps the chat on auto', async () => {
    const { daemon, sdk, folder, events } = setup({
      permissionModeDefault: 'auto',
      token: 'sk-ant-api03-test',
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-opus-5' });
    await daemon.intake.sendInput({ chatId, message: 'go' });
    expect(sdk.lastOptions()?.permissionMode).toBe('default');
    const notice = systemMessages(events).find((c) => c.includes('API-key'));
    expect(notice).toBeDefined();
    expect(daemon.permissionMode.of(chatId)).toBe('auto');
  });
});
