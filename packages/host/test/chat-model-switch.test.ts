// Mid-chat model and effort switching (spec/04 § Model, § Effort).
//
// The properties under test are the ones a fallback would quietly break:
//   1. A switch takes effect on the NEXT turn, and leaves a running turn alone.
//   2. A model this host does not offer is REFUSED naming it, and the chat stays
//      on the model it was already running — never rounded, never dropped to the
//      host's last-used model.
//   3. The switch is persisted, so a host restart does not silently return the
//      chat to the model it spawned on.
//   4. The new model rides out on `chat.state`, which is how a second surface
//      holding the same chat finds out.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatStateEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import {
  EffortNotSupportedError,
  UnknownModelError,
  NoModelCatalogueError,
  ProviderSwitchNeedsNewChatError,
} from '../src/chat/errors.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { asServerSees } from './serverView.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const silent = pino({ level: 'silent' });

const CATALOGUE = ['claude-opus-4-1', 'claude-sonnet-4-6', 'claude-haiku-4-5'];

function setup(opts: { knownModelIds?: () => Promise<ReadonlySet<string>> } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-model-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-model-folder-')));
  mkdirSync(folder, { recursive: true });
  const metaStore = createMetaStore(home);
  const events: WireEvent[] = [];
  const sdk = createMockSdkBackend();
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore,
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    knownModelIds: opts.knownModelIds ?? (async () => new Set(CATALOGUE)),
  });
  return { daemon, sdk, events, home, folder, metaStore };
}

function states(events: WireEvent[]): ChatStateEvent[] {
  return asServerSees(events).filter((e): e is ChatStateEvent => e.type === 'chat.state');
}

describe('a chat model change takes effect on the next turn', () => {
  it('the next turn reaches the SDK on the newly chosen model', async () => {
    const { daemon, sdk, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6', prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.model).toBe('claude-sonnet-4-6');

    await daemon.settings.setModel(chatId, 'claude-opus-4-1');
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.model).toBe('claude-opus-4-1');
  });

  it('does not change the host last-used model, so later spawns are untouched', async () => {
    // A mid-chat switch is scoped to the chat it was made in. Repointing every
    // future spawn from it would be a change the user did not ask for and
    // cannot see (spec/04 § Model).
    const chosen: (string | undefined)[] = [];
    const home = mkdtempSync(join(tmpdir(), 'patch-model-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-model-folder-')));
    let id = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
      knownModelIds: async () => new Set(CATALOGUE),
      onModelChosen: (m) => chosen.push(m),
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    chosen.length = 0;
    await daemon.settings.setModel(chatId, 'claude-opus-4-1');
    expect(chosen).toEqual([]);
  });
});

describe('a chat model change is refused rather than approximated', () => {
  it('rejects a model this host does not offer, naming it', async () => {
    const { daemon, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await expect(daemon.settings.setModel(chatId, 'gpt-9')).rejects.toBeInstanceOf(
      UnknownModelError,
    );
    await expect(daemon.settings.setModel(chatId, 'gpt-9')).rejects.toThrow(/gpt-9/);
  });

  it('leaves the chat on the model it was already running after a refusal', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await daemon.settings.setModel(chatId, 'gpt-9').catch(() => {});
    expect(metaStore.read(chatId)?.model).toBe('claude-sonnet-4-6');
  });

  it('refuses when the catalogue cannot be read at all, carrying the reason', async () => {
    // NO FALLBACK: unable to check ⇒ unable to honour. Waving the change
    // through would run later turns on an unverified model.
    const { daemon, folder } = setup({
      knownModelIds: () => Promise.reject(new Error('anthropic said 401')),
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await expect(daemon.settings.setModel(chatId, 'claude-opus-4-1')).rejects.toBeInstanceOf(
      NoModelCatalogueError,
    );
    await expect(daemon.settings.setModel(chatId, 'claude-opus-4-1')).rejects.toThrow(
      /anthropic said 401/,
    );
  });

  it('rejects a model change for a chat this host does not have', async () => {
    const { daemon } = setup();
    await expect(daemon.settings.setModel('nope', 'claude-opus-4-1')).rejects.toThrow(/nope/);
  });
});

describe('a chat model change survives a host restart', () => {
  it('a restarted host runs the next turn on the changed model', async () => {
    const { daemon, folder, home } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await daemon.settings.setModel(chatId, 'claude-opus-4-1');

    // A second host over the SAME patch home is a restart.
    const sdk = createMockSdkBackend();
    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'unused',
      knownModelIds: async () => new Set(CATALOGUE),
    });
    restarted.startup.hydrate();
    await restarted.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.model).toBe('claude-opus-4-1');
  });
});

