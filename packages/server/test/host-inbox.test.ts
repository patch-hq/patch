// What a person says to a host goes through the host's inbox: written to the
// server's disk and numbered before anyone is told it was accepted, sent until the
// host acknowledges the position, and kept across a server restart (spec/01 §
// Host inbox). A message held too long is replaced by a notice, never dropped.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import { decode, type WireEvent } from '@patch/wire';
import { InboundHostLink } from '../src/host-link.js';
import { HostInbox, HELD_INPUT_MAX_AGE_MS } from '../src/host-inbox.js';
import { HostIngest } from '../src/host-ingest.js';
import { ChatLogStore } from '../src/chat-log-store.js';
import { ChatRegistry } from '../src/chat-registry.js';

const logger = pino({ level: 'silent' });

class FakeSocket extends EventEmitter {
  sent: WireEvent[] = [];
  send(data: string | Buffer): void {
    this.sent.push(decode(Buffer.from(data)));
  }
  close(): void {
    this.emit('close');
  }
}

const input = (localId: string): WireEvent =>
  ({ type: 'chat.input', chatId: 'c1', message: `text ${localId}`, localId }) as WireEvent;
const idOf = (e: WireEvent): string => (e as { localId: string }).localId;

describe('the host inbox', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-inbox-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const open = (now?: () => number) =>
    new HostInbox({ dataDir: dir, logger, ...(now ? { now } : {}) });

  it('numbers what it keeps per host, from 0, in the order it was sent', () => {
    const inbox = open();
    expect(inbox.append('d1', 'srf-1', input('L1')).position).toBe(0);
    expect(inbox.append('d1', 'srf-1', input('L2')).position).toBe(1);
    expect(inbox.append('d2', 'srf-1', input('L3')).position).toBe(0);
    expect(inbox.pending('d1').map((e) => idOf(e.event))).toEqual(['L1', 'L2']);
  });

  it('keeps a message across a server restart, with the position the host will be sent', () => {
    open().append('d1', 'srf-1', input('L1'));
    open().append('d1', 'srf-1', input('L2'));
    const restarted = open();
    expect(restarted.pending('d1').map((e) => [e.position, idOf(e.event)])).toEqual([
      [0, 'L1'],
      [1, 'L2'],
    ]);
    // And numbering carries on rather than starting again.
    expect(restarted.append('d1', 'srf-1', input('L3')).position).toBe(2);
  });

  it('does not send a message again across a restart once the host acknowledged it', () => {
    const inbox = open();
    const epoch = inbox.epochOf('d1');
    inbox.append('d1', 'srf-1', input('L1'));
    inbox.append('d1', 'srf-1', input('L2'));
    inbox.ack('d1', epoch, 0);
    const restarted = open();
    expect(restarted.pending('d1').map((e) => idOf(e.event))).toEqual(['L2']);
    expect(restarted.epochOf('d1')).toBe(epoch);
    expect(restarted.append('d1', 'srf-1', input('L3')).position).toBe(2);
  });

  it('ignores an acknowledgement that names a different inbox', () => {
    const inbox = open();
    inbox.append('d1', 'srf-1', input('L1'));
    inbox.ack('d1', 'some-other-epoch', 5);
    expect(inbox.pending('d1')).toHaveLength(1);
  });

  it('is on disk when append returns: a second reader sees it without any flush', () => {
    const inbox = open();
    inbox.append('d1', 'srf-1', input('L1'));
    expect(readFileSync(join(dir, 'host-inbox', 'd1.jsonl'), 'utf8')).toContain('"localId":"L1"');
  });

  it('refuses a frame that is not an inbox event', () => {
    expect(() =>
      open().append('d1', 'srf-1', { type: 'chat.stop_request', chatId: 'c1' } as WireEvent),
    ).toThrow(/not an inbox event/);
  });

  it('throws when it cannot write, so the message is never reported accepted', () => {
    const inbox = new HostInbox({ dataDir: dir, logger });
    inbox.append('d1', 'srf-1', input('L1'));
    rmSync(join(dir, 'host-inbox'), { recursive: true, force: true });
    expect(() => inbox.append('d1', 'srf-1', input('L2'))).toThrow();
    // Nothing was half-recorded: the failed message holds no position.
    expect(inbox.pending('d1').map((e) => idOf(e.event))).toEqual(['L1']);
  });

  it('survives a torn last line from a crash mid-write', () => {
    open().append('d1', 'srf-1', input('L1'));
    appendFileSync(join(dir, 'host-inbox', 'd1.jsonl'), '{"p":1,"s":"srf-1","e":{"type":"chat.in');
    const restarted = open();
    expect(restarted.pending('d1').map((e) => idOf(e.event))).toEqual(['L1']);
  });

  it('refuses to start on an inbox file it cannot read, rather than guess', () => {
    open().append('d1', 'srf-1', input('L1'));
    writeFileSync(join(dir, 'host-inbox', 'd1.jsonl'), 'not json\n');
    expect(() => open()).toThrow(/damaged/);
  });

  it('is rewritten with only what is owed once enough is acknowledged', () => {
    const inbox = new HostInbox({ dataDir: dir, logger, compactAfter: 3 });
    const epoch = inbox.epochOf('d1');
    for (let i = 0; i < 4; i++) inbox.append('d1', 'srf-1', input(`L${i}`));
    inbox.ack('d1', epoch, 2);
    const lines = readFileSync(join(dir, 'host-inbox', 'd1.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(lines).toHaveLength(3); // epoch, ack, the one still owed
    const restarted = open();
    expect(restarted.pending('d1').map((e) => idOf(e.event))).toEqual(['L3']);
    expect(restarted.append('d1', 'srf-1', input('L4')).position).toBe(4);
  });

  it('forgetting a host drops what was owed to it from memory and disk', () => {
    const inbox = open();
    inbox.append('d1', 'srf-1', input('L1'));
    inbox.forget('d1');
    expect(inbox.pending('d1')).toEqual([]);
    expect(open().pending('d1')).toEqual([]);
  });

  it('hands a replaced host’s messages to its replacement, in order, and leaves nothing behind', () => {
    const inbox = open();
    inbox.append('d1', 'srf-1', input('L1'));
    inbox.append('d1', 'srf-2', input('L2'));
    expect(inbox.handOver('d1', 'd2')).toBe(2);
    expect(inbox.pending('d2').map((e) => [e.position, idOf(e.event)])).toEqual([
      [0, 'L1'],
      [1, 'L2'],
    ]);
    expect(inbox.pending('d1')).toEqual([]);
    expect(open().pending('d1')).toEqual([]);
    expect(open().pending('d2')).toHaveLength(2);
  });

  it('keeps messages in memory only when it has no data directory', () => {
    const inbox = new HostInbox({ logger });
    inbox.append('d1', 'srf-1', input('L1'));
    expect(inbox.pending('d1')).toHaveLength(1);
  });

  describe('a message held past the limit', () => {
    it('becomes a notice at the same position, on disk, not a silent drop', () => {
      let now = 1_000;
      const inbox = open(() => now);
      inbox.append('d1', 'srf-1', input('L1'));
      inbox.append('d1', 'srf-1', input('L2'));
      now += HELD_INPUT_MAX_AGE_MS + 1;
      inbox.append('d2', 'srf-1', input('L3'));
      const told: string[] = [];
      inbox.setOnExpired((e) => told.push(...e.map((x) => x.notice.event.chatId)));
      inbox.expireDue();
      expect(told).toEqual(['c1', 'c1']);
      const kinds = (i: HostInbox, h: string) =>
        i.pending(h).map((e) => [e.position, e.event.type]);
      expect(kinds(inbox, 'd1')).toEqual([
        [0, 'chat.held_input_expired'],
        [1, 'chat.held_input_expired'],
      ]);
      expect(kinds(inbox, 'd2')).toEqual([[0, 'chat.input']]);
      // The same after a restart: the notice, not the message, and told once.
      const restarted = open(() => now);
      expect(kinds(restarted, 'd1')).toEqual(kinds(inbox, 'd1'));
      expect(restarted.pending('d1')[0]!.event).toEqual({
        type: 'chat.held_input_expired',
        chatId: 'c1',
        text: 'text L1',
        heldAt: 1_000,
        hostName: 'd1',
      });
      const toldAgain: string[] = [];
      restarted.setOnExpired((e) => toldAgain.push(...e.map((x) => x.notice.event.chatId)));
      restarted.expireDue();
      expect(toldAgain).toEqual([]);
    });
  });
});

describe('a held message that expires is said in its chat, never dropped silently', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-inbox-exp-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const linkOver = (inbox: HostInbox, onHeldExpired?: (e: never) => void) =>
    new InboundHostLink({
      logger,
      inbox,
      ingest: new HostIngest({
        chatLogStore: new ChatLogStore({ logger }),
        chatRegistry: new ChatRegistry({ logger }),
        logger,
      }),
      ...(onHeldExpired ? { onHeldExpired } : {}),
    });

  it('tells every surface in the chat at the moment it expires, by timer, and the host gets the notice, not the message', () => {
    let now = 1_000;
    const inbox = new HostInbox({
      dataDir: dir,
      logger,
      now: () => now,
      hostName: () => 'Studio Mac',
    });
    const told: string[] = [];
    const link = linkOver(
      inbox,
      (expired: readonly { notice: { event: { chatId: string } } }[]) =>
        told.push(...expired.map((e) => e.notice.event.chatId)) as never,
    );
    const seen: WireEvent[] = [];
    link.onEvent((e) => void seen.push(e));
    vi.useFakeTimers();
    try {
      link.sendTo('d1', 'srf-1', input('L1'));
      now += HELD_INPUT_MAX_AGE_MS + 1;
      vi.advanceTimersByTime(HELD_INPUT_MAX_AGE_MS + 2);
    } finally {
      vi.useRealTimers();
    }
    expect(told).toEqual(['c1']);
    expect(seen).toHaveLength(1);
    const err = seen[0] as Extract<WireEvent, { type: 'chat.error' }>;
    expect(err.type).toBe('chat.error');
    expect(err.chatId).toBe('c1');
    expect(err.error.code).toBe('held_message_expired');
    expect(err.error.message).toMatch(/Not delivered/);
    expect(err.error.message).toMatch(/Studio Mac/);
    expect(err.error.message).toMatch(/text L1/);

    const socket = new FakeSocket();
    link.attach(socket as never, 'd1', { outboxEpoch: 'e' });
    expect(socket.sent.map((e) => e.type)).toEqual(['host.inbox']);
    expect((socket.sent[0] as { event: WireEvent }).event.type).toBe('chat.held_input_expired');
    inbox.stop();
  });

  it('reports a message that expired while the server was down once the server checks', () => {
    let now = 1_000;
    new HostInbox({ dataDir: dir, logger, now: () => now }).append('d1', 'srf-1', input('L1'));
    now += HELD_INPUT_MAX_AGE_MS + 1;
    const inbox = new HostInbox({ dataDir: dir, logger, now: () => now });
    const told: string[] = [];
    // Building the link does not report it yet: nothing is wired to hear it.
    linkOver(
      inbox,
      (expired: readonly { notice: { event: { chatId: string } } }[]) =>
        told.push(...expired.map((e) => e.notice.event.chatId)) as never,
    );
    expect(told).toEqual([]);
    inbox.expireDue();
    expect(told).toEqual(['c1']);
    inbox.expireDue();
    expect(told).toEqual(['c1']);
    inbox.stop();
  });
});
