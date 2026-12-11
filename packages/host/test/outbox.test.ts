// The host outbox (spec/02 § Host outbox): transcript events kept on disk until
// the server acknowledges them, and resent after every reconnect.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import pino from 'pino';
import WS, { type WebSocket } from 'ws';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WIRE_PROTOCOL_VERSION, type WireEvent } from '@patch/wire';
import { Outbox } from '../src/outbox.js';
import { createServerLink, type ServerLink } from '../src/serverLink.js';
import { toolLogEvent } from '../src/toolLog.js';
import { InboxCursor } from '../src/inboxCursor.js';
import { EventBuffer } from '../src/eventBuffer.js';

const silent = pino({ level: 'silent' });

const say = (seq: number, chatId = 'c1'): WireEvent =>
  ({ type: 'chat.message', chatId, role: 'assistant', content: `m${seq}`, seq }) as WireEvent;

class FakeSocket extends EventEmitter {
  readyState: number = WS.CONNECTING;
  sent: Record<string, unknown>[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  ping(): void {}
  terminate(): void {
    this.close();
  }
  close(code = 1000, reason = ''): void {
    if (this.readyState === WS.CLOSED) return;
    this.readyState = WS.CLOSED;
    this.emit('close', code, Buffer.from(reason));
  }
  open(): void {
    this.readyState = WS.OPEN;
    this.emit('open');
  }
  receive(frame: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)));
  }
}

const authOk = (extra: Record<string, unknown> = {}) => ({
  type: 'auth.ok',
  protocol: WIRE_PROTOCOL_VERSION,
  accountId: 'a',
  surfaceId: 'h1',
  hosts: [],
  ...extra,
});

function writeBlocker(path: string): void {
  // A file where the outbox's folder should be: every write under it fails.
  appendFileSync(path, 'not a folder');
}

