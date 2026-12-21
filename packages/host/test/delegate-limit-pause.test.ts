// A subagent parked on a usage limit is paused, not failed: the host resumes it
// at the reset, so the parent must be told to wait, not that it is dead.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { TurnFailedError } from '../src/providers/claude/limits.js';
import type { SdkBackend, SdkEnvelope } from '../src/sdkBackend.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

const NOW = 1_700_000_000_000;
const RESETS_AT = NOW + 3 * 3_600_000;

const statedLimit = (): TurnFailedError =>
  new TurnFailedError('limit', {
    kind: 'rate_limit',
    status: 'rejected',
    rateLimitType: 'seven_day',
    resetsAt: RESETS_AT,
  });

async function flushUntil(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('flushUntil: condition never became true');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('a subagent that hits a usage limit', () => {
  it('reports OUT OF CREDIT with the local reset time, not FAILED, and stays running', async () => {
    const home = mkdtempSync(join(tmpdir(), 'patch-delegate-limit-'));
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-delegate-limit-f-')));
    const events: WireEvent[] = [];
    const backend: SdkBackend = withSessions({
      // Only the subagent's turn hits the limit; the parent's own turn is fine.
      async *run(o): AsyncGenerator<SdkEnvelope> {
        if (String(o.prompt) === 'work') throw statedLimit();
        yield { type: 'assistant', content: 'ok', raw: {} };
        yield { type: 'result', sessionId: 'sess-p', content: 'ok', raw: {} };
      },
    });
    let n = 0;
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(backend),
      ...withAvailability(
        fakeAccountService({
          resolveCredential: async () => ({
            ok: true as const,
            accessToken: 'tok',
            accountId: 'a1',
          }),
          label: () => 'Work',
          limitInfo: () => ({ label: 'Work', scope: 'week' as const, resetsAt: RESETS_AT }),
        }),
        { accounts: ['a1'], now: () => NOW },
      ),
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      now: () => NOW,
      generateChatId: () => `chat-${++n}`,

      discoverMcpServers: () => [],
    });
    const parentChatId = await daemon.spawner.spawn({ folder });
    // The parent shares the limited account, so it waits too: what the agent reports is what is sent to it.
    const sent: string[] = [];
    const send = daemon.intake.sendInput.bind(daemon.intake);
    vi.spyOn(daemon.intake, 'sendInput').mockImplementation((input) => {
      if (input.chatId === parentChatId) sent.push(String(input.message));
      return send(input);
    });
    const { id } = await daemon.delegates.create({ parentChatId, prompt: 'work' });

    const fromAgent = () => sent.filter((m) => m.includes('; agent '));
    await flushUntil(() => fromAgent().length > 0);
    const msg = fromAgent()[0]!;
    expect(msg).toContain('OUT OF CREDIT');
    expect(msg).not.toContain('FAILED');
    expect(msg).toContain('Work');
    // Told in the account's zone (London in this suite), zone named.
    expect(msg).toMatch(/resumes automatically at .*\d\d:\d\d (GMT|BST)/);
    expect(daemon.delegates.list(parentChatId)).toEqual([
      expect.objectContaining({ id, status: 'running' }),
    ]);
    expect(fromAgent()).toHaveLength(1);
    // The header pill is told too: still running, out of credit until the reset.
    const shown = events
      .filter(
        (e): e is Extract<WireEvent, { type: 'chat.running' }> =>
          e.type === 'chat.running' && e.chatId === parentChatId,
      )
      .at(-1)?.items;
    expect(shown?.[0]).toMatchObject({
      id,
      status: 'running',
      outOfCredit: { resetsAt: RESETS_AT },
    });
    daemon.shutdown();
  });
});
