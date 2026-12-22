// A Stop pressed while a resumed turn is still getting ready (its credential
// being resolved) must end that turn. The abort handle used to be registered
// only after that wait, so a stop in that window found nothing to abort, did
// nothing, and the turn ran on.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { type SdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

describe('stop while a resumed turn is getting ready', () => {
  it('aborts the turn instead of letting it run', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-stop-load-'));
    const folder = mkdtempSync(join(tmpdir(), 'patch-stop-load-folder-'));
    const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-stop-load-projects-'));
    const mock = createMockSdkBackend({ claudeProjectsRoot: projectsRoot });
    let runs = 0;
    const sdk: SdkBackend = withSessions({
      run(opts) {
        runs++;
        return mock.run(opts);
      },
    });
    const events: WireEvent[] = [];
    let id = 0;
    // The second turn's credential is slow, so Stop lands inside that wait.
    let holdNext = false;
    let releaseLoad!: () => void;
    const loadHeld = new Promise<void>((r) => (releaseLoad = r));
    const daemon = new Daemon({
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async () => {
            if (holdNext) await loadHeld;
            return { ok: true as const, accessToken: 'tok' };
          },
        }),
      ),
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      sdkBackendKind: 'real',
      sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),

      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => 1_700_000_000_000,
      generateChatId: () => `chat-${++id}`,
    });
    const chatId = await daemon.spawner.spawn({ folder });
    await daemon.intake.sendInput({ chatId, message: 'first', localId: 'l1' });
    const runsBefore = runs;
    // The next message needs a process started, which is where the credential is resolved.
    await daemon.sessionTurns.close(chatId, 'settings');

    holdNext = true;
    const state = (
      daemon as unknown as { chatState: Map<string, { sessionId?: string }> }
    ).chatState.get(chatId)!;
    state.sessionId ??= 'sess-1';

    const turn = daemon.intake.sendInput({ chatId, message: 'second', localId: 'l2' });
    await new Promise((r) => setTimeout(r, 20));
    const stop = daemon.stopChat(chatId, 'user');
    releaseLoad();
    await Promise.all([turn, stop]);

    expect(runs).toBe(runsBefore);
    expect(events.some((e) => e.type === 'chat.stopped')).toBe(true);
  });
});