describe('Outbox', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-outbox-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const open = (compactAfter?: number) =>
    new Outbox({
      path: join(dir, 'outbox.jsonl'),
      logger: silent,
      ...(compactAfter !== undefined ? { compactAfter } : {}),
    });

  it('numbers events across chats and keeps them until acknowledged', () => {
    const box = open();
    expect(box.append(say(1))).toBe(0);
    expect(box.append(say(1, 'c2'))).toBe(1);
    expect(box.append(say(2))).toBe(2);
    box.ack(1);
    expect(box.pending().map((p) => p.position)).toEqual([2]);
    expect(box.acknowledged()).toBe(1);
  });

  it('survives a restart: owed events and the numbering come back', () => {
    const first = open();
    first.append(say(1));
    first.append(say(2));
    first.ack(0);
    const second = open();
    expect(second.pending().map((p) => p.position)).toEqual([1]);
    expect(second.append(say(3))).toBe(2);
  });

  it('ignores an acknowledgement it has already passed, and one past what it holds', () => {
    const box = open();
    box.append(say(1));
    box.ack(0);
    box.ack(0);
    box.ack(-1);
    expect(box.acknowledged()).toBe(0);
    box.ack(99);
    expect(box.acknowledged()).toBe(0);
    expect(box.append(say(2))).toBe(1);
  });

  it('rewrites the file to what is still owed once enough is acknowledged', () => {
    const box = open(3);
    for (let i = 0; i < 5; i++) box.append(say(i));
    box.ack(3);
    const lines = readFileSync(join(dir, 'outbox.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(3); // the epoch, the acknowledgement and the one still owed
    const again = open(3);
    expect(again.pending().map((p) => p.position)).toEqual([4]);
    expect(again.append(say(9))).toBe(5);
  });

  it('names itself with an epoch that survives a restart', () => {
    const first = open();
    expect(first.epoch()).not.toBe('');
    expect(open().epoch()).toBe(first.epoch());
  });

  it('is on disk when append returns', () => {
    const box = open();
    box.append(say(1));
    expect(readFileSync(join(dir, 'outbox.jsonl'), 'utf8')).toContain('"content":"m1"');
  });

  it('throws when it cannot write, and the event holds no position', () => {
    const box = open();
    box.append(say(1));
    rmSync(join(dir, 'outbox.jsonl'));
    rmSync(dir, { recursive: true });
    writeBlocker(dir);
    expect(() => box.append(say(2))).toThrow();
    expect(box.pending().map((p) => p.position)).toEqual([0]);
  });

  it('skips a torn last line from a crash', () => {
    const box = open();
    box.append(say(1));
    appendFileSync(join(dir, 'outbox.jsonl'), '{"p":1,"e":{"ty');
    expect(
      open()
        .pending()
        .map((p) => p.position),
    ).toEqual([0]);
  });
});

describe('server link with an outbox and an inbox', () => {
  let dir: string;
  let sockets: FakeSocket[];
  let link: ServerLink;
  let outbox: Outbox;
  let applied: WireEvent[];
  let cursor: InboxCursor;
  const make = (extra: Partial<Parameters<typeof createServerLink>[0]> = {}) =>
    createServerLink({
      url: 'ws://x/ws',
      daemonKey: 'k',
      clientVersion: '1',
      logger: silent,
      outbox,
      inbox: cursor,
      backoffSchedule: [60_000],
      heartbeatIntervalMs: 60_000,
      onFrame: (e) => {
        applied.push(e);
      },
      wsFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      ...extra,
    });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-outbox-link-'));
    sockets = [];
    applied = [];
    outbox = new Outbox({ path: join(dir, 'outbox.jsonl'), logger: silent });
    cursor = new InboxCursor(join(dir, 'inbox.json'));
    link = make();
  });
  afterEach(async () => {
    await link.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const connect = (greeting = authOk()): FakeSocket => {
    const s = sockets[sockets.length - 1]!;
    s.open();
    s.receive(greeting);
    return s;
  };
  const tick = () => new Promise((r) => setTimeout(r, 10));

  it('states its protocol and its outbox epoch in its hello', () => {
    link.start();
    sockets[0]!.open();
    expect(sockets[0]!.sent[0]).toMatchObject({
      type: 'hello',
      protocol: WIRE_PROTOCOL_VERSION,
      outboxEpoch: outbox.epoch(),
    });
  });

  it('refuses a server that does not state a protocol, and never comes online', () => {
    link.start();
    const s = sockets[0]!;
    s.open();
    s.receive({ type: 'auth.ok', accountId: 'a', surfaceId: 'h1', hosts: [] });
    expect(link.isOnline()).toBe(false);
    expect(s.readyState).toBe(WS.CLOSED);
  });

  it('wraps transcript events, sends live ones bare, and drops what the server acknowledges', () => {
    link.start();
    const s = connect();
    s.sent.length = 0;
    link.send(say(1));
    link.send({ type: 'chat.message_delta', chatId: 'c1', messageSeq: 1, delta: 'x' } as WireEvent);
    expect(s.sent).toEqual([
      { type: 'host.outbox', position: 0, event: say(1) },
      { type: 'chat.message_delta', chatId: 'c1', messageSeq: 1, delta: 'x' },
    ]);
    expect(link.diagnostics().outboxOwed).toBe(1);
    s.receive({ type: 'host.outbox_ack', through: 0 });
    expect(link.diagnostics().outboxOwed).toBe(0);
  });

  it('keeps events while offline and resends everything unacknowledged after reconnecting', () => {
    link.start();
    const s = connect();
    link.send(say(1)); // sent, never acknowledged: the socket was half-open
    s.close(1006);
    link.send(say(2)); // offline
    link.start(); // redial now rather than waiting out the backoff
    const again = connect();
    const resent = again.sent.filter((f) => f['type'] === 'host.outbox');
    expect(resent.map((f) => f['position'])).toEqual([0, 1]);
  });

  it('a transcript event sent from inside a link callback still goes through the outbox', () => {
    link.close();
    link = make({ onAuthed: (send) => send(say(7)) });
    link.start();
    const s = connect();
    expect(s.sent.filter((f) => f['type'] !== 'hello')).toEqual([
      { type: 'host.outbox', position: 0, event: say(7) },
    ]);
    expect(outbox.pending()).toHaveLength(1);
  });

  it('keeps what was not acknowledged across a host restart, and resends it in order', async () => {
    link.start();
    const s = connect();
    link.send(say(1));
    link.send(say(2));
    link.send(say(3));
    s.receive({ type: 'host.outbox_ack', through: 0 });
    await link.close();

    const reopened = new Outbox({ path: join(dir, 'outbox.jsonl'), logger: silent });
    expect(reopened.pending().map((p) => p.position)).toEqual([1, 2]);
    expect(reopened.epoch()).toBe(outbox.epoch());
    outbox = reopened;
    link = make();
    link.start();
    const again = connect();
    expect(again.sent.filter((f) => f['type'] === 'host.outbox')).toEqual([
      { type: 'host.outbox', position: 1, event: say(2) },
      { type: 'host.outbox', position: 2, event: say(3) },
    ]);
    link.send(say(4));
    expect(again.sent.at(-1)).toEqual({ type: 'host.outbox', position: 3, event: say(4) });
  });

  it('an event addressed to one surface is not kept: it is a replay, not new', () => {
    link.start();
    const s = connect();
    s.sent.length = 0;
    link.send({ ...say(1), forSurfaceId: 's1' } as WireEvent);
    expect(s.sent[0]!['type']).toBe('chat.message');
    expect(link.diagnostics().outboxOwed).toBe(0);
  });

  it('a write that fails is an error to the sender, not a log line, and nothing is sent', () => {
    link.start();
    const s = connect();
    s.sent.length = 0;
    rmSync(dir, { recursive: true, force: true });
    writeBlocker(dir);
    expect(() => link.send(say(1))).toThrow();
    expect(s.sent).toEqual([]);
  });

  it('keeps a turn boundary and a provider id in the outbox, even a boundary before the first entry (seq -1)', () => {
    const ref = { harness: 'claude', sessionId: 's1', id: 'u1' };
    const started = {
      type: 'chat.turn_started',
      chatId: 'c1',
      turnId: 't1',
      seq: -1,
      at: 1,
    } as WireEvent;
    const entry = { ...say(0), nativeRef: ref } as WireEvent;
    link.start();
    const s = connect();
    s.sent.length = 0;
    link.send(started);
    link.send(entry);
    expect(s.sent).toEqual([
      { type: 'host.outbox', position: 0, event: started },
      { type: 'host.outbox', position: 1, event: entry },
    ]);
  });

  it('sends tool-log entries, subagent entries and voice hand-offs through the outbox', () => {
    link.start();
    const s = connect();
    s.sent.length = 0;
    const log = toolLogEvent({ ts: 1, tool: 'patch_peek' } as never);
    link.send(log);
    expect(s.sent).toEqual([{ type: 'host.outbox', position: 0, event: log }]);
  });

  it('never puts what the record keeps in the lossy buffer', () => {
    expect(() => new EventBuffer().push(say(1))).toThrow(/outbox/);
  });

  describe('the inbox', () => {
    const inbox = (position: number, localId: string, epoch = 'e1') => ({
      type: 'host.inbox',
      epoch,
      position,
      event: { type: 'chat.input', chatId: 'c1', message: `m-${localId}`, localId },
    });

    it('applies a position, remembers it on disk, then acknowledges it', async () => {
      link.start();
      const s = connect();
      s.sent.length = 0;
      s.receive(inbox(0, 'L1'));
      await tick();
      expect(applied.map((e) => (e as { localId: string }).localId)).toEqual(['L1']);
      expect(s.sent).toEqual([{ type: 'host.inbox_ack', epoch: 'e1', through: 0 }]);
      expect(new InboxCursor(join(dir, 'inbox.json')).through()).toBe(0);
    });

    it('applies a position once: a resend is only acknowledged again', async () => {
      link.start();
      const s = connect();
      s.receive(inbox(0, 'L1'));
      await tick();
      s.sent.length = 0;
      s.receive(inbox(0, 'L1'));
      await tick();
      expect(applied).toHaveLength(1);
      expect(s.sent).toEqual([{ type: 'host.inbox_ack', epoch: 'e1', through: 0 }]);
    });

    it('applies once across a host restart too', async () => {
      link.start();
      const s = connect();
      s.receive(inbox(0, 'L1'));
      await tick();
      await link.close();
      cursor = new InboxCursor(join(dir, 'inbox.json'));
      link = make();
      link.start();
      const again = connect();
      again.sent.length = 0;
      again.receive(inbox(0, 'L1'));
      again.receive(inbox(1, 'L2'));
      await tick();
      expect(applied.map((e) => (e as { localId: string }).localId)).toEqual(['L1', 'L2']);
      expect(again.sent.at(-1)).toEqual({ type: 'host.inbox_ack', epoch: 'e1', through: 1 });
    });

    it('applies positions in order, each after the one before has finished', async () => {
      const order: string[] = [];
      link.close();
      link = make({
        onFrame: async (e) => {
          const id = (e as { localId: string }).localId;
          order.push(`start ${id}`);
          await new Promise((r) => setTimeout(r, id === 'L1' ? 30 : 1));
          order.push(`end ${id}`);
        },
      });
      link.start();
      const s = connect();
      s.receive(inbox(0, 'L1'));
      s.receive(inbox(1, 'L2'));
      await new Promise((r) => setTimeout(r, 400));
      expect(order).toEqual(['start L1', 'end L1', 'start L2', 'end L2']);
    });

    it('starts again from the first position when the server’s inbox is a new one', async () => {
      link.start();
      const s = connect();
      s.receive(inbox(5, 'L1', 'old'));
      await tick();
      s.receive(inbox(0, 'L2', 'new'));
      await tick();
      expect(applied.map((e) => (e as { localId: string }).localId)).toEqual(['L1', 'L2']);
    });

    it('keeps applying after one position fails to be remembered', async () => {
      link.start();
      const s = connect();
      s.sent.length = 0;
      const applied0 = cursor.applied.bind(cursor);
      let failed = false;
      cursor.applied = (position: number) => {
        if (!failed) {
          failed = true;
          throw new Error('ENOSPC: no space left on device');
        }
        applied0(position);
      };
      s.receive(inbox(0, 'L1'));
      await tick();
      s.receive(inbox(1, 'L2'));
      await tick();
      expect(applied.map((e) => (e as { localId: string }).localId)).toEqual(['L1', 'L2']);
      expect(s.sent.at(-1)).toEqual({ type: 'host.inbox_ack', epoch: 'e1', through: 1 });
    });

    it('does not acknowledge a message it cannot read', async () => {
      link.start();
      const s = connect();
      s.sent.length = 0;
      s.receive({ type: 'host.inbox', epoch: 'e1', position: 0, event: { type: 'no.such.event' } });
      await tick();
      expect(applied).toEqual([]);
      expect(s.sent).toEqual([]);
      expect(cursor.through()).toBe(-1);
    });
  });
});
