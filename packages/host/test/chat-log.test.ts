// The chat's own history log (spec/04 § History): `~/.patch/chats/<id>/events.jsonl`.
//
// Unit half: the ChatLog class on its own — append/read, torn-tail repair, the
// seq authority across restarts, reservations, blobs, re-send dedupe and the
// exact points it fsyncs. Host half: the log as the host writes it —
// persisted localIds, the restart re-send, and a failed append failing the turn.

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { LogRecord, type LoggedEvent, type WireEvent } from '@patch/wire';
import { ChatLog, BLOB_INLINE_LIMIT_BYTES, type ChatLogFs } from '../src/chatLog.js';
import { CONTINUE_TEXT } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend, type MockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { withSessions } from './support/sessions.js';

/** A real, complete 1x1 PNG — so the IHDR parse has something true to read. */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const silent = pino({ level: 'silent' });
const dirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeLog(home: string, extra: { fs?: Partial<ChatLogFs>; fsyncBatchMs?: number } = {}) {
  return new ChatLog({
    chatDir: (id) => join(home, 'chats', id),
    blobsDir: join(home, 'blobs'),
    logger: silent,
    now: () => 1_700_000_000_000,
    ...extra,
  });
}

function lines(home: string, chatId: string): LogRecord[] {
  return readFileSync(join(home, 'chats', chatId, 'events.jsonl'), 'utf8')
    .split('\n')
    .filter((l) => l.length > 0)
    .map((l) => LogRecord.parse(JSON.parse(l)));
}

function msg(
  chatId: string,
  seq: number,
  content: string,
  role: 'user' | 'assistant' = 'assistant',
): LoggedEvent {
  return { type: 'chat.message', chatId, role, content, seq };
}

function appendEvent(
  log: ChatLog,
  chatId: string,
  ev: LoggedEvent,
  o: { sync?: boolean; dedupeKey?: string } = {},
) {
  return log.append(
    chatId,
    { k: 'event', event: ev },
    { branchId: `${chatId}-b0`, seq: ev.seq, ...o },
  );
}