describe('a chat model change reaches every surface holding the chat', () => {
  it('emits a chat.state carrying the new model', async () => {
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    events.length = 0;
    await daemon.settings.setModel(chatId, 'claude-opus-4-1');
    const emitted = states(events);
    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.at(-1)?.model).toBe('claude-opus-4-1');
  });

  it('carries the model on every chat.state, not only the one after a change', async () => {
    // A surface that opened the chat later (or reconnected) has to converge on
    // the model too, and it only ever sees ordinary state emits.
    const { daemon, folder, events } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    events.length = 0;
    await daemon.lifecycle.setPinned(chatId, true);
    expect(states(events).at(-1)?.model).toBe('claude-sonnet-4-6');
  });
});

describe('a chat keeps one provider for its life (spec/04 § Provider switches)', () => {
  it('refuses another provider’s model: the chat stays on its model and mode, and nothing is emitted', async () => {
    const { daemon, events, folder, metaStore } = setup({
      knownModelIds: async () => new Set([...CATALOGUE, 'claude-opus-5', 'openai/gpt-5']),
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-opus-5', prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    daemon.permissionMode.set(chatId, 'auto');
    events.length = 0;
    await expect(daemon.settings.setModel(chatId, 'openai/gpt-5')).rejects.toBeInstanceOf(
      ProviderSwitchNeedsNewChatError,
    );
    await expect(daemon.settings.setModel(chatId, 'openai/gpt-5')).rejects.toMatchObject({
      code: 'provider_switch_needs_new_chat',
    });
    expect(states(events)).toHaveLength(0);
    expect(metaStore.read(chatId)?.model).toBe('claude-opus-5');
    expect(daemon.chatState.get(chatId)?.permissionMode).toBe('auto');
  });

  it('still changes model within the provider', async () => {
    const { daemon, events, folder } = setup({
      knownModelIds: async () => new Set([...CATALOGUE, 'claude-opus-5', 'openai/gpt-5']),
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-opus-5', prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    await daemon.settings.setModel(chatId, 'claude-sonnet-4-6');
    expect(states(events).at(-1)?.model).toBe('claude-sonnet-4-6');
  });
});

describe('the state a host announces on (re)connect carries the chat model', () => {
  it('a restarted host announces the model the chat was on, so a rebuilt server registry keeps it', async () => {
    const { daemon, home, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6', prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    await daemon.settings.setModel(chatId, 'claude-opus-4-1');

    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: createMockSdkBackend(),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      knownModelIds: async () => new Set(CATALOGUE),
    });
    restarted.startup.hydrate();
    void metaStore;

    expect(restarted.stateEvent.build(chatId)?.model).toBe('claude-opus-4-1');
  });
});

describe('a chat effort change (spec/04 § Effort)', () => {
  it('reaches the SDK on the next turn, and null clears it', async () => {
    const { daemon, sdk, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6', prompt: 'go' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.effort).toBeUndefined();

    await daemon.settings.setEffort(chatId, 'high');
    await daemon.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.effort).toBe('high');

    await daemon.settings.setEffort(chatId, null);
    await daemon.intake.sendInput({ chatId, message: 'once more', localId: 'L2' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.effort).toBeUndefined();
  });

  it('is refused for a chat on the Codex backend, which has no such option, and leaves no override', async () => {
    const { daemon, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5-codex' });
    await expect(daemon.settings.setEffort(chatId, 'high')).rejects.toBeInstanceOf(
      EffortNotSupportedError,
    );
    expect(metaStore.read(chatId)?.effort).toBeUndefined();
  });

  it('stays stored across a change of model within the provider', async () => {
    const { daemon, sdk, folder, metaStore } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await daemon.settings.setEffort(chatId, 'max');
    await daemon.settings.setModel(chatId, 'claude-opus-4-1');
    expect(metaStore.read(chatId)?.effort).toBe('max');
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.effort).toBe('max');
  });

  it('a restarted host runs the next turn carrying the changed effort', async () => {
    const { daemon, folder, home } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    await daemon.settings.setEffort(chatId, 'max');

    const sdk = createMockSdkBackend();
    const restarted = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      ...withAvailability(fakeAccountService()),
      emit: () => {},
      logger: silent,
      now: () => 1_700_000_000_000,
      generateChatId: () => 'unused',
    });
    restarted.startup.hydrate();
    await restarted.intake.sendInput({ chatId, message: 'again', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    expect(sdk.lastOptions()?.effort).toBe('max');
  });

  it('rides out on chat.state: set, null for a Claude chat with none, absent on Codex', async () => {
    const { daemon, folder, events } = setup();
    const claude = await daemon.spawner.spawn({ folder, model: 'claude-sonnet-4-6' });
    const codex = await daemon.spawner.spawn({ folder, model: 'openai/gpt-5-codex' });

    events.length = 0;
    await daemon.lifecycle.setPinned(claude, true);
    expect(states(events).at(-1)?.effort).toBeNull();

    events.length = 0;
    await daemon.settings.setEffort(claude, 'medium');
    expect(states(events).at(-1)?.effort).toBe('medium');

    events.length = 0;
    await daemon.lifecycle.setPinned(codex, true);
    expect(states(events).at(-1)?.effort).toBeUndefined();
  });
});
