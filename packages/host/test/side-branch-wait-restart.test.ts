// A side branch's turn that is waiting (no network) when the host restarts is waiting again on the next host,
// and carries on, on its own branch, when the connection is back (spec/12 § Continue). The wait is kept on the
// chat's meta under the branch, so it survives like the chat's own.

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
import { withSessions } from './support/sessions.js';
import { readBack } from './helpers/readBack.js';
import { sideAt } from './forkPointFromLog.js';

const settle = (ms = 150): Promise<void> => new Promise((r) => setTimeout(r, ms));
const hosts: Daemon[] = [];

function world() {
  const home = mkdtempSync(join(tmpdir(), 'patch-sidewait-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-sidewait-f-'));
  const projectsRoot = mkdtempSync(join(tmpdir(), 'patch-sidewait-p-'));
  const sdk = createMockSdkBackend({ claudeProjectsRoot: projectsRoot });
  const prompts: string[] = [];
  const net = { up: false };
  let failed = false;
  const run = sdk.run.bind(sdk);
  sdk.run = (o) => {
    prompts.push(o.prompt);
    if (o.prompt.includes('side question') && !failed) {
      failed = true;
      return (async function* () {
        throw new Error('API Error: getaddrinfo ENOTFOUND api.anthropic.com');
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
      accountService: fakeAccountService(),
      emit: (e) => events.push(e),
      logger: pino({ level: 'silent' }),
      generateChatId: () => 'chat-1',
      providerReachable: async () => net.up,
      isLinkOnline: () => false,
      retryDelayMs: () => 20,
    });
    hosts.push(daemon);
    return daemon;
  };
  return { home, folder, prompts, net, start };
}

afterEach(() => {
  for (const d of hosts.splice(0)) d.shutdown();
});

/** A chat with a side branch whose turn is waiting for the network on the first host. */
async function waitingBranch(w: ReturnType<typeof world>) {
  const events: WireEvent[] = [];
  const first = w.start(events);
  const chatId = await first.spawner.spawn({ folder: w.folder });
  await first.pump.sendInput({ chatId, message: 'first question', localId: 'l1' });
  const answer = readBack(first, chatId, {}).find(
    (e) => e.type === 'chat.message' && e.role === 'assistant',
  )!;
  await sideAt(first, {
    chatId,
    seq: (answer as { seq: number }).seq,
    message: 'side question',
    localId: 's1',
  });
  const branchId = events.filter((e): e is ChatBranchesEvent => e.type === 'chat.branches').at(-1)!
    .branches[1]!.branchId;
  await settle();
  expect(w.prompts.filter((p) => p.includes('side question'))).toHaveLength(1);
  first.shutdown();
  const nextEvents: WireEvent[] = [];
  const next = w.start(nextEvents);
  next.startup.hydrate();
  return { chatId, branchId, next, nextEvents };
}

const sideSends = (w: ReturnType<typeof world>): number =>
  w.prompts.filter((p) => p.includes('side question')).length;
const branchErrors = (d: Daemon, chatId: string): unknown[] =>
  d.chatEvents
    .recordForImport(chatId)
    .flatMap((e) => (e.type === 'chat.turn_ended' && e.error ? [e.error] : []));

describe('a side branch waiting when the host restarts', () => {
  it('waits again on the next host and carries on, on its branch, once the network is back', async () => {
    const w = world();
    const { chatId, branchId, next } = await waitingBranch(w);

    // Still no network: looked at, still waiting, nothing sent.
    next.parks.releaseRestored();
    await settle(100);
    expect(sideSends(w)).toBe(1);

    w.net.up = true;
    next.parks.lookForConnection();
    await settle(300);
    expect(sideSends(w)).toBe(2);
    expect(
      readBack(next, chatId, { branchId }).filter(
        (e) => e.type === 'chat.message' && e.role === 'assistant',
      ).length,
    ).toBeGreaterThan(1);
    expect(branchErrors(next, chatId)).toEqual([]);

    // Once sent it is not owed any more: another look sends nothing.
    next.parks.lookForConnection();
    await settle(150);
    expect(sideSends(w)).toBe(2);
    expect(next.metaStore.read(chatId)?.branchWaits).toBeUndefined();
  });

  it('is withdrawn by archiving: nothing is sent when the network returns', async () => {
    const w = world();
    const { chatId, next } = await waitingBranch(w);
    expect(next.metaStore.read(chatId)?.branchWaits).toBeDefined();

    await next.lifecycle.setArchived(chatId, true);
    expect(next.metaStore.read(chatId)?.branchWaits).toBeUndefined();

    w.net.up = true;
    next.parks.releaseRestored();
    next.parks.lookForConnection();
    await settle(300);
    expect(sideSends(w)).toBe(1);
  });
});