describe('ChatLog', () => {
  it.skipIf(process.platform === 'win32')('a transcript is readable by its owner alone', () => {
    const home = tmp('chatlog-mode-');
    const log = makeLog(home);
    appendEvent(log, 'c1', msg('c1', log.allocate('c1', 0, 'c1-b0'), 'hello'), { sync: true });
    expect(fs.statSync(join(home, 'chats', 'c1', 'events.jsonl')).mode & 0o777).toBe(0o600);
  });

  it('knows the latest assistant message (never a user one), live and after a restart', () => {
    const home = tmp('chatlog-last-');
    const log = makeLog(home);
    expect(log.lastMessage('c1')).toBeNull();
    const s0 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s0, 'question', 'user'), { sync: true });
    expect(log.lastMessage('c1')).toBeNull();
    const s1 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s1, 'the answer', 'assistant'), { sync: true });
    const s2 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s2, 'a note', 'system'), { sync: true });
    expect(log.lastMessage('c1')).toBe('the answer');
    log.append('c1', { k: 'turn.end', outcome: 'completed' }, { branchId: 'c1-b0', sync: true });
    expect(makeLog(home).lastMessage('c1')).toBe('the answer');
  });

  it("the Manager's reply to a machine turn is not the message it is unread from", () => {
    const home = tmp('chatlog-digest-');
    const log = makeLog(home);
    const id = 'thread_manager';
    const b = `${id}-b0`;
    const turn = (origin: 'user' | 'machine', text: string) => {
      log.append(id, { k: 'turn.start', harness: 'claude', model: null, origin }, { branchId: b });
      const s = log.allocate(id, 0, b);
      appendEvent(log, id, msg(id, s, text, 'assistant'), { sync: true });
      log.append(id, { k: 'turn.end', outcome: 'completed' }, { branchId: b, sync: true });
      return s;
    };
    const asked = turn('user', 'you asked, I answer');
    turn('machine', '3 chats finished: here is the digest');
    expect(log.lastMessageSeq(id)).toBe(asked);
    expect(log.lastMessage(id)).toContain('digest');
    expect(makeLog(home).lastMessageSeq(id)).toBe(asked);
    // An ordinary chat counts a machine turn's reply as it always did.
    const other = 'c9';
    const ob = `${other}-b0`;
    log.append(
      other,
      { k: 'turn.start', harness: 'claude', model: null, origin: 'machine' },
      { branchId: ob },
    );
    const os = log.allocate(other, 0, ob);
    appendEvent(log, other, msg(other, os, 'watch update'), { sync: true });
    expect(log.lastMessageSeq(other)).toBe(os);
  });

  it('knows the seq of the latest assistant message, not of later system lines', () => {
    const home = tmp('chatlog-lastseq-');
    const log = makeLog(home);
    expect(log.lastMessageSeq('c1')).toBe(-1);
    const s0 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s0, 'the answer', 'assistant'), { sync: true });
    const s1 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s1, '[call] Call 0:51', 'system'), { sync: true });
    expect(log.lastMessageSeq('c1')).toBe(s0);
    expect(log.recordedHighWater('c1')).toBe(s1);
    expect(makeLog(home).lastMessageSeq('c1')).toBe(s0);
  });

  it('appends records and reads them back, starting with log.start', () => {
    const home = tmp('chatlog-rt-');
    const log = makeLog(home);
    const s0 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s0, 'hello', 'user'), { sync: true });
    const s1 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s1, 'hi there'));
    log.append('c1', { k: 'turn.end', outcome: 'completed' }, { branchId: 'c1-b0', sync: true });
    log.closeAll();

    const recs = lines(home, 'c1');
    expect(recs.map((r) => r.rec.k)).toEqual(['log.start', 'event', 'event', 'turn.end']);
    expect(recs[0]!.rec).toEqual({ k: 'log.start' });
    expect(recs[3]!.seq).toBe(1); // a non-event record carries the high-water seq

    const again = makeLog(home);
    expect(again.readEvents('c1').map((e) => e.event)).toEqual([
      msg('c1', 0, 'hello', 'user'),
      msg('c1', 1, 'hi there'),
    ]);
  });

  it('repairs a log truncated mid-line: the torn record is cut, everything before it kept', () => {
    const home = tmp('chatlog-torn-');
    const log = makeLog(home);
    for (let i = 0; i < 3; i++) {
      const seq = log.allocate('t', 0, 't-b0');
      appendEvent(log, 't', msg('t', seq, `message ${i}`));
    }
    log.closeAll();
    // The fixture: a crash half-way through writing the next record.
    const path = join(home, 'chats', 't', 'events.jsonl');
    const whole = readFileSync(path, 'utf8');
    const next = JSON.stringify({
      v: 1,
      seq: 3,
      at: 1,
      branchId: 't-b0',
      rec: { k: 'event', event: msg('t', 3, 'never finished') },
    });
    writeFileSync(path, whole + next.slice(0, 37));

    const reopened = makeLog(home);
    const r = reopened.hydrate('t', 0);
    expect(r.repaired).toEqual({ droppedBytes: 37 });
    expect(readFileSync(path, 'utf8')).toBe(whole);
    expect(r.nextSeq).toBe(3);
    expect(reopened.readEvents('t').map((e) => (e.event as { content: string }).content)).toEqual([
      'message 0',
      'message 1',
      'message 2',
    ]);
  });

  it('skips a corrupt record in the middle of the log instead of failing every read', () => {
    const home = tmp('chatlog-corrupt-');
    const log = makeLog(home);
    for (let i = 0; i < 3; i++) {
      const seq = log.allocate('c', 0, 'c-b0');
      appendEvent(log, 'c', msg('c', seq, `message ${i}`));
    }
    log.closeAll();
    const path = join(home, 'chats', 'c', 'events.jsonl');
    const rows = readFileSync(path, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0);
    // A record whose head was lost: what the user saw rendered at the chat bottom.
    rows.splice(2, 0, '": {"type":"chat.tool_result","chatId":"c","tool":"Bash"');
    writeFileSync(path, rows.join('\n') + '\n');

    const reopened = makeLog(home);
    expect(() => reopened.hydrate('c', 0)).not.toThrow();
    expect(reopened.readEvents('c').map((e) => (e.event as { content: string }).content)).toEqual([
      'message 0',
      'message 1',
      'message 2',
    ]);
  });

  it('keeps a last record that is whole but lost only its newline', () => {
    const home = tmp('chatlog-nonl-');
    const log = makeLog(home);
    appendEvent(log, 'n', msg('n', log.allocate('n', 0, 'n-b0'), 'kept'));
    log.closeAll();
    const path = join(home, 'chats', 'n', 'events.jsonl');
    writeFileSync(path, readFileSync(path, 'utf8').replace(/\n$/, ''));
    const reopened = makeLog(home);
    expect(reopened.hydrate('n', 0).repaired).toBeNull();
    expect(reopened.readEvents('n')).toHaveLength(1);
  });

  it('hands out unique, never-decreasing seqs across restarts — including reservations and unrecorded ones', () => {
    const home = tmp('chatlog-seq-');
    const all: number[] = [];
    // Life 1: a streamed reply reserves 0, a tool call takes 1, the reply
    // finalises at 0 AFTER it — the file is not in seq order.
    {
      const log = makeLog(home);
      const reply = log.allocate('s', 0, 's-b0');
      log.reserve('s', reply, 's-b0');
      const call = log.allocate('s', 0, 's-b0');
      appendEvent(log, 's', {
        type: 'chat.tool_call',
        chatId: 's',
        tool: 'Read',
        args: {},
        callId: 'c1',
        seq: call,
      });
      appendEvent(log, 's', msg('s', reply, 'done'));
      all.push(reply, call);
      // Handed out and never recorded by anyone (e.g. an error sent out of band).
      all.push(log.allocate('s', 0, 's-b0'));
      log.closeAll(); // records the high-water mark
    }
    // Life 2: the process dies without a clean shutdown.
    {
      const log = makeLog(home);
      expect(log.hydrate('s', 0).nextSeq).toBe(3);
      const a = log.allocate('s', 0, 's-b0');
      log.reserve('s', a, 's-b0'); // written, never fsynced — a process crash keeps it
      all.push(a);
    }
    // Life 3.
    {
      const log = makeLog(home);
      log.hydrate('s', 0);
      all.push(log.allocate('s', 0, 's-b0'), log.allocate('s', 0, 's-b0'));
      log.closeAll();
    }
    expect(all).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(all).size).toBe(all.length);
    // A floor from another store (meta.json) is honoured too.
    const log = makeLog(home);
    expect(log.hydrate('s', 10).nextSeq).toBe(10);
  });

  it('a floor behind the log (stale meta.json nextSeq) never reissues a seq, and every event still reads back', () => {
    const home = tmp('chatlog-stale-floor-');
    {
      const log = makeLog(home);
      for (let i = 0; i < 8; i++)
        appendEvent(log, 'f', msg('f', log.allocate('f', 0, 'f-b0'), `m${i}`));
      log.closeAll();
    }
    const log = makeLog(home);
    // meta.json says 5 while the log already holds seq 0..7.
    expect(log.hydrate('f', 5).nextSeq).toBe(8);
    expect(log.allocate('f', 5, 'f-b0')).toBe(8);
    const seqs = log.readEvents('f', 0).map((e) => e.record.seq);
    expect(seqs).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('finds the high-water mark past a long run of events after the last non-event record', () => {
    const home = tmp('chatlog-hw-');
    const log = makeLog(home);
    const big = 'x'.repeat(20_000); // records well past one 64 KB read chunk
    for (let i = 0; i < 40; i++)
      appendEvent(log, 'h', msg('h', log.allocate('h', 0, 'h-b0'), `${i}${big}`));
    log.closeAll();
    expect(makeLog(home).hydrate('h', 0).nextSeq).toBe(40);
  });

  it('leaves a turn a dead process left open for the caller to close as interrupted', () => {
    const home = tmp('chatlog-open-');
    const log = makeLog(home);
    log.beginTurn('o', 'turn-1');
    log.append(
      'o',
      { k: 'turn.start', harness: 'claude', model: null, origin: 'user' },
      { branchId: 'o-b0' },
    );
    appendEvent(log, 'o', msg('o', log.allocate('o', 0, 'o-b0'), 'half way'));
    // no turn.end — the process died
    const reopened = makeLog(home);
    reopened.hydrate('o', 0);
    expect(reopened.openTurns('o')).toEqual([{ turnId: 'turn-1', branchId: 'o-b0' }]);
    reopened.closeInterrupted('o', reopened.openTurns('o')[0]!);
    const last = lines(home, 'o').at(-1)!;
    expect(last.rec).toEqual({ k: 'turn.end', outcome: 'interrupted' });
    expect(last.turnId).toBe('turn-1');
  });

  it('leaves every turn open, branches running side by side included, and closes each as interrupted on request', () => {
    const home = tmp('chatlog-open-many-');
    const log = makeLog(home);
    const start = (turnId: string, branchId: string) =>
      log.append(
        'm',
        { k: 'turn.start', harness: 'claude', model: null, origin: 'user' },
        { branchId, turnId },
      );
    const end = (turnId: string, branchId: string) =>
      log.append('m', { k: 'turn.end', outcome: 'completed' }, { branchId, turnId });
    start('t0', 'm-b0');
    end('t0', 'm-b0');
    start('t1', 'm-b0');
    start('t2', 'm-b1');
    // no ends — the process died
    const reopened = makeLog(home);
    reopened.hydrate('m', 0);
    for (const turn of reopened.openTurns('m')) reopened.closeInterrupted('m', turn);
    const ended = lines(home, 'm')
      .filter((l) => l.rec.k === 'turn.end' && l.rec.outcome === 'interrupted')
      .map((l) => l.turnId)
      .sort();
    expect(ended).toEqual(['t1', 't2']);
    // a second load finds nothing left open
    const again = makeLog(home);
    again.hydrate('m', 0);
    expect(again.openTurns('m')).toEqual([]);
  });

  it('stores a large or image-carrying tool result as a content-addressed blob and reads it back', () => {
    const home = tmp('chatlog-blob-');
    const log = makeLog(home);
    const large = 'L'.repeat(BLOB_INLINE_LIMIT_BYTES + 10);
    const image = [
      { type: 'text', text: 'a picture' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1X1 } },
    ];
    const small = 'tiny';
    const results = [large, image, small];
    for (const [i, result] of results.entries()) {
      appendEvent(log, 'b', {
        type: 'chat.tool_result',
        chatId: 'b',
        tool: 'Read',
        callId: `call-${i}`,
        result,
        seq: log.allocate('b', 0, 'b-b0'),
      });
    }
    log.closeAll();
    const stored = lines(home, 'b')
      .filter((r) => r.rec.k === 'event')
      .map((r) => (r.rec as { event: { result: unknown } }).event.result);
    const largeRef = stored[0] as { $blob: string; bytes: number; mime: string; preview: string };
    expect(largeRef.$blob).toBe(createHash('sha256').update(JSON.stringify(large)).digest('hex'));
    expect(largeRef.bytes).toBe(JSON.stringify(large).length);
    expect(largeRef.preview).toBe('L'.repeat(200));
    expect(
      existsSync(
        join(home, 'blobs', 'sha256', largeRef.$blob.slice(0, 2), largeRef.$blob.slice(2)),
      ),
    ).toBe(true);
    // The image became a per-block reference and the result KEPT its shape, so
    // the surface can still draw the picture's box without opening the row.
    const imageBlocks = stored[1] as Array<{ type: string; text?: string; source?: unknown }>;
    expect(imageBlocks[0]).toEqual({ type: 'text', text: 'a picture' });
    const source = imageBlocks[1]!.source as {
      type: string;
      $blob: string;
      media_type: string;
      bytes: number;
      width: number;
      height: number;
    };
    const rawPng = Buffer.from(PNG_1X1, 'base64');
    expect(source.type).toBe('blob');
    expect(source.media_type).toBe('image/png');
    expect(source.$blob).toBe(createHash('sha256').update(rawPng).digest('hex'));
    expect(source.bytes).toBe(rawPng.length);
    // Read out of the PNG's own IHDR, so the transcript reserves the right box.
    expect(source.width).toBe(1);
    expect(source.height).toBe(1);
    // Stored DECODED, beside a sidecar naming its type, so it can be served
    // straight to an <img> with the right Content-Type.
    const imgPath = join(home, 'blobs', 'sha256', source.$blob.slice(0, 2), source.$blob.slice(2));
    expect(readFileSync(imgPath)).toEqual(rawPng);
    expect(JSON.parse(readFileSync(`${imgPath}.meta`, 'utf8'))).toEqual({ mime: 'image/png' });
    expect(stored[2]).toBe('tiny');
    // The log line stays small; the blob holds the bytes.
    expect(readFileSync(join(home, 'chats', 'b', 'events.jsonl'), 'utf8').length).toBeLessThan(
      4000,
    );
    const back = makeLog(home)
      .readEvents('b')
      .map((e) => (e.event as { result: unknown }).result);
    expect(back).toEqual(results);
  });

  it('reads back images inside a whole-result blob, and a lone image block', () => {
    const home = tmp('chatlog-blob-nested-');
    const log = makeLog(home);
    const image = {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: PNG_1X1 },
    };
    // Still over the limit once the image is swapped out, so the whole result
    // becomes one blob that itself holds the image's reference.
    const results = [[{ type: 'text', text: 'x'.repeat(6000) }, image], image];
    for (const [i, result] of results.entries()) {
      appendEvent(log, 'n', {
        type: 'chat.tool_result',
        chatId: 'n',
        tool: 'Read',
        callId: `call-${i}`,
        result,
        seq: log.allocate('n', 0, 'n-n0'),
      });
    }
    log.closeAll();
    const back = makeLog(home)
      .readEvents('n')
      .map((e) => (e.event as { result: unknown }).result);
    expect(back).toEqual(results);
  });

  it('reads no file for a result a tool shaped as a blob reference that is not a digest', () => {
    const home = tmp('chatlog-blob-planted-');
    const log = makeLog(home);
    writeFileSync(join(home, 'private.json'), '"private"');
    writeFileSync(join(home, 'private.json.meta'), JSON.stringify({ mime: 'image/png' }));
    // Out of `blobs/sha256/<first two characters>`, back to the home.
    const $blob = '../../private.json';
    for (const planted of [
      { $blob, bytes: 1, preview: '' },
      { type: 'image', source: { type: 'blob', $blob, bytes: 1 } },
    ]) {
      expect(log.rehydrate(planted)).toEqual(planted);
    }
  });

  it("never splits an emoji at the end of a blob's preview", () => {
    const home = tmp('chatlog-blob-preview-');
    const log = makeLog(home);
    // 199 chars then an emoji: char 200 is the emoji's high surrogate.
    const text = 'a'.repeat(199) + '😀'.repeat(BLOB_INLINE_LIMIT_BYTES);
    const results = [text, [{ type: 'text', text }]];
    for (const [i, result] of results.entries()) {
      appendEvent(log, 'p', {
        type: 'chat.tool_result',
        chatId: 'p',
        tool: 'Read',
        callId: `call-${i}`,
        result,
        seq: log.allocate('p', 0, 'p-p0'),
      });
    }
    log.closeAll();
    const previews = lines(home, 'p')
      .filter((r) => r.rec.k === 'event')
      .map((r) => (r.rec as { event: { result: { preview: string } } }).event.result.preview);
    expect(previews).toEqual(['a'.repeat(199), 'a'.repeat(199)]);
  });

  it('drops a harness re-send within one turn, by dedupe key', () => {
    const home = tmp('chatlog-dedupe-');
    const log = makeLog(home);
    log.beginTurn('d', 'T1');
    expect(appendEvent(log, 'd', msg('d', 0, 'once'), { dedupeKey: 'claude:u-1:x' })).toBe(true);
    expect(appendEvent(log, 'd', msg('d', 1, 'once'), { dedupeKey: 'claude:u-1:x' })).toBe(false);
    log.endTurn('d');
    log.beginTurn('d', 'T2');
    expect(appendEvent(log, 'd', msg('d', 2, 'once'), { dedupeKey: 'claude:u-1:x' })).toBe(true);
    log.closeAll();
    expect(
      lines(home, 'd')
        .filter((r) => r.rec.k === 'event')
        .map((r) => r.seq),
    ).toEqual([0, 2]);
  });

  it('fsyncs at once only for the records that must not be lost, and batches the rest', async () => {
    const home = tmp('chatlog-fsync-');
    const kinds: string[] = [];
    let lastWritten = '';
    const spyFs: Partial<ChatLogFs> = {
      writeSync: ((fd: number, buf: unknown, ...rest: unknown[]) => {
        if (Buffer.isBuffer(buf)) {
          const rec = JSON.parse(buf.toString('utf8')) as LogRecord;
          lastWritten =
            rec.rec.k === 'event'
              ? `event:${(rec.rec.event as { role?: string }).role ?? rec.rec.event.type}`
              : rec.rec.k;
        }
        return (fs.writeSync as (...a: unknown[]) => number)(fd, buf, ...rest);
      }) as ChatLogFs['writeSync'],
      fsyncSync: ((fd: number) => {
        kinds.push(lastWritten);
        fs.fsyncSync(fd);
      }) as ChatLogFs['fsyncSync'],
    };
    const log = makeLog(home, { fs: spyFs, fsyncBatchMs: 20 });
    const b = { branchId: 'f-b0' };
    appendEvent(log, 'f', msg('f', log.allocate('f', 0, 'f-b0'), 'hi', 'user'), { sync: true });
    appendEvent(log, 'f', msg('f', log.allocate('f', 0, 'f-b0'), 'reply'));
    log.append('f', { k: 'thinking', text: 'hmm' }, b);
    expect(kinds).toEqual(['log.start', 'event:user']);
    await new Promise((r) => setTimeout(r, 60));
    expect(kinds).toEqual(['log.start', 'event:user', 'thinking']); // the batch timer
    log.append(
      'f',
      { k: 'session', harness: 'claude', model: null, sessionId: 'S', reason: 'start' },
      { ...b, sync: true },
    );
    log.append(
      'f',
      { k: 'permission.decision', requestId: 'r', decision: 'approve', by: 'user' },
      { ...b, sync: true },
    );
    log.append('f', { k: 'turn.end', outcome: 'completed' }, { ...b, sync: true });
    expect(kinds.slice(3)).toEqual(['session', 'permission.decision', 'turn.end']);
    log.append('f', { k: 'permission.mode', mode: 'plan' }, b);
    log.closeAll(); // shutdown fsyncs what the timer has not reached
    expect(kinds.slice(6)).toEqual(['permission.mode']);
  });

  it('seeks through the sparse index without missing a reply finalised after later seqs', () => {
    const home = tmp('chatlog-index-');
    const log = makeLog(home);
    for (let i = 0; i < 600; i++) {
      if (i === 300) {
        const reserved = log.allocate('x', 0, 'x-b0');
        log.reserve('x', reserved, 'x-b0');
        for (let j = 0; j < 300; j++)
          appendEvent(log, 'x', msg('x', log.allocate('x', 0, 'x-b0'), `after ${j}`));
        appendEvent(log, 'x', msg('x', reserved, 'streamed reply'));
      }
      appendEvent(log, 'x', msg('x', log.allocate('x', 0, 'x-b0'), `m${i}`));
    }
    log.closeAll();
    const reader = makeLog(home);
    const from = reader.readEvents('x', 300).map((e) => e.record.seq);
    expect(from).toContain(300); // the reserved seq, written ~300 records later
    expect(Math.min(...from)).toBe(300);
    expect(new Set(from).size).toBe(from.length);
    expect(from.length).toBe(901 - 300);
  });
});

