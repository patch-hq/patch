// A meeting's clips are held by the host until their words are in the record (spec/07 § Meetings). Stand-in
// transcriber only: nothing here reaches a speech service.

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { MeetingManager, type MeetingAnalysis, type MeetingDeps } from '../src/meeting.js';
import { addSeq, hasSeq } from '../src/meetingAudio.js';

const logger = pino({ level: 'silent' });

describe('clip numbers', () => {
  it('are kept as ranges that join up', () => {
    let r = addSeq(undefined, 0);
    r = addSeq(r, 2);
    expect(r).toEqual([
      [0, 0],
      [2, 2],
    ]);
    r = addSeq(r, 1);
    expect(r).toEqual([[0, 2]]);
    expect(hasSeq(r, 2)).toBe(true);
    expect(hasSeq(r, 3)).toBe(false);
    expect(hasSeq(undefined, 0)).toBe(false);
  });
});

describe('a meeting that holds clips', () => {
  let dir: string;
  let clock: number;
  let events: WireEvent[];
  let transcribe: ReturnType<typeof vi.fn<(b: Buffer) => Promise<string>>>;
  let analyse: ReturnType<typeof vi.fn>;

  const analysis = (): MeetingAnalysis => ({
    now: { headline: 'h', bullets: [], who: 'w' },
    topics: [],
    actions: [],
    summary: null,
  });
  const make = (extra: Partial<MeetingDeps> = {}): MeetingManager =>
    new MeetingManager({
      ...extra,
      dir,
      transcribe,
      analyse: analyse as never,
      writeup: vi.fn(async () => ({ title: 't', sections: [] })),
      prompts: () => ({ now: '', notes: '', actions: '' }),
      startChat: vi.fn(async () => 'c'),
      logger,
      emit: (e) => events.push(e),
      now: () => clock,
      newId: () => 'id',
      setInterval: () => 1,
      clearInterval: () => undefined,
    });
  const files = (): string[] => readdirSync(dir).filter((n) => n.endsWith('.audio'));
  const held = (): string[] => (files()[0] ? readdirSync(join(dir, files()[0]!)) : []);
  const clip = (seq: number, capturedAt = clock) => ({ capture: 'cap1', seq, capturedAt });
  const received = (m: MeetingManager): unknown => m.get('c1')!.audio!.received['cap1/mic'];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'meeting-audio-'));
    clock = 1_000_000;
    events = [];
    transcribe = vi.fn(async (b: Buffer) => b.toString());
    analyse = vi.fn(async () => analysis());
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('says on every meeting that it keeps clips', () => {
    const m = make();
    m.start('c1');
    expect(m.get('c1')!.audio).toEqual({ received: {}, failed: 0 });
  });

  it('writes the clip to its disk before it receipts it, reads from that copy, and lets the file go once its words are in', async () => {
    const seen: string[][] = [];
    transcribe.mockImplementation(async (b) => {
      seen.push(held());
      return b.toString();
    });
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('hello'), undefined, undefined, clip(0));
    expect(seen[0]).toHaveLength(1);
    expect(received(m)).toEqual([[0, 0]]);
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['hello']);
    expect(held()).toEqual([]);
  });

  it('receipts a clip before its words are read, so a slow engine does not make the surface send it again', async () => {
    let release!: (t: string) => void;
    transcribe.mockImplementation(() => new Promise<string>((r) => (release = r)));
    const m = make();
    m.start('c1');
    const read = m.ingestAudio('c1', 'mic', Buffer.from('x'), undefined, undefined, clip(0));
    await Promise.resolve();
    expect(received(m)).toEqual([[0, 0]]);
    expect(held()).toHaveLength(1);
    release('slow words');
    await read;
    expect(held()).toEqual([]);
  });

  it('a clip it already holds, sent again, is receipted again and read once', async () => {
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('hello'), undefined, undefined, clip(0));
    events = [];
    await m.ingestAudio('c1', 'mic', Buffer.from('hello'), undefined, undefined, clip(0));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(m.get('c1')!.transcript).toHaveLength(1);
    expect(events.some((e) => e.type === 'meeting.state')).toBe(true);
  });

  it('a clip that cannot be written is not receipted', async () => {
    const m = make();
    m.start('c1');
    writeFileSync(join(dir, 'c1.audio'), 'a file where the folder should be');
    await expect(
      Promise.resolve().then(() =>
        m.ingestAudio('c1', 'mic', Buffer.from('x'), undefined, undefined, clip(0)),
      ),
    ).rejects.toThrow();
    expect(m.get('c1')!.audio!.received).toEqual({});
  });

  it('a clip that holds no speech is receipted and its file goes', async () => {
    const m = make({ hasSpeech: async () => false });
    m.start('c1');
    await m.ingestAudio('c1', 'system', Buffer.from('noise'), undefined, undefined, clip(0));
    expect(transcribe).not.toHaveBeenCalled();
    expect(held()).toEqual([]);
    expect(m.get('c1')!.audio!.received['cap1/system']).toEqual([[0, 0]]);
  });

  it('a clip whose reading fails stays on the host, is counted, and is read after the lane next succeeds', async () => {
    transcribe.mockRejectedValueOnce(new Error('engine down'));
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('first'), undefined, undefined, clip(0, clock));
    expect(held()).toHaveLength(1);
    expect(m.get('c1')!.audio!.failed).toBe(1);
    expect(m.get('c1')!.error).toMatch(/engine down/);
    expect(m.get('c1')!.transcript).toEqual([]);
    clock += 6000;
    await m.ingestAudio('c1', 'mic', Buffer.from('second'), undefined, undefined, clip(1, clock));
    expect(held()).toEqual([]);
    expect(m.get('c1')!.audio!.failed).toBe(0);
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['first', 'second']);
  });

  it('Retry reads the failed clips; one that fails again stays', async () => {
    transcribe.mockRejectedValue(new Error('engine down'));
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('a'), undefined, undefined, clip(0));
    await m.retryAudio('c1');
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(m.get('c1')!.audio!.failed).toBe(1);
    transcribe.mockImplementation(async (b) => b.toString());
    await m.retryAudio('c1');
    expect(held()).toEqual([]);
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['a']);
  });

  it('a host that starts again reads the clips it was holding', async () => {
    transcribe.mockRejectedValue(new Error('engine down'));
    const first = make();
    first.start('c1');
    await first.ingestAudio('c1', 'mic', Buffer.from('kept'), undefined, undefined, clip(0));
    transcribe.mockImplementation(async (b) => b.toString());
    const again = make();
    await again.resumeAudio();
    expect(again.get('c1')!.transcript.map((l) => l.text)).toEqual(['kept']);
    expect(held()).toEqual([]);
    expect(again.get('c1')!.audio!.received['cap1/mic']).toEqual([[0, 0]]);
  });

  it('an unreadable file costs that clip only', async () => {
    transcribe.mockRejectedValue(new Error('engine down'));
    const first = make();
    first.start('c1');
    await first.ingestAudio('c1', 'mic', Buffer.from('good'), undefined, undefined, clip(0));
    await first.ingestAudio('c1', 'mic', Buffer.from('bad'), undefined, undefined, clip(1));
    const folder = join(dir, files()[0]!);
    const bad = readdirSync(folder).sort()[1]!;
    writeFileSync(join(folder, bad), Buffer.from([1, 2]));
    transcribe.mockImplementation(async (b) => b.toString());
    const again = make();
    await again.resumeAudio();
    expect(again.get('c1')!.transcript.map((l) => l.text)).toEqual(['good']);
  });

  it('a clip that arrives late is placed where it was said, and the passes read it', async () => {
    const m = make();
    m.start('c1');
    clock += 30_000;
    await m.ingestAudio('c1', 'mic', Buffer.from('later'), undefined, undefined, clip(1, clock));
    await m.tick('c1');
    expect(analyse).toHaveBeenCalledTimes(1);
    analyse.mockClear();
    // Captured 20 s ago, arriving only now.
    await m.ingestAudio(
      'c1',
      'mic',
      Buffer.from('earlier'),
      undefined,
      undefined,
      clip(0, clock - 20_000),
    );
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['earlier', 'later']);
    await m.tick('c1');
    const lines = (analyse.mock.calls[0]![0] as { lines?: { text: string }[] }).lines;
    expect(JSON.stringify(analyse.mock.calls[0]![0])).toContain('earlier');
    expect(lines === undefined || lines.some((l) => l.text === 'earlier')).toBe(true);
  });

  it('a mic line captured with a system line is judged an echo by capture time, not arrival', async () => {
    transcribe.mockImplementation(async (b) => b.toString());
    const m = make();
    m.start('c1');
    const said = 'we should move the launch to the second week of november';
    await m.ingestAudio('c1', 'system', Buffer.from(said), undefined, undefined, {
      capture: 'cap1',
      seq: 0,
      capturedAt: clock,
    });
    clock += 5 * 60_000; // arrives five minutes later, but was captured with it
    await m.ingestAudio('c1', 'mic', Buffer.from(said), undefined, undefined, {
      capture: 'cap1',
      seq: 0,
      capturedAt: clock - 5 * 60_000 + 2000,
    });
    expect(m.get('c1')!.transcript.filter((l) => l.speaker === 'them')).toHaveLength(0);
    expect(m.get('c1')!.transcript.filter((l) => l.speaker === 'you')).toHaveLength(1);
  });

  it('clips of a meeting that has ended still belong to it', async () => {
    const m = make();
    m.start('c1');
    await m.end('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('after'), undefined, undefined, clip(0));
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['after']);
  });

  it('deleting the meeting deletes what it holds', async () => {
    transcribe.mockRejectedValue(new Error('down'));
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('a'), undefined, undefined, clip(0));
    await m.end('c1');
    await m.delete('c1');
    expect(files()).toEqual([]);
  });

  it('without a clip number it is today: no file, no receipt', async () => {
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('plain'));
    expect(files()).toEqual([]);
    expect(m.get('c1')!.audio!.received).toEqual({});
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['plain']);
  });
});
