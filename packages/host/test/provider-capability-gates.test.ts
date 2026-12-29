// Features follow declared capability (spec/02 § Provider adapters) for the
// capabilities every real provider declares today: interrupt, steer and resume.
// A provider without them is simulated by narrowing what `local/` models declare.

import { refuseUnlessCapable } from '../src/chat/errors.js';
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ProviderCapability, WireEvent } from '@patch/wire';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const WITHHELD: ReadonlySet<ProviderCapability> = new Set(['interrupt', 'steer', 'resume']);

vi.mock('@patch/wire', async (importOriginal) => {
  const real = await importOriginal<typeof import('@patch/wire')>();
  return {
    ...real,
    modelHasCapability: (model: string | null | undefined, capability: ProviderCapability) =>
      model?.startsWith('local/') === true && WITHHELD.has(capability)
        ? false
        : real.modelHasCapability(model, capability),
  };
});

const { Daemon } = await import('../src/chatRunner.js');
const { CapabilityUnsupportedError } = await import('../src/chat/errors.js');
const { createClaudeSessionProbe } = await import('../src/history.js');
const { createMetaStore } = await import('../src/meta.js');
const { createMockSdkBackend } = await import('../src/providers/claude/mock.js');

function setup(extra: Partial<import('../src/chatRunner.js').HostOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-capgate-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-capgate-folder-'));
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-capgate-projects-'));
  const events: WireEvent[] = [];
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend({ claudeProjectsRoot: projectsRoot }),
    sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
    generateChatId: () => `chat-${++id}`,
    ...extra,
  });
  return { daemon, events, folder };
}

const codes = (events: WireEvent[]): string[] =>
  events
    .filter((e) => e.type === 'chat.error')
    .map((e) => (e as { error: { code: string } }).error.code);

describe('interrupt', () => {
  it('is refused, and said, on a provider that does not declare it', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'local/qwen' });
    events.length = 0;
    expect(refuseUnlessCapable(daemon, chatId, 'interrupt')).toBe(true);
    expect(codes(events)).toEqual(['capability_unsupported']);
  });

  it('goes ahead on a provider that declares it', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder });
    events.length = 0;
    expect(refuseUnlessCapable(daemon, chatId, 'interrupt')).toBe(false);
    expect(codes(events)).toEqual([]);
  });

  it('a send-now (promote) does not interrupt the running turn without it', async () => {
    const { daemon, events, folder } = setup();
    const chatId = await daemon.spawner.spawn({ folder, model: 'local/qwen' });
    const stop = vi.spyOn(daemon, 'stopChat');
    events.length = 0;
    await daemon.promoteInput(chatId, 'u1');
    expect(stop).not.toHaveBeenCalled();
    expect(codes(events)).toEqual(['capability_unsupported']);
  });
});

describe('steer', () => {
  it('asks the server for nothing at a tool boundary on a provider that does not declare it', async () => {
    let boundary: (() => unknown) | undefined;
    const pull = vi.fn(async () => []);
    const { daemon, folder } = setup({
      pullQueued: pull,
      sdkBackend: {
        async *run(opts) {
          boundary = opts.onToolBoundary;
          yield { type: 'result', sessionId: 's1' };
        },
      },
    });
    const chatId = await daemon.spawner.spawn({ folder, model: 'local/qwen' });
    await daemon.intake.sendInput({ chatId, message: 'go', localId: 'L1' });
    // Still waiting on the server: it runs as its own turn when this one ends.
    expect(await boundary?.()).toBeUndefined();
    expect(pull).not.toHaveBeenCalled();
  });
});

describe('resume', () => {
  it('names the capability it refuses', () => {
    const err = new CapabilityUnsupportedError('c1', 'resume');
    expect(err.code).toBe('capability_unsupported');
    expect(err.message).toBe("resuming the session is not supported by this chat's provider");
  });
});
