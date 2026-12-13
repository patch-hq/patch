// A side branch's turn refused because its account is out of credit is a wait, never a failure (spec/12 § Credit):
// an Automatic chat's turn moves at once to the next account with credit; otherwise it waits, keeps the wait on
// the chat's meta under the branch, and carries on on that branch's session when credit is seen.

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { ChatBranchesEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createClaudeSessionProbe } from '../src/history.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService } from '../src/testingAccountService.js';
import { limitError } from './limitErrors.js';
import { withSessions } from './support/sessions.js';
import { readBack } from './helpers/readBack.js';
import { sideAt } from './forkPointFromLog.js';

const settle = (ms = 150): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hosts: Daemon[] = [];
afterEach(() => {
  for (const d of hosts.splice(0)) d.shutdown();
});

function world(opts: { nextAccount?: string }) {
  const home = mkdtempSync(join(tmpdir(), 'patch-sidecredit-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-sidecredit-f-'));
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-sidecredit-p-'));
  const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot });
  const prompts: string[] = [];
  /** While true, a side question is refused out of credit. */
  const credit: { out: boolean; hostOut?: boolean } = { out: true };
  const run = sdk.run.bind(sdk);
  sdk.run = (o) => {
    prompts.push(o.prompt);
    if (o.prompt.includes('side question') && credit.out) {
      return (async function* () {
        throw limitError('You have hit your limit');
      })();
    }
    return run(o);
  };
  const start = (events: WireEvent[]): Daemon => {
    const daemon = new Daemon({
      hostId: 'd1',
      metaStore: createMetaStore(home),
      sdkBackend: withSessions(sdk),
      sessionProbe: createClaudeSessionProbe({ claudeProjectsRoot: projectsRoot }),
      accountService: fakeAccountService({
        resolveCredential: async () => ({ ok: true, accessToken: 't', accountId: 'a1' }),
        // An Automatic chat's order has a second account; a pinned one has nowhere else to go.
        nextAfterExhausted: (_chat, spent) => {
          if (opts.nextAccount !== undefined && spent === 'a1') {
            credit.out = false;
            return opts.nextAccount;
          }
          return undefined;
        },
        hostOutOfCredit: () => credit.hostOut ?? credit.out,
      }),
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      generateChatId: () => 'chat-1',
      providerReachable: async () => true,
      isLinkOnline: () => true,
      retryDelayMs: () => 20,
    });
    hosts.push(daemon);
    return daemon;
  };
  const sideSends = (): number => prompts.filter((p) => p.includes('side question')).length;
  return { folder, credit, start, sideSends };
}

async function sideBranch(w: ReturnType<typeof world>) {
  const events: WireEvent[] = [];
  const daemon = w.start(events);
  const chatId = await daemon.spawner.spawn({ folder: w.folder });
  await daemon.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
  const answer = readBack(daemon, chatId, {}).find(
    (e) => e.type === 'chat.message' && e.role === 'assistant',
  )!;
  await sideAt(daemon, {
    chatId,
    seq: (answer as { seq: number }).seq,
    message: 'side question',
    localId: 's1',
  });
  const branchId = events.filter((e): e is ChatBranchesEvent => e.type === 'chat.branches').at(-1)!
    .branches[1]!.branchId;
  await settle();
  return { daemon, chatId, branchId };
}

const branchErrors = (d: Daemon, chatId: string): unknown[] =>
  d.chatEvents
    .recordForImport(chatId)
    .flatMap((e) => (e.type === 'chat.turn_ended' && e.error ? [e.error] : []));
const branchAnswers = (d: Daemon, chatId: string, branchId: string): number =>
  readBack(d, chatId, { branchId }).filter(
    (e) => e.type === 'chat.message' && e.role === 'assistant',
  ).length;

describe('a side branch turn refused out of credit', () => {
  it('on an Automatic chat runs at once on the next account with credit, on its branch, once', async () => {
    const w = world({ nextAccount: 'a2' });
    const { daemon, chatId, branchId } = await sideBranch(w);
    expect(w.sideSends()).toBe(2);
    expect(branchAnswers(daemon, chatId, branchId)).toBeGreaterThan(1);
    expect(branchErrors(daemon, chatId)).toEqual([]);
    expect(daemon.metaStore.read(chatId)?.branchWaits).toBeUndefined();
    await settle(200);
    expect(w.sideSends()).toBe(2);
  });

  it('with no account to go to waits, survives a restart, and carries on, on its branch, when credit returns', async () => {
    const w = world({});
    const { daemon, chatId, branchId } = await sideBranch(w);
    expect(w.sideSends()).toBe(1);
    expect(branchErrors(daemon, chatId)).toEqual([]);
    expect(daemon.metaStore.read(chatId)?.branchWaits?.[branchId]?.waitingFor).toBe('credit');
    daemon.shutdown();

    const events: WireEvent[] = [];
    const next = w.start(events);
    next.startup.hydrate();
    next.parks.releaseRestored();
    await settle();
    // No credit seen yet: nothing is sent, and no timer stands in for the fact.
    expect(w.sideSends()).toBe(1);

    w.credit.out = false;
    expect(next.parks.creditSeen()).toBe(1);
    await settle(300);
    expect(w.sideSends()).toBe(2);
    expect(branchAnswers(next, chatId, branchId)).toBeGreaterThan(1);
    expect(branchErrors(next, chatId)).toEqual([]);
    expect(next.metaStore.read(chatId)?.branchWaits).toBeUndefined();
    expect(next.parks.creditSeen()).toBe(0);
  });

  it('never fails, however many times the account is refused again', async () => {
    const w = world({});
    const { daemon, chatId } = await sideBranch(w);
    // The host reads credit as back, but the provider still refuses the turn: each time it waits again.
    w.credit.hostOut = false;
    for (let i = 0; i < 5; i += 1) {
      expect(daemon.parks.creditSeen()).toBe(1);
      await settle(120);
      expect(w.sideSends()).toBe(i + 2);
    }
    expect(branchErrors(daemon, chatId)).toEqual([]);
    expect(daemon.metaStore.read(chatId)?.branchWaits).toBeDefined();
  });
});