// ---------------------------------------------------------------------------
// The host writing it

function makeHost(
  home: string,
  sdk = createMockSdkBackend(),
  extra: Partial<ConstructorParameters<typeof Daemon>[0]> = {},
) {
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: withSessions(sdk),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    ...extra,
  });
  return { daemon, sdk, events };
}

describe('ChatLog saved index', () => {
  function fill(log: ChatLog, n: number): void {
    for (let i = 0; i < n; i++) {
      if (i % 50 === 0) {
        log.append(
          'c1',
          { k: 'turn.start', harness: 'claude', model: null, origin: 'user' },
          { branchId: 'c1-b0', turnId: `t${i}` },
        );
      }
      const s = log.allocate('c1', 0, 'c1-b0');
      appendEvent(log, 'c1', msg('c1', s, `m${i}`));
      if (i % 50 === 49) {
        log.append(
          'c1',
          { k: 'turn.end', outcome: 'completed' },
          { branchId: 'c1-b0', turnId: `t${i - 49}` },
        );
      }
    }
    log.flush();
  }
  const idxPath = (home: string) => join(home, 'chats', 'c1', 'events.jsonl.idx');

  it('is saved on close and a later start scans only what was appended since', () => {
    const home = tmp('chatlog-idx-');
    const a = makeLog(home);
    fill(a, 4000);
    a.readTail('c1', 3);
    a.closeAll();
    expect(existsSync(idxPath(home))).toBe(true);
    const b = makeLog(home);
    fill(b, 5);
    b.closeAll();
    const size = fs.statSync(join(home, 'chats', 'c1', 'events.jsonl')).size;
    let bytesRead = 0;
    const c = makeLog(home, {
      fs: {
        readSync: ((fd: number, buf: Buffer, off: number, len: number, pos: number) => {
          const n = fs.readSync(fd, buf, off, len, pos);
          bytesRead += n;
          return n;
        }) as ChatLogFs['readSync'],
      },
    });
    expect(c.readTail('c1', 3)).toHaveLength(3);
    expect(bytesRead).toBeLessThan(size / 2);
  });

  it('readTail returns the last records without the earlier ones', () => {
    const home = tmp('chatlog-tail-');
    const log = makeLog(home);
    fill(log, 1000);
    const tail = log.readTail('c1', 4);
    expect(tail).toHaveLength(4);
    expect(tail).toEqual(log.read('c1').slice(-4));
  });

  it('ignores a saved index that the log no longer matches', () => {
    const home = tmp('chatlog-idx-stale-');
    const a = makeLog(home);
    fill(a, 600);
    a.readTail('c1', 1);
    a.closeAll();
    const path = join(home, 'chats', 'c1', 'events.jsonl');
    // Rewrite the log with different, longer content: same-or-larger size, other bytes.
    const body = readFileSync(path, 'utf8').replace(/m(\d)/g, 'x$1');
    writeFileSync(path, body + body.split('\n')[0] + '\n');
    const b = makeLog(home);
    expect(b.readTail('c1', 3)).toEqual(b.read('c1').slice(-3));
    expect(b.read('c1').length).toBeGreaterThan(600);
  });

  it('survives a corrupt saved index', () => {
    const home = tmp('chatlog-idx-bad-');
    const a = makeLog(home);
    fill(a, 300);
    a.readTail('c1', 1);
    a.closeAll();
    writeFileSync(idxPath(home), '{not json');
    expect(makeLog(home).read('c1').length).toBeGreaterThan(300);
  });
});

