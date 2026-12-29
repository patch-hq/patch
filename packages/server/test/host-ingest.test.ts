// How a host's frames become the server's record, and the ledger that lets the
// server take a resent outbox position once (spec/01 § Host outbox).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { ChatErrorEvent, type WireEvent } from '@patch/wire';
import { HostIngest } from '../src/host-ingest.js';
import { openStore } from './records/fixture.js';

const logger = pino({ level: 'silent' });
const say = (seq: number, content = `m${seq}`): WireEvent =>
  ({ type: 'chat.message', chatId: 'c1', role: 'assistant', content, seq }) as WireEvent;

describe('host ingest', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-ingest-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const chatState = {
    open: async () => undefined,
    held: () => undefined,
    setMessageCount: async () => undefined,
  };

  async function make(log = logger) {
    const { store: records } = await openStore();
    const ingest = new HostIngest({
      records,
      chatState,
      logger: log,
      dataDir: dir,
    });
    return { records, ingest };
  }

  describe('what a frame became', () => {
    it('records a new entry, and says a resend of it is a duplicate', async () => {
      const { ingest, records } = await make();
      expect(await ingest.record(say(0))).toEqual({ verdict: 'recorded', broadcast: true });
      expect(await ingest.record(say(0))).toEqual({ verdict: 'duplicate', broadcast: false });
      expect((await records.page('c1', { limit: 10 })).entries).toHaveLength(1);
    });

    it('refuses an entry that contradicts the record, with the reason', async () => {
      const { ingest, records } = await make();
      await ingest.record(say(0));
      const result = await ingest.record({
        type: 'chat.tool_call',
        chatId: 'c1',
        seq: 0,
        tool: 'Bash',
        args: {},
        callId: 'k',
      } as WireEvent);
      expect(result.verdict).toBe('refused');
      expect(result.reason).toMatch(/contradicts/);
      expect((await records.page('c1', { limit: 10 })).entries).toHaveLength(1);
    });

    it('logs which entry was refused and what holds its place, and none of what either says', async () => {
      const error = vi.fn();
      const { ingest } = await make({ ...logger, error } as never);
      await ingest.record(say(4, 'held words'));
      await ingest.record({ ...say(4, 'sent words'), role: 'user' } as WireEvent);
      expect(error.mock.calls[0]![0]).toEqual({
        refusedEntry: {
          chatId: 'c1',
          seq: 4,
          sent: 'chat.message (user)',
          held: 'chat.message (assistant)',
        },
      });
    });

    it('takes a turn boundary into the record without showing it to anyone', async () => {
      const { ingest } = await make();
      expect(
        await ingest.record({
          type: 'chat.turn_started',
          chatId: 'c1',
          turnId: 't1',
          seq: -1,
        } as WireEvent),
      ).toEqual({ verdict: 'recorded', broadcast: false });
    });

    it("files a side thread's failed turn on that thread, and shows it in no other", async () => {
      const { store: records } = await openStore();
      const root = { branchId: 'b0', parentBranchId: null, forkFromSeq: null };
      const side = { branchId: 'b1', parentBranchId: 'b0', forkFromSeq: 0, sideThread: true };
      const branches = [root, side].map((b) => ({ ...b, label: b.branchId, createdAt: 0 }));
      const ingest = new HostIngest({
        records,
        chatState: { ...chatState, held: () => ({ branches, activeBranchId: 'b0' }) as never },
        logger,
        dataDir: dir,
      });
      await ingest.record(say(0));
      // As it arrives: read by the frame's own format, which must keep the branch.
      const failed = ChatErrorEvent.parse({
        type: 'chat.error',
        chatId: 'c1',
        seq: 1,
        branchId: 'b1',
        error: { code: 'folder_missing', message: 'the folder is gone' },
      });
      expect(await ingest.record(failed)).toEqual({ verdict: 'recorded', broadcast: false });
      const read = async (branchId: string) =>
        (
          await records.page('c1', { limit: 10, track: { branches: branches as never, branchId } })
        ).entries.map((e) => (e as WireEvent).type);
      expect(await read('b0')).toEqual(['chat.message']);
      expect(await read('b1')).toEqual(['chat.message', 'chat.error']);
    });

    it('ignores what the record does not keep, and lets it through', async () => {
      const { ingest } = await make();
      expect(
        await ingest.record({
          type: 'chat.message_delta',
          chatId: 'c1',
          messageSeq: 1,
          delta: 'x',
        } as WireEvent),
      ).toEqual({ verdict: 'ignored', broadcast: true });
    });

    it('says when everything recorded so far is on disk', async () => {
      const { ingest, records } = await make();
      const pending = Promise.all([ingest.record(say(0)), ingest.record(say(1))]);
      await ingest.drained();
      expect((await records.facts('c1')).highWater).toBe(1);
      await pending;
    });
  });

  describe('the commit', () => {
    it('takes frames that arrive together in one write, and answers each in order', async () => {
      const { ingest, records } = await make();
      const append = vi.spyOn(records, 'append');
      const answers = await Promise.all([
        ingest.record(say(0)),
        ingest.record(say(1)),
        ingest.record(say(2)),
      ]);
      expect(answers.map((a) => a.verdict)).toEqual(['recorded', 'recorded', 'recorded']);
      expect(append).toHaveBeenCalledTimes(2);
      expect(append.mock.calls[1]![0]).toHaveLength(2);
    });

    it('keeps nothing and rejects every frame of a write that could not be made', async () => {
      const { ingest, records } = await make();
      vi.spyOn(records, 'append').mockRejectedValueOnce(new Error('disk full'));
      await expect(Promise.all([ingest.record(say(0)), ingest.record(say(1))])).rejects.toThrow(
        'disk full',
      );
      expect(await ingest.record(say(0))).toEqual({ verdict: 'recorded', broadcast: true });
    });

    it('holds an approval while it waits, and a question until it is answered', async () => {
      const { ingest, records } = await make();
      const ask = (requestId: string, tool: string) =>
        ({
          type: 'chat.permission_request',
          chatId: 'c1',
          requestId,
          seq: 3,
          branchId: 'c1-b0',
          request: { tool, input: {} },
        }) as unknown as WireEvent;
      await ingest.record(ask('a', 'Bash'));
      await ingest.record(ask('q', 'AskUserQuestion'));
      expect(
        (await records.openRequests('c1'))
          .map((r) => (r as { requestId: string }).requestId)
          .sort(),
      ).toEqual(['a', 'q']);
      await ingest.record({
        type: 'chat.permission_response',
        chatId: 'c1',
        requestId: 'q',
        decision: 'allow',
      } as unknown as WireEvent);
      expect(
        (await records.openRequests('c1')).map((r) => (r as { requestId: string }).requestId),
      ).toEqual(['a']);
    });
  });

  describe('the outbox ledger', () => {
    it('takes a position once: a resend of it is already taken', async () => {
      const { ingest } = await make();
      ingest.beginOutbox('d1', 'e1');
      expect(ingest.alreadyTaken('d1', 0)).toBe(false);
      ingest.taken('d1', 0);
      ingest.taken('d1', 1);
      expect(ingest.alreadyTaken('d1', 1)).toBe(true);
      expect(ingest.alreadyTaken('d1', 2)).toBe(false);
    });

    it('keeps what was acknowledged across a server restart, and takes what was not again', async () => {
      const first = await make();
      first.ingest.beginOutbox('d1', 'e1');
      first.ingest.taken('d1', 0);
      first.ingest.taken('d1', 1);
      await first.ingest.flush('d1', 1);
      first.ingest.taken('d1', 2); // handled, but the process died before the acknowledgement
      const second = await make();
      second.ingest.beginOutbox('d1', 'e1');
      expect(second.ingest.alreadyTaken('d1', 1)).toBe(true);
      expect(second.ingest.alreadyTaken('d1', 2)).toBe(false);
    });

    it('counts from the start again when the host’s outbox is a new one', async () => {
      const first = await make();
      first.ingest.beginOutbox('d1', 'e1');
      first.ingest.taken('d1', 40);
      await first.ingest.flush('d1', 40);
      const second = await make();
      second.ingest.beginOutbox('d1', 'e2');
      expect(second.ingest.alreadyTaken('d1', 0)).toBe(false);
      expect(second.ingest.alreadyTaken('d1', 40)).toBe(false);
    });

    it('does not carry a position past a failed ledger write: the host’s resend is taken again', async () => {
      const { ingest } = await make();
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 0);
      rmSync(dir, { recursive: true, force: true });
      writeFileSync(dir, 'in the way');
      await expect(ingest.flush('d1', 0)).rejects.toThrow();
      expect(ingest.alreadyTaken('d1', 0)).toBe(false);
      rmSync(dir);
      mkdirSync(dir);
    });

    it('writes the ledger whole or not at all, and refuses to start on a damaged one', async () => {
      const { ingest } = await make();
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 3);
      await ingest.flush('d1', 3);
      const saved = JSON.parse(
        readFileSync(join(dir, 'host-outbox-ledger.json'), 'utf8'),
      ) as Record<string, { epoch: string; through: number }>;
      expect(saved['d1']).toEqual({ epoch: 'e1', through: 3 });
      rmSync(join(dir, 'host-outbox-ledger.json'));
      writeFileSync(join(dir, 'host-outbox-ledger.json'), '{nope');
      await expect(make()).rejects.toThrow();
    });
  });
});
