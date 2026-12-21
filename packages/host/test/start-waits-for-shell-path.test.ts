// A turn that meets a host still reading the shell's PATH waits for it; it is not refused, and nothing is said
// in the chat. It starts by itself the moment the PATH is known.

import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

describe('a start while the shell PATH is still being read', () => {
  it('waits for the PATH, says nothing is wrong, and runs once it is known', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-path-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-pathf-')));
    mkdirSync(folder, { recursive: true });
    const prompts: string[] = [];
    const backend: SdkBackend = withSessions({
      async *run(opts) {
        prompts.push(opts.prompt);
        yield { type: 'result', sessionId: 'sess' };
      },
    });
    let read: () => void = () => undefined;
    const pathRead = new Promise<void>((resolve) => (read = resolve));
    const events: WireEvent[] = [];
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: backend,
      ...withAvailability(fakeAccountService()),
      userEnv: { refusal: () => undefined, untilRead: () => pathRead },
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    void daemon.intake.sendInput({ chatId, message: 'hello', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 100));
    expect(prompts).toEqual([]);
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
    expect(daemon.metaStore?.read(chatId)?.lastError ?? undefined).toBeUndefined();

    read();
    await vi.waitFor(() => expect(prompts).toEqual(['hello']));
    expect(events.filter((e) => e.type === 'chat.error')).toEqual([]);
  });
});
