// What a person says to a host goes through the host's inbox: written to the
// server's disk and numbered before anyone is told it was accepted, sent until the
// host acknowledges the position, and kept across a server restart (spec/01 §
// Host inbox).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { HostInbox } from '../src/host-inbox.js';

const logger = pino({ level: 'silent' });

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
    writeFileSync(join(dir, 'host-inbox'), 'in the way');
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

  it('keeps messages in memory only when it has no data directory', () => {
    const inbox = new HostInbox({ logger });
    inbox.append('d1', 'srf-1', input('L1'));
    expect(inbox.pending('d1')).toHaveLength(1);
  });
});

describe('the host inbox: what a host has yet to apply of a person’s change', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-inbox-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (compactAfter?: number) =>
    new HostInbox({ dataDir: dir, logger, ...(compactAfter ? { compactAfter } : {}) });
  const archive = (chatId: string, archived = true): WireEvent =>
    ({ type: 'chat.archive_request', chatId, archived }) as WireEvent;

  it('holds a field until a stamp of this inbox reaches the change, then forgets it', () => {
    const inbox = open();
    const { position } = inbox.append('d1', 's', archive('c1'));
    const epoch = inbox.epochOf('d1');
    expect([...inbox.heldFields('d1', 'c1', undefined)]).toEqual(['status']);
    expect([...inbox.heldFields('d1', 'c1', { epoch, through: position - 1 })]).toEqual(['status']);
    expect([...inbox.heldFields('d1', 'c1', { epoch: 'other', through: 99 })]).toEqual(['status']);
    expect(inbox.heldFields('d1', 'c1', { epoch, through: position }).size).toBe(0);
    expect(inbox.heldFields('d1', 'c1', undefined).size).toBe(0);
    expect(inbox.heldFields('d1', 'c2', undefined).size).toBe(0);
  });

  it('holds per host and per chat, by the latest change', () => {
    const inbox = open();
    inbox.append('d1', 's', archive('c1'));
    const later = inbox.append('d1', 's', archive('c1', false)).position;
    inbox.append('d2', 's', archive('c1'));
    const epoch = inbox.epochOf('d1');
    expect(inbox.heldFields('d1', 'c1', { epoch, through: later - 1 }).size).toBe(1);
    expect(inbox.heldFields('d1', 'c1', { epoch, through: later }).size).toBe(0);
    expect(inbox.heldFields('d2', 'c1', undefined).size).toBe(1);
  });

  it('does not hold what is not a person’s change', () => {
    const inbox = open();
    inbox.append('d1', 's', input('L1'));
    expect(inbox.heldFields('d1', 'c1', undefined).size).toBe(0);
  });

  it('holds what is still owed after a restart, and forgets what was acknowledged and compacted away', () => {
    const first = open(2);
    first.append('d1', 's', archive('c1'));
    for (let i = 0; i < 6; i++) first.append('d1', 's', input(`L${i}`));
    const owed = first.append('d1', 's', archive('c2')).position;
    first.ack('d1', first.epochOf('d1'), owed - 1);
    const restarted = open(2);
    // Acknowledged means the host's stamp is already past it, so nothing need be held.
    expect(restarted.heldFields('d1', 'c1', undefined).size).toBe(0);
    expect([...restarted.heldFields('d1', 'c2', undefined)]).toEqual(['status']);
  });

  it('tells listeners of a person’s change once it is kept, and nothing else', () => {
    const inbox = open();
    const heard: string[] = [];
    inbox.onPersonChange((host, e) => heard.push(`${host}:${e.type}`));
    inbox.append('d1', 's', input('L1'));
    inbox.append('d1', 's', archive('c1'));
    expect(heard).toEqual(['d1:chat.archive_request']);
  });

  it('forgets a removed host', () => {
    const inbox = open();
    inbox.append('d1', 's', archive('c1'));
    inbox.forget('d1');
    expect(inbox.heldFields('d1', 'c1', undefined).size).toBe(0);
  });

  describe('moving a chat’s owed entries', () => {
    const forChat = (chatId: string, localId: string): WireEvent =>
      ({ type: 'chat.input', chatId, message: localId, localId }) as WireEvent;
    const moved = { type: 'chat.moved', chatId: 'c1', toHostId: 'd2', nextSeq: 5 } as WireEvent;

    it('carries only that chat’s entries to the new host, in order, and leaves the rest', () => {
      const inbox = open();
      inbox.append('d1', 's', forChat('c1', 'L1'));
      inbox.append('d1', 's', forChat('c2', 'L2'));
      inbox.append('d1', 's', forChat('c1', 'L3'));
      const carried = inbox.moveChat('d1', 'd2', 'c1', moved);
      expect(carried.map((e) => [e.position, idOf(e.event)])).toEqual([
        [0, 'L1'],
        [1, 'L3'],
      ]);
      expect(inbox.pending('d2').map((e) => idOf(e.event))).toEqual(['L1', 'L3']);
      expect(inbox.pending('d1').map((e) => e.event.type)).toEqual([
        'chat.moved',
        'chat.input',
        'chat.moved',
      ]);
    });

    it('keeps the old host’s numbering contiguous, and what it keeps survives a restart', () => {
      const inbox = open();
      inbox.append('d1', 's', forChat('c1', 'L1'));
      inbox.append('d1', 's', forChat('c1', 'L2'));
      inbox.moveChat('d1', 'd2', 'c1', moved);
      const restarted = open();
      expect(restarted.pending('d1').map((e) => [e.position, e.event.type])).toEqual([
        [0, 'chat.moved'],
        [1, 'chat.moved'],
      ]);
      expect(restarted.append('d1', 's', forChat('c2', 'L3')).position).toBe(2);
      expect(restarted.pending('d2').map((e) => idOf(e.event))).toEqual(['L1', 'L2']);
    });

    it('never carries a chat.moved itself', () => {
      const inbox = open();
      inbox.append('d1', 's', moved);
      expect(inbox.moveChat('d1', 'd2', 'c1', moved)).toEqual([]);
      expect(inbox.pending('d2')).toEqual([]);
    });
  });
});
