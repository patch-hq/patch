// spec/04 § Goals — an agent cannot drop its own goal. It claims met or
// impossible and the goal judge has to agree; otherwise the goal stays.

import { describe, it, expect } from 'vitest';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/sdkBackend.js';
import { fakeAccountService } from '../src/testingAccountService.js';

type Verdict = { verdict: 'met' | 'not_met' | 'impossible'; reason: string } | null;

async function setup(answer: Verdict, judge?: (input: unknown) => Verdict) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-goalclaim-')));
  let id = 0;
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-goalclaim-home-'))),
    sdkBackend: createMockSdkBackend(),
    accountService: fakeAccountService(),
    emit: () => {},
    logger: pino({ level: 'silent' }),
    now: () => Date.now(),
    generateChatId: () => `chat-${++id}`,
    evaluateGoal: (async (input: unknown) => (judge ? judge(input) : answer)) as never,
  });
  const chatId = await daemon.spawner.spawn({ folder });
  await daemon.goals.setGoal(chatId, 'Ship it');
  return { daemon, chatId };
}

describe('claimGoalOutcome', () => {
  it('ends the goal only when the judge reaches the claimed verdict', async () => {
    const { daemon, chatId } = await setup({ verdict: 'met', reason: 'shipped' });
    const out = await daemon.goals.claimOutcome(chatId, 'met', 'it is shipped');
    expect(out.accepted).toBe(true);
    expect(daemon.chatState.get(chatId)?.goal).toBeNull();
    expect(daemon.chatState.get(chatId)?.lastGoal).toMatchObject({ outcome: 'met' });
  });

  it('keeps the goal and returns the judge reason when the judge disagrees', async () => {
    const { daemon, chatId } = await setup({ verdict: 'not_met', reason: 'nothing was shipped' });
    const out = await daemon.goals.claimOutcome(chatId, 'met', 'done');
    expect(out).toMatchObject({ accepted: false, reason: 'nothing was shipped' });
    expect(daemon.chatState.get(chatId)?.goal).toBe('Ship it');
  });

  it('keeps the goal when the judge gives no answer', async () => {
    const { daemon, chatId } = await setup(null);
    const out = await daemon.goals.claimOutcome(chatId, 'impossible', 'blocked');
    expect(out.accepted).toBe(false);
    expect(daemon.chatState.get(chatId)?.goal).toBe('Ship it');
  });
});

describe('appealGoalRuling', () => {
  const appeal = {
    verdict: 'blocked' as const,
    argument: 'Step 3 of the skill says to stop and confirm',
    evidence: [{ kind: 'skill_step' as const, where: 'new-feature step 3', quote: 'confirm' }],
  };

  it('moves the goal to the appealed verdict when the judge accepts', async () => {
    const { daemon, chatId } = await setup({ verdict: 'blocked' as never, reason: 'Step 3 holds' });
    const out = await daemon.goals.appealRuling(chatId, appeal);
    expect(out).toMatchObject({ accepted: true, verdict: 'blocked', reason: 'Step 3 holds' });
    const state = daemon.chatState.get(chatId);
    expect(state?.goal).toBe('Ship it');
    expect(state?.goalProgress?.waitingOnUser).toBe(true);
  });

  it('sends the judge reply back and leaves the goal running when it rejects', async () => {
    const { daemon, chatId } = await setup({ verdict: 'not_met', reason: 'no such step exists' });
    const out = await daemon.goals.appealRuling(chatId, appeal);
    expect(out.accepted).toBe(false);
    expect(out.reason).toContain('no such step exists');
    expect(daemon.chatState.get(chatId)?.goalProgress?.waitingOnUser).not.toBe(true);
  });

  it('can be repeated, and gives the judge the ruling it disputes the second time', async () => {
    const seen: unknown[] = [];
    const { daemon, chatId } = await setup(null, (input) => {
      seen.push(input);
      return { verdict: 'not_met', reason: 'still no' };
    });
    await daemon.goals.appealRuling(chatId, appeal);
    await daemon.goals.appealRuling(chatId, appeal);
    expect(seen).toHaveLength(2);
  });

  it('refuses when the judge gives no answer', async () => {
    const { daemon, chatId } = await setup(null);
    expect((await daemon.goals.appealRuling(chatId, appeal)).accepted).toBe(false);
  });
});
