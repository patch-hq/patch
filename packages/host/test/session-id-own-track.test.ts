// A session id reported by a turn is noted on the turn's own track, not on whichever track is active
// when it arrives: a fork made active while the turn ran on the root keeps no session it never had.

import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

describe('a session id arriving after a fork became active', () => {
  it('is noted on the track the turn ran on', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-own-track-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-own-track-folder-')));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let started = false;
    const backend: SdkBackend = withSessions({
      run: (): AsyncGenerator<SdkEnvelope> =>
        (async function* () {
          started = true;
          await held;
          yield { type: 'result', sessionId: 'root-session', content: 'done', raw: {} };
        })(),
    });
    const metaStore = createMetaStore(home);
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore,
      sdkBackend: backend,
      ...withAvailability(fakeAccountService()),
      emit: () => undefined,
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => 'chat-1',
    });
    const chatId = await daemon.spawner.spawn({ folder });
    const sending = daemon.intake.sendInput({ chatId, message: 'first', localId: 'l1' });
    await vi.waitFor(() => expect(started).toBe(true));

    // A fork is made active while the root's turn is still running and has not reported its session.
    metaStore.update(chatId, (m) => ({
      ...m,
      branches: [
        {
          branchId: `${chatId}-b0`,
          parentBranchId: null,
          forkFromSeq: null,
          label: 'main',
          createdAt: 1,
        },
        {
          branchId: `${chatId}-b1`,
          parentBranchId: `${chatId}-b0`,
          forkFromSeq: 0,
          label: 'edit 1',
          createdAt: 2,
        },
      ],
      activeBranchId: `${chatId}-b1`,
    }));
    release();
    await sending;

    const meta = metaStore.read(chatId)!;
    const branch = (id: string) => meta.branches!.find((b) => b.branchId === id)!;
    expect(branch(`${chatId}-b0`).sessionId).toBe('root-session');
    expect(branch(`${chatId}-b1`).sessionId).toBeUndefined();
    expect(meta.activeBranchId).toBe(`${chatId}-b1`);
  });
});
