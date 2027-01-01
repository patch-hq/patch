// An agent's request that needs a person's leave, from the card to the work (spec/10 § Agent permissions).

import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { ChatPermissionRequestEvent, WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { Refusal } from '../src/control/refusal.js';
import { createMetaStore } from '../src/meta.js';
import { ApprovalNeeded, sensitiveIn, throwIfSensitive } from '../src/permission/asking.js';
import { ApprovalGate } from '../src/permission/gate.js';
import { LateRuns } from '../src/permission/late.js';
import { OwedCancels } from '../src/permission/owedCancels.js';
import { digestOf, type Work } from '../src/permission/work.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { ApprovalServer } from './helpers/approvalServer.js';

const logger = pino({ level: 'silent' });
let daemon: Daemon | undefined;
afterEach(() => {
  vi.useRealTimers();
  daemon?.shutdown();
});

async function setup() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-gate-')));
  const file = join(folder, 'open-approvals.json');
  const events: WireEvent[] = [];
  let id = 0;
  const d = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(mkdtempSync(join(tmpdir(), 'patch-gate-home-'))),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger,
    generateChatId: () => `chat-${++id}`,
    permissionModeDefault: 'bypassPermissions',
  });
  daemon = d;
  const chatId = await d.spawner.spawn({ folder });
  const server = new ApprovalServer();
  const told: string[] = [];
  let restricted = false;
  const cancels = new OwedCancels({ file, serverApi: server.request, logger });
  const gate = new ApprovalGate({
    permissions: d.permissions,
    serverApi: server.request,
    cancels,
    isRestricted: () => restricted,
    turnSignal: (c) => d.turnControl.signalOf(c),
  });
  /** What the host runs for a call that left: the same work again, holding the approval. */
  const reruns: Array<{ approvalId: string; restricted: boolean }> = [];
  let again: (approvalId: string) => Promise<unknown> = async () => undefined;
  d.permissions.setLate(
    new LateRuns({
      inject: async ({ approvalId, restricted }) => {
        reruns.push({ approvalId, restricted });
        try {
          return { status: 200, body: await again(approvalId) };
        } catch (err) {
          const refusal = err as Refusal;
          return { status: refusal.status, body: refusal.body };
        }
      },
      record: (c, localId, line) => void told.push(`${c}: ${localId}: ${line.body}`),
      render: (id, slots) => `${id} ${JSON.stringify(slots)}`,
      restrictedNow: () => restricted,
      cancel: (approvalId) => cancels.cancel(approvalId),
    }),
  );
  const shown = () =>
    events.filter((e): e is ChatPermissionRequestEvent => e.type === 'chat.permission_request');
  return {
    daemon: d,
    chatId,
    folder,
    file,
    server,
    gate,
    told,
    reruns,
    rerun: (f: typeof again) => void (again = f),
    shown,
    restrict: () => void (restricted = true),
    card: async (n = 1): Promise<ChatPermissionRequestEvent> => {
      await vi.waitFor(() => expect(shown()).toHaveLength(n));
      return shown()[n - 1]!;
    },
    /** The person's tap: the server records it, then passes it to this host. */
    answer: (requestId: string, decision: 'approve' | 'deny') => {
      server.answer(requestId, decision === 'approve' ? 'approved' : 'denied');
      d.permissions.respond({ requestId, decision, fromApp: true });
    },
  };
}

const work = (ran: string[], what = 'stop'): Work<string> => ({
  uses: [{ action: 'computer.stop', subject: { computer: 'd1' } }],
  value: what,
  run: () => {
    ran.push(what);
    return `did ${what}`;
  },
});

/** How a request was refused, once it is. */
const refusal = async (asked: Promise<unknown>): Promise<Refusal> => {
  const err = await asked.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (!(err instanceof Refusal)) throw err ?? new Error('it ran');
  return err;
};