describe('Host → history log', () => {
  it('writes turn.start, the user message, session, replies and turn.end for a turn', async () => {
    const home = tmp('chatlog-daemon-');
    const folder = tmp('chatlog-daemon-folder-');
    const { daemon, sdk } = makeHost(home);
    sdk.enqueue([
      { type: 'system', sessionId: 'S1' },
      { type: 'system', thinking: 'let me think', nativeId: 'u-think' },
      { type: 'assistant', content: 'the answer', nativeId: 'u-1' },
      {
        type: 'result',
        sessionId: 'S1',
        raw: { type: 'result', usage: { input_tokens: 3 }, total_cost_usd: 0.01 },
      },
    ]);
    await daemon.spawner.spawn({ folder, chatId: 'dc' });
    await daemon.intake.sendInput({ chatId: 'dc', message: 'question', localId: 'L1' });
    await new Promise((r) => setTimeout(r, 20));
    daemon.shutdown();
    const recs = lines(home, 'dc');
    expect(
      recs.map((r) =>
        r.rec.k === 'event' ? `event:${(r.rec.event as { role: string }).role}` : r.rec.k,
      ),
    ).toEqual([
      'log.start',
      'turn.start',
      'event:user',
      'session',
      'thinking',
      'event:assistant',
      'turn.end',
    ]);
    const start = recs[1]!.rec as { localId?: string; origin: string };
    expect(start).toMatchObject({
      k: 'turn.start',
      harness: 'claude',
      origin: 'user',
      localId: 'L1',
    });
    expect(recs[3]!.rec).toMatchObject({ k: 'session', sessionId: 'S1', reason: 'start' });
    expect(recs[5]!.nativeRef).toEqual({ harness: 'claude', sessionId: 'S1', id: 'u-1' });
    expect(recs[6]!.rec).toEqual({
      k: 'turn.end',
      outcome: 'completed',
      usage: { input_tokens: 3, totalCostUsd: 0.01 },
    });
    // One turn id on every record of the turn.
    const turnIds = new Set(recs.slice(1).map((r) => r.turnId));
    expect(turnIds.size).toBe(1);
    expect([...turnIds][0]).toBeTruthy();
  });

  it('answers drawnSeqOf from the localId index: the user message seq, none for a turn start alone', async () => {
    const home = tmp('chatlog-drawn-');
    const folder = tmp('chatlog-drawn-folder-');
    const { daemon, sdk } = makeHost(home);
    sdk.enqueue([{ type: 'assistant', content: 'one', sessionId: 'S' }]);
    await daemon.spawner.spawn({ folder, chatId: 'drawn' });
    await daemon.intake.sendInput({ chatId: 'drawn', message: 'first', localId: 'L-drawn' });
    await new Promise((r) => setTimeout(r, 20));
    const seq = daemon.chatLog.drawnSeqOf('drawn', 'L-drawn');
    expect(seq).toBeTypeOf('number');
    expect(daemon.chatLog.drawnSeqOf('drawn', 'L-never')).toBeUndefined();
    expect(daemon.chatLog.localIds('drawn').has('L-drawn')).toBe(true);
    daemon.shutdown();
  });

  it('remembers accepted localIds across a restart; the continuation of a cut-off turn runs under a new id', async () => {
    const home = tmp('chatlog-ids-');
    const folder = tmp('chatlog-ids-folder-');
    {
      const { daemon, sdk } = makeHost(home);
      sdk.enqueue([{ type: 'assistant', content: 'one', sessionId: 'S' }]);
      await daemon.spawner.spawn({ folder, chatId: 'ids' });
      await daemon.intake.sendInput({ chatId: 'ids', message: 'first', localId: 'L-first' });
      await new Promise((r) => setTimeout(r, 20));
      daemon.shutdown();
    }
    // A surface redelivers L-first after the restart: re-acked, not re-run.
    {
      const { daemon, sdk, events } = makeHost(home);
      daemon.startup.hydrate();
      await daemon.intake.sendInput({ chatId: 'ids', message: 'first', localId: 'L-first' });
      expect(sdk.lastOptions()).toBeUndefined();
      expect(events.filter((e) => e.type === 'chat.input_ack')).toHaveLength(1);
      daemon.shutdown();
    }
    // The previous host died mid-turn on L-second: its restart re-send keeps
    // the original id and must run even though the log has seen that id. The
    // backend yields its reply and then blocks forever — so the log records
    // turn.start and the reply but never turn.end, genuinely mid-turn (not
    // settled) when shutdown hits, which is what "died mid-turn" means to the
    // log a restart reads.
    {
      const heldOpen = withSessions({
        async *run() {
          yield { type: 'assistant', content: 'two', sessionId: 'S' };
          await new Promise<void>(() => undefined);
        },
        enqueue: () => undefined,
        lastOptions: () => undefined,
      }) as unknown as MockSdkBackend;
      const { daemon } = makeHost(home, heldOpen);
      daemon.startup.hydrate();
      void daemon.intake.sendInput({ chatId: 'ids', message: 'second', localId: 'L-second' });
      await new Promise((r) => setTimeout(r, 20));
      daemon.shutdown();
    }
    {
      const { daemon, sdk } = makeHost(home);
      // chatState is empty until hydrate; the log already knows L-second.
      sdk.enqueue([{ type: 'assistant', content: 'two again', sessionId: 'S' }]);
      daemon.startup.hydrate();
      // The cut-off turn is not re-sent; its continuation is an ordinary visible
      // message under a new id.
      await vi.waitFor(() => expect(sdk.lastOptions()?.prompt).toBe(CONTINUE_TEXT));
      daemon.shutdown();
    }
    const starts = lines(home, 'ids').filter((r) => r.rec.k === 'turn.start');
    expect(starts.map((r) => (r.rec as { localId?: string }).localId)).toEqual([
      'L-first',
      'L-second',
      expect.any(String),
    ]);
    expect((starts[2]!.rec as { localId?: string }).localId).not.toBe('L-second');
  });

  it('a write that fails part-way leaves no torn bytes for the next record to be glued to', () => {
    const home = tmp('chatlog-short-');
    let failNext = false;
    const flaky: Partial<ChatLogFs> = {
      writeSync: ((fd: number, buf: unknown, ...rest: unknown[]) => {
        if (failNext && Buffer.isBuffer(buf)) {
          failNext = false;
          // The disk fills half-way through the record.
          const half = Math.floor(buf.length / 2);
          return (fs.writeSync as (...a: unknown[]) => number)(fd, buf, 0, half, null);
        }
        return (fs.writeSync as (...a: unknown[]) => number)(fd, buf, ...rest);
      }) as ChatLogFs['writeSync'],
    };
    const log = makeLog(home, { fs: flaky });
    const s0 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s0, 'kept'), { sync: true });
    const s1 = log.allocate('c1', 0, 'c1-b0');
    failNext = true;
    expect(() =>
      appendEvent(log, 'c1', msg('c1', s1, 'lost to a full disk'), { sync: true }),
    ).toThrow(/short write/);
    // Space frees; the next record must be a whole line of its own.
    const s2 = log.allocate('c1', 0, 'c1-b0');
    appendEvent(log, 'c1', msg('c1', s2, 'after'), { sync: true });

    const said = lines(home, 'c1').flatMap((r) =>
      r.rec.k === 'event' && r.rec.event.type === 'chat.message' ? [r.rec.event.content] : [],
    );
    expect(said).toEqual(['kept', 'after']);
    // And a restart reads the same thing.
    const reopened = makeLog(home);
    expect(reopened.lastMessage('c1')).toBe('after');
  });

  it('fails the turn loudly with history_write_failed when an append fails — and does not show what it could not record', async () => {
    const home = tmp('chatlog-fail-');
    const folder = tmp('chatlog-fail-folder-');
    const failing: Partial<ChatLogFs> = {
      writeSync: ((fd: number, buf: unknown, ...rest: unknown[]) => {
        if (Buffer.isBuffer(buf) && buf.toString('utf8').includes('unrecordable')) {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        }
        return (fs.writeSync as (...a: unknown[]) => number)(fd, buf, ...rest);
      }) as ChatLogFs['writeSync'],
    };
    const metaStore = createMetaStore(home);
    const chatLog = new ChatLog({
      chatDir: (id) => join(home, 'chats', id),
      blobsDir: join(home, 'blobs'),
      logger: silent,
      now: () => Date.now(),
      fs: failing,
    });
    const { daemon, sdk, events } = makeHost(home, createMockSdkBackend(), {
      metaStore,
      chatLog,
    });
    sdk.enqueue([
      { type: 'assistant', content: 'unrecordable reply', sessionId: 'S' },
      { type: 'assistant', content: 'after it', sessionId: 'S' },
    ]);
    await daemon.spawner.spawn({ folder, prompt: 'go', chatId: 'fail' });
    await new Promise((r) => setTimeout(r, 30));
    const shown = events
      .filter((e) => e.type === 'chat.message')
      .map((e) => (e as { content: string }).content);
    expect(shown).toEqual(['go']);
    const err = events.find((e) => e.type === 'chat.error') as {
      error: { code: string; message: string };
    };
    expect(err.error.code).toBe('history_write_failed');
    expect(err.error.message).toMatch(/ENOSPC/);
    expect(daemon.chatState.get('fail')?.activity).toBe('errored');
    expect(metaStore.read('fail')?.lastError?.code).toBe('history_write_failed');
    daemon.shutdown();
    const end = lines(home, 'fail').filter((r) => r.rec.k === 'turn.end');
    expect(end.map((r) => r.rec)).toEqual([
      {
        k: 'turn.end',
        outcome: 'failed',
        error: { code: 'history_write_failed', message: expect.stringMatching(/ENOSPC/) },
      },
    ]);
  });

  it('says so in the chat when the log it reopens had a torn tail', async () => {
    const home = tmp('chatlog-torn-daemon-');
    const folder = tmp('chatlog-torn-daemon-folder-');
    {
      const { daemon, sdk } = makeHost(home);
      sdk.enqueue([{ type: 'assistant', content: 'fine', sessionId: 'S' }]);
      await daemon.spawner.spawn({ folder, prompt: 'go', chatId: 'torn' });
      await new Promise((r) => setTimeout(r, 20));
      daemon.shutdown();
    }
    const path = join(home, 'chats', 'torn', 'events.jsonl');
    fs.appendFileSync(path, '{"v":1,"seq":9,"at":1,"bra');
    const { daemon, events } = makeHost(home);
    daemon.startup.hydrate();
    // The chat owes nothing, so start-up leaves it; opening it repairs the log.
    daemon.chatState.get('torn');
    const note = events.find((e) => e.type === 'chat.message') as {
      role: string;
      content: string;
      seq: number;
      line?: { type: string };
    };
    expect(note.role).toBe('system');
    expect(note.content).toMatch(/unclean shutdown/);
    // A repaired record is not a failed turn: a plain notice line, not an error row.
    expect((note as { error?: true }).error).toBeUndefined();
    expect(note.line).toMatchObject({ type: 'notice' });
    daemon.shutdown();
    const last = lines(home, 'torn')
      .filter((r) => r.rec.k === 'event')
      .at(-1)!;
    expect((last.rec as { event: { content: string } }).event.content).toMatch(/unclean shutdown/);
    expect(last.seq).toBe(note.seq);
    mkdirSync(folder, { recursive: true });
  });
});
