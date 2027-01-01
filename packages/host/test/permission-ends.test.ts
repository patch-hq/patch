// How an open request ends when nobody answers it: the turn is stopped, the chat is archived or deleted, or the
// agent's process is gone (spec/10 § Asking a person). Nothing runs, and the server is told the approval is not wanted.

import { stopUse } from './helpers/accessCard.js';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ChatPermissionRequestEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { Refusal } from '../src/control/refusal.js';
import { createMetaStore } from '../src/meta.js';
import { ApprovalGate } from '../src/permission/gate.js';
import { LateRuns } from '../src/permission/late.js';
import { OwedCancels } from '../src/permission/owedCancels.js';
import type { Work } from '../src/permission/work.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { ApprovalServer } from './helpers/approvalServer.js';

let daemon: Daemon | undefined;
afterEach(() => daemon?.shutdown());

async function setup() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-ends-')));
  const events: WireEvent[] = [];
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-ends-home-'))),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    generateChatId: (() => {
      let id = 0;
      return () => `chat-${++id}`;
    })(),
    permissionModeDefault: 'bypassPermissions',
  });
  daemon = d;
  const chatId = await d.spawner.spawn({ folder });
  const server = new ApprovalServer();
  const told: string[] = [];
  const cancels = new OwedCancels({
    file: join(folder, 'owed.json'),
    serverApi: server.request,
    logger: pino({ level: 'silent' }),
  });
  const gate = new ApprovalGate({
    permissions: d.permissions,
    serverApi: server.request,
    cancels,
    isRestricted: () => false,
    turnSignal: (c) => d.turnControl.signalOf(c),
  });
  d.permissions.setLate(
    new LateRuns({
      inject: () => Promise.reject(new Error('nothing here is run')),
      say: () => undefined,
      record: (c, localId, line) => void told.push(`${c}: ${localId}: ${line.body}`),
      render: (id) => id,
      restrictedNow: () => false,
      cancel: (approvalId) => cancels.cancel(approvalId),
    }),
  );
  const ran: string[] = [];
  const work: Work<string> = {
    uses: [stopUse],
    value: 'stop',
    run: () => {
      ran.push('stop');
      return 'done';
    },
  };
  const card = async (): Promise<ChatPermissionRequestEvent> => {
    await vi.waitFor(() =>
      expect(events.filter((e) => e.type === 'chat.permission_request')).toHaveLength(1),
    );
    return events.find(
      (e): e is ChatPermissionRequestEvent => e.type === 'chat.permission_request',
    )!;
  };
  /** A request whose call waits, and one whose call has gone (its connection closed before the answer). */
  const asks = {
    waiting: () => {
      const asked = gate.run(chatId, work).then(
        () => undefined,
        (e: unknown) => e as Refusal,
      );
      return { asked, leave: () => undefined };
    },
    gone: () => {
      const left = new AbortController();
      const run = { method: 'POST', path: '/x', body: {}, restricted: false };
      const asked = gate.run(chatId, work, { left: left.signal, run: () => run }).then(
        () => undefined,
        (e: unknown) => e as Refusal,
      );
      return { asked, leave: () => left.abort() };
    },
  };
  return { daemon: d, chatId, server, told, ran, card, asks, events };
}

describe.each(['waiting', 'gone'] as const)('a request whose call is %s', (call) => {
  it('ends as not run when the turn is stopped, and the approval is cancelled', async () => {
    const t = await setup();
    const { asked, leave } = t.asks[call]();
    const { requestId } = await t.card();
    leave();
    await t.daemon.stopChat(t.chatId, 'user');
    await asked;
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(false);
    await vi.waitFor(() => expect(t.server.cancelled).toEqual([requestId]));
    expect(t.ran).toEqual([]);
    expect(t.told).toEqual([]);
  });

  it('ends as not run when the chat is archived', async () => {
    const t = await setup();
    const { asked, leave } = t.asks[call]();
    const { requestId } = await t.card();
    leave();
    await t.daemon.lifecycle.setArchived(t.chatId, true);
    await asked;
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(false);
    await vi.waitFor(() => expect(t.server.cancelled).toEqual([requestId]));
    expect(t.ran).toEqual([]);
  });

  it('ends as not run when the chat is deleted', async () => {
    const t = await setup();
    const { asked, leave } = t.asks[call]();
    const { requestId } = await t.card();
    leave();
    await t.daemon.lifecycle.setDeleted(t.chatId, true);
    await asked;
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(false);
    await vi.waitFor(() => expect(t.server.cancelled).toEqual([requestId]));
    expect(t.ran).toEqual([]);
  });
});

describe("an agent's own tool when its process is gone", () => {
  const ask = (t: Awaited<ReturnType<typeof setup>>, callId?: string) =>
    t.daemon.permissions.request(
      t.chatId,
      'Edit',
      { file_path: '/x', old_string: 'a', new_string: 'b' },
      'List',
      undefined,
      undefined,
      callId === undefined ? {} : { callId },
    );

  it('ends its request, whatever its call still waits on', async () => {
    const t = await setup();
    const asked = ask(t, 'call-1');
    const [card] = t.daemon.permissions.requestsFor(t.chatId);
    expect(card).toBeDefined();
    t.daemon.permissions.processGone(t.chatId, card!.branchId!);
    expect(await asked).toMatchObject({ approve: false, by: 'cancelled' });
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(false);
    expect(t.events).toContainEqual(
      expect.objectContaining({
        type: 'chat.permission_response',
        requestId: card!.requestId,
        withdrawn: true,
      }),
    );
  });

  it("leaves a request of Patch's own, which the host runs", async () => {
    const t = await setup();
    const { asked, leave } = t.asks.gone();
    const { branchId } = await t.card();
    leave();
    await asked;
    t.daemon.permissions.processGone(t.chatId, branchId!);
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(true);
  });

  it('leaves another branch, and another chat, alone', async () => {
    const t = await setup();
    void ask(t, 'call-1');
    const [card] = t.daemon.permissions.requestsFor(t.chatId);
    t.daemon.permissions.processGone(t.chatId, 'another-branch');
    t.daemon.permissions.processGone('another-chat', card!.branchId!);
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(true);
  });
});