describe('work an agent asks this host to do', () => {
  it('runs at once and asks nothing of the server when it needs nothing', async () => {
    const t = await setup();
    expect(await t.gate.run(t.chatId, { uses: [], value: null, run: () => 'free' })).toBe('free');
    expect(t.server.calls).toEqual([]);
  });

  it('waits for the person, runs once, and says what runs by its hash', async () => {
    const t = await setup();
    const ran: string[] = [];
    const asked = t.gate.run(t.chatId, work(ran));
    const card = await t.card();
    // Bypass mode answers no sensitive card.
    expect(ran).toEqual([]);
    expect(card).toMatchObject({
      chatId: t.chatId,
      request: { tool: 'Restart Patch', sensitive: { actionId: 'computer.stop' } },
    });
    expect(card.expiry).toBeUndefined();
    t.answer(card.requestId, 'approve');
    expect(await asked).toBe('did stop');
    expect(ran).toEqual(['stop']);
    expect(t.server.calls.map((c) => c.body)).toEqual([
      { chatId: t.chatId, uses: work([]).uses, digest: digestOf(work([])) },
      {
        chatId: t.chatId,
        uses: work([]).uses,
        digest: digestOf(work([])),
        approvalId: card.requestId,
      },
    ]);
    // The host itself asks: the call names no chat to be judged as.
    expect(t.server.calls.every((c) => c.chatId === undefined)).toBe(true);
  });

  it('does not run when the person says no, and is told so', async () => {
    const t = await setup();
    const ran: string[] = [];
    const asked = refusal(t.gate.run(t.chatId, work(ran)));
    t.answer((await t.card()).requestId, 'deny');
    const { status, code, message } = await asked;
    expect([status, code]).toEqual([403, 'approval_denied']);
    expect(message).toContain('said no');
    expect(ran).toEqual([]);
  });

  it('waits for as long as it takes, asks the server nothing more, and runs once it is answered', async () => {
    const t = await setup();
    vi.useFakeTimers();
    const ran: string[] = [];
    const asked = t.gate.run(t.chatId, work(ran));
    const { requestId } = await t.card();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(true);
    expect(t.server.cancelled).toEqual([]);
    expect(t.server.calls).toHaveLength(1);
    expect(ran).toEqual([]);
    t.answer(requestId, 'approve');
    expect(await asked).toBe('did stop');
    expect(ran).toEqual(['stop']);
  });

  it('is cancelled when the chat is stopped with the card open, its turn over or not', async () => {
    const t = await setup();
    const ran: string[] = [];
    const asked = refusal(t.gate.run(t.chatId, work(ran)));
    const { requestId } = await t.card();
    await t.daemon.stopChat(t.chatId, 'user');
    expect((await asked).code).toBe('stopped');
    expect(t.server.cancelled).toEqual([requestId]);
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(false);
    expect(ran).toEqual([]);
  });

  it('does not run when the turn ends between the answer and the work', async () => {
    const t = await setup();
    const turn = new AbortController();
    vi.spyOn(t.daemon.turnControl, 'signalOf').mockReturnValue(turn.signal);
    const ran: string[] = [];
    const asked = refusal(t.gate.run(t.chatId, work(ran)));
    const { requestId } = await t.card();
    t.answer(requestId, 'approve');
    turn.abort();
    expect((await asked).code).toBe('stopped');
    expect(ran).toEqual([]);
  });

  it('runs once for a caller that has gone, as the same chat, and tells the chat what came of it', async () => {
    const t = await setup();
    const left = new AbortController();
    const ran: string[] = [];
    const run = { method: 'POST', path: '/x', body: { a: 1 }, restricted: false };
    const asked = refusal(t.gate.run(t.chatId, work(ran), { left: left.signal, run: () => run }));
    const { requestId } = await t.card();
    left.abort();
    expect((await asked).code).toBe('call_gone');
    t.rerun((approvalId) => t.gate.run(t.chatId, work(ran), { approvalId }));
    t.answer(requestId, 'approve');
    await vi.waitFor(() => expect(t.told).toHaveLength(1));
    expect(ran).toEqual(['stop']);
    expect(t.reruns).toEqual([{ approvalId: requestId, restricted: false }]);
    expect(t.told[0]).toContain(`permission:${requestId}`);
    expect(t.told[0]).toContain('agent.permission-ran');
    expect(t.daemon.permissions.snapshot()).toEqual([]);
  });

  it('has the host keep the restriction it was asked under, and add to it', async () => {
    const t = await setup();
    const left = new AbortController();
    const run = { method: 'POST', path: '/x', body: {}, restricted: true };
    const asked = refusal(t.gate.run(t.chatId, work([]), { left: left.signal, run: () => run }));
    const { requestId } = await t.card();
    left.abort();
    await asked;
    t.answer(requestId, 'approve');
    await vi.waitFor(() => expect(t.reruns).toHaveLength(1));
    expect(t.reruns[0]!.restricted).toBe(true);
  });

  it('adds to the restriction when the chat has become restricted since', async () => {
    const t = await setup();
    const left = new AbortController();
    const run = { method: 'POST', path: '/x', body: {}, restricted: false };
    const asked = refusal(t.gate.run(t.chatId, work([]), { left: left.signal, run: () => run }));
    const { requestId } = await t.card();
    left.abort();
    await asked;
    t.restrict();
    t.answer(requestId, 'approve');
    await vi.waitFor(() => expect(t.reruns).toHaveLength(1));
    expect(t.reruns[0]!.restricted).toBe(true);
  });

  it('identical requests share one card and one of them runs', async () => {
    const t = await setup();
    const ran: string[] = [];
    const both = [t.gate.run(t.chatId, work(ran)), t.gate.run(t.chatId, work(ran))].map((p) =>
      p.catch((e: Refusal) => e.code),
    );
    const { requestId } = await t.card();
    await vi.waitFor(() => expect(t.server.calls).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    t.answer(requestId, 'approve');
    expect((await Promise.all(both)).sort()).toEqual(['approval_used', 'did stop']);
    expect(ran).toEqual(['stop']);
    expect(t.shown()).toHaveLength(1);
  });

  it('different requests from one chat each have their own card and answer', async () => {
    const t = await setup();
    const ran: string[] = [];
    const first = refusal(t.gate.run(t.chatId, work(ran, 'one')));
    const one = await t.card(1);
    const second = t.gate.run(t.chatId, work(ran, 'two'));
    const two = await t.card(2);
    t.answer(two.requestId, 'approve');
    expect(await second).toBe('did two');
    t.answer(one.requestId, 'deny');
    expect((await first).code).toBe('approval_denied');
    expect(ran).toEqual(['two']);
  });

  it('says outside content is behind it, from this host’s record', async () => {
    const t = await setup();
    t.restrict();
    void t.gate.run(t.chatId, work([])).catch(() => undefined);
    await t.card();
    expect(t.server.calls[0]!.body).toMatchObject({ restricted: true });
  });

  it.each([1, 2, 3])(
    'shows the card of a subagent %i deep on the chat the person has open',
    async (depth) => {
      const t = await setup();
      let id = t.chatId;
      for (let i = 0; i < depth; i++) {
        const helper = { parentChatId: id, prompt: 'task', title: `Helper ${i}` };
        ({ id } = await t.daemon.delegates.prepare(helper).run());
      }
      const asked = t.gate.run(id, work([]));
      const card = await t.card();
      expect(card.chatId).toBe(t.chatId);
      t.answer(card.requestId, 'approve');
      expect(await asked).toBe('did stop');
    },
  );
});

describe('who may approve', () => {
  it('only the person in an app: a spoken yes finds nothing to answer, and any other approval throws', async () => {
    const t = await setup();
    const asked = t.gate.run(t.chatId, work([]));
    const { requestId } = await t.card();
    expect(t.daemon.permissions.approvalsFor(t.chatId)).toEqual([]);
    for (const decision of [
      'approve',
      'approve_with_edits',
      'approve_with_session_allow',
    ] as const) {
      expect(() => t.daemon.permissions.respond({ requestId, decision })).toThrow(
        'approved only by the person in an app',
      );
    }
    expect(t.daemon.permissions.hasPending(t.chatId)).toBe(true);
    t.answer(requestId, 'approve');
    await asked;
  });
});

describe('when the server cannot say yes', () => {
  it('offline, nothing runs and nobody is asked', async () => {
    const t = await setup();
    const { AccountsRpcError } = await import('../src/accountsClient.js');
    t.server.down = () => {
      throw new AccountsRpcError('link_offline', 'the link is down');
    };
    const ran: string[] = [];
    const err = await refusal(t.gate.run(t.chatId, work(ran)));
    expect([err.status, err.code]).toEqual([503, 'link_offline']);
    expect(ran).toEqual([]);
    expect(t.shown()).toEqual([]);
  });

  it('a server from before approvals is said to be too old, and nothing runs', async () => {
    const t = await setup();
    t.server.down = () => ({ status: 404, body: { error: 'not_found' } });
    const ran: string[] = [];
    expect((await refusal(t.gate.run(t.chatId, work(ran)))).code).toBe('server_too_old');
    expect(ran).toEqual([]);
  });

  it('a second question for the same request is a refusal, never a second card', async () => {
    const t = await setup();
    const ran: string[] = [];
    const asked = refusal(t.gate.run(t.chatId, work(ran)));
    const { requestId } = await t.card();
    // The answer reaches this host and not the server.
    const changed = t.server.request;
    let again = 0;
    t.server.down = () => {
      t.server.down = undefined;
      again++;
      return {
        status: 403,
        body: {
          error: 'approval_required',
          approvalId: 'second',
          expiresAt: Date.now() + 1000,
          card: {
            actionId: 'computer.stop',
            area: 'computers',
            title: 'Restart Patch',
            details: [],
            canAlways: true,
          },
        },
      };
    };
    t.daemon.permissions.respond({ requestId, decision: 'approve', fromApp: true });
    expect((await asked).code).toBe('approval_not_given');
    expect(again).toBe(1);
    expect(changed).toBe(t.server.request);
    expect(t.shown()).toHaveLength(1);
    await vi.waitFor(() => expect(t.server.cancelled).toContain('second'));
    expect(ran).toEqual([]);
  });

  it('work that fails after the approval was spent is a failure no tool repeats by itself', async () => {
    const t = await setup();
    const asked = refusal(
      t.gate.run(t.chatId, {
        ...work([]),
        run: () => {
          throw new Error('disk full');
        },
      }),
    );
    t.answer((await t.card()).requestId, 'approve');
    const err = await asked;
    expect(err.status).toBe(504);
    expect(err.message).toContain('disk full');
  });
});

describe('a request the server runs itself', () => {
  it('is sent again with the approval', async () => {
    const t = await setup();
    const sent: unknown[] = [];
    const asked = t.gate.withApproval(t.chatId, async (asking) => {
      sent.push(asking);
      const answer = await t.server.request({
        method: 'POST',
        path: '/api/permissions/check',
        body: { uses: work([]).uses, ...asking },
      });
      throwIfSensitive(sensitiveIn(answer));
      return 'relayed';
    });
    const { requestId } = await t.card();
    t.answer(requestId, 'approve');
    expect(await asked).toBe('relayed');
    expect(sent).toEqual([{}, { approvalId: requestId }]);
  });

  it('that nobody asks about is answered as the refusal it is', () => {
    const body = {
      error: 'approval_required',
      approvalId: 'a',
      expiresAt: 1,
      card: {
        actionId: 'computer.stop',
        area: 'computers',
        title: 'Restart Patch',
        details: [],
        canAlways: true,
      },
    };
    const needed = sensitiveIn({ status: 403, body });
    expect(() => throwIfSensitive(needed)).toThrow(ApprovalNeeded);
    expect(sensitiveIn({ status: 403, body: { error: 'forbidden' } })).toBeUndefined();
    expect(sensitiveIn({ status: 200, body })).toBeUndefined();
  });
});

describe('a caller that has gone', () => {
  const leave = async (t: Awaited<ReturnType<typeof setup>>, withRun: boolean) => {
    const left = new AbortController();
    const run = { method: 'POST', path: '/x', body: {}, restricted: false };
    const asked = refusal(
      t.gate.run(t.chatId, work([]), { left: left.signal, ...(withRun ? { run: () => run } : {}) }),
    );
    const { requestId } = await t.card();
    left.abort();
    expect((await asked).code).toBe('call_gone');
    return requestId;
  };

  it('has its chat told of a no as well, and nothing runs', async () => {
    const t = await setup();
    const requestId = await leave(t, true);
    t.answer(requestId, 'deny');
    await vi.waitFor(() => expect(t.told).toHaveLength(1));
    expect(t.told[0]).toContain('agent.permission-denied');
    expect(t.reruns).toEqual([]);
  });

  it('with nothing to run it by, ends the request and cancels the approval at once', async () => {
    const t = await setup();
    const requestId = await leave(t, false);
    expect(t.daemon.permissions.snapshot()).toEqual([]);
    await vi.waitFor(() => expect(t.server.cancelled).toContain(requestId));
    expect(t.told).toEqual([]);
  });

  it('is not run a second time when the person answers twice', async () => {
    const t = await setup();
    const requestId = await leave(t, true);
    t.rerun(async () => 'done');
    t.answer(requestId, 'approve');
    t.daemon.permissions.respond({ requestId, decision: 'approve', fromApp: true });
    await vi.waitFor(() => expect(t.told).toHaveLength(1));
    expect(t.reruns).toHaveLength(1);
  });
});

describe('the cancels owed when a host goes down', () => {
  it('are sent before the next request, and when the link is next up', async () => {
    const t = await setup();
    t.server.down = () => {
      throw new Error('offline');
    };
    new OwedCancels({ file: t.file, serverApi: t.server.request, logger }).cancel('owed');

    const server = new ApprovalServer();
    const after = new OwedCancels({ file: t.file, serverApi: server.request, logger });
    server.down = t.server.down;
    await expect(after.settle()).rejects.toThrow('offline');
    expect(readFileSync(t.file, 'utf8')).toContain('owed');
    server.down = undefined;
    after.flush();
    await after.settle();
    expect(server.cancelled).toEqual(['owed']);
    expect(JSON.parse(readFileSync(t.file, 'utf8'))).toEqual([]);
  });

  it('an unreadable record is logged and does not stop the host', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-cards-'));
    const file = join(dir, 'open.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, '{');
    const errors: unknown[] = [];
    const log = { ...logger, error: (...a: unknown[]) => void errors.push(a) } as typeof logger;
    const server = new ApprovalServer();
    await new OwedCancels({ file, serverApi: server.request, logger: log }).settle();
    expect(errors).toHaveLength(1);
    expect(existsSync(file)).toBe(true);
  });
});

describe('what is hashed', () => {
  it('is the same whatever order the values came in, and different when any of them is', () => {
    const uses = work([]).uses;
    const of = (value: unknown) => digestOf({ uses, value });
    expect(of({ a: 1, b: { c: 2, d: 3 } })).toBe(of({ b: { d: 3, c: 2 }, a: 1 }));
    expect(of({ a: 1 })).not.toBe(of({ a: 2 }));
    expect(of([1, 2])).not.toBe(of([2, 1]));
  });
});
