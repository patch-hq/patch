// How a host's frames become the server's record, and the ledger that lets the
// server take a resent outbox position once (spec/01 § Host outbox).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { HostIngest } from '../src/host-ingest.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { ChatRegistry } from '../src/chat-registry.js';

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

  function make(managerHostId?: () => string | null) {
    const chatLogStore = new ChatLogStore({ dataDir: dir, logger });
    const chatRegistry = new ChatRegistry({ logger });
    const ingest = new HostIngest({
      chatLogStore,
      chatRegistry,
      logger,
      dataDir: dir,
      ...(managerHostId ? { managerHostId } : {}),
    });
    return { chatLogStore, chatRegistry, ingest };
  }

  describe('what a frame became', () => {
    it('records a new entry, and says a resend of it is a duplicate', () => {
      const { ingest, chatLogStore } = make();
      expect(ingest.record(say(0))).toEqual({ verdict: 'recorded', broadcast: true });
      expect(ingest.record(say(0))).toEqual({ verdict: 'duplicate', broadcast: false });
      expect(chatLogStore.read('c1', -1)).toHaveLength(1);
    });

    it('refuses an entry that contradicts the record, with the reason', () => {
      const { ingest, chatLogStore } = make();
      ingest.record(say(0));
      const result = ingest.record({
        type: 'chat.tool_call',
        chatId: 'c1',
        seq: 0,
        tool: 'Bash',
        args: {},
        callId: 'k',
      } as WireEvent);
      expect(result.verdict).toBe('refused');
      expect(result.reason).toMatch(/contradicts/);
      expect(chatLogStore.read('c1', -1)).toHaveLength(1);
    });

    it('takes a turn boundary into the record without showing it to anyone', () => {
      const { ingest } = make();
      expect(
        ingest.record({
          type: 'chat.turn_started',
          chatId: 'c1',
          turnId: 't1',
          seq: -1,
        } as WireEvent),
      ).toEqual({ verdict: 'recorded', broadcast: false });
    });

    it('ignores what the record does not keep, and lets it through', () => {
      const { ingest } = make();
      expect(
        ingest.record({
          type: 'chat.message_delta',
          chatId: 'c1',
          messageSeq: 1,
          delta: 'x',
        } as WireEvent),
      ).toEqual({ verdict: 'ignored', broadcast: true });
    });

    it('knows a thread that is not the sender’s to write', () => {
      const { ingest } = make(() => 'd-manager');
      const stray = { ...say(0), chatId: 'thread_manager' } as WireEvent;
      expect(ingest.isForeignSpecialThread(stray, 'd-other')).toBe(true);
      expect(ingest.isForeignSpecialThread(stray, 'd-manager')).toBe(false);
      expect(ingest.isForeignSpecialThread(say(0), 'd-other')).toBe(false);
    });
  });

  describe('the outbox ledger', () => {
    it('takes a position once: a resend of it is already taken', () => {
      const { ingest } = make();
      ingest.beginOutbox('d1', 'e1');
      expect(ingest.alreadyTaken('d1', 0)).toBe(false);
      ingest.taken('d1', 0);
      ingest.taken('d1', 1);
      expect(ingest.alreadyTaken('d1', 1)).toBe(true);
      expect(ingest.alreadyTaken('d1', 2)).toBe(false);
    });

    it('keeps what was acknowledged across a server restart, and takes what was not again', async () => {
      const first = make();
      first.ingest.beginOutbox('d1', 'e1');
      first.ingest.taken('d1', 0);
      first.ingest.taken('d1', 1);
      await first.ingest.flush('d1', 1);
      first.ingest.taken('d1', 2); // handled, but the process died before the acknowledgement
      const second = make();
      second.ingest.beginOutbox('d1', 'e1');
      expect(second.ingest.alreadyTaken('d1', 1)).toBe(true);
      expect(second.ingest.alreadyTaken('d1', 2)).toBe(false);
    });

    it('counts from the start again when the host’s outbox is a new one', async () => {
      const first = make();
      first.ingest.beginOutbox('d1', 'e1');
      first.ingest.taken('d1', 40);
      await first.ingest.flush('d1', 40);
      const second = make();
      second.ingest.beginOutbox('d1', 'e2');
      expect(second.ingest.alreadyTaken('d1', 0)).toBe(false);
      expect(second.ingest.alreadyTaken('d1', 40)).toBe(false);
    });

    it('writes the chats’ statuses with the record, before a position is acknowledged', async () => {
      const { ingest, chatRegistry } = make();
      let flushed = 0;
      const flush = chatRegistry.flush.bind(chatRegistry);
      chatRegistry.flush = () => {
        flushed += 1;
        flush();
      };
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 0);
      await ingest.flush('d1', 0);
      expect(flushed).toBe(1);
    });

    it('does not carry a position past a failed flush: the host’s resend is taken again', async () => {
      const { ingest, chatLogStore } = make();
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 0);
      chatLogStore.makeDurable = () => {
        throw new Error('disk full');
      };
      await expect(ingest.flush('d1', 0)).rejects.toThrow('disk full');
      expect(ingest.alreadyTaken('d1', 0)).toBe(false);
    });

    it('writes the ledger whole or not at all, and refuses to start on a damaged one', async () => {
      const { ingest } = make();
      ingest.beginOutbox('d1', 'e1');
      ingest.taken('d1', 3);
      await ingest.flush('d1', 3);
      const saved = JSON.parse(
        readFileSync(join(dir, 'host-outbox-ledger.json'), 'utf8'),
      ) as Record<string, { epoch: string; through: number }>;
      expect(saved['d1']).toEqual({ epoch: 'e1', through: 3 });
      rmSync(join(dir, 'host-outbox-ledger.json'));
      writeFileSync(join(dir, 'host-outbox-ledger.json'), '{nope');
      expect(() => make()).toThrow();
    });
  });
});
