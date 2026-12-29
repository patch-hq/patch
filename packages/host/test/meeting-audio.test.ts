// A meeting's clips are held by the host until their words are in the record (spec/07 § Meetings). Stand-in
// transcriber only: nothing here reaches a speech service.

import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { MeetingManager, type MeetingAnalysis, type MeetingDeps } from '../src/meeting.js';
import { ProviderRefusal } from '../src/audio/providerRefusal.js';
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
  const clip = (seq: number, capturedAt = clock, sentAt = clock) => ({
    capture: 'cap1',
    seq,
    capturedAt,
    sentAt,
  });
  const put = (
    m: MeetingManager,
    text: string,
    c: ReturnType<typeof clip>,
    lane: 'mic' | 'system' = 'mic',
  ) => m.ingestAudio('c1', lane, Buffer.from(text), undefined, undefined, c);
  const at = (m: MeetingManager): number[] => m.get('c1')!.transcript.map((l) => l.at);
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
    await vi.waitFor(() => expect(received(m)).toEqual([[0, 0]]));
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
    await expect(put(m, 'x', clip(0))).rejects.toThrow();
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
    await m.ingestAudio(
      'c1',
      'mic',
      Buffer.from('second'),
      undefined,
      undefined,
      clip(1, clock, clock),
    );
    await vi.waitFor(() => expect(held()).toEqual([]));
    expect(m.get('c1')!.audio!.failed).toBe(0);
    expect(
      m
        .get('c1')!
        .transcript.map((l) => l.text)
        .sort(),
    ).toEqual(['first', 'second']);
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
    // Captured 20 s ago, arriving only now (sent just now by a surface whose clock agrees).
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
      sentAt: clock,
    });
    clock += 5 * 60_000; // arrives five minutes later, but was captured with it
    await m.ingestAudio('c1', 'mic', Buffer.from(said), undefined, undefined, {
      capture: 'cap1',
      seq: 0,
      capturedAt: clock - 5 * 60_000 + 2000,
      sentAt: clock,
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

  it('without a clip number nothing is kept and nothing is receipted', async () => {
    const m = make();
    m.start('c1');
    await m.ingestAudio('c1', 'mic', Buffer.from('plain'));
    expect(files()).toEqual([]);
    expect(m.get('c1')!.audio!.received).toEqual({});
    expect(m.get('c1')!.transcript.map((l) => l.text)).toEqual(['plain']);
  });

  describe('where a clip falls in the meeting is fixed when the host receives it', () => {
    it('a clip said before End and arriving an hour later keeps its place', async () => {
      const m = make();
      m.start('c1');
      clock += 60_000;
      await m.end('c1');
      const said = 1_000_000 + 50_000;
      clock += 3_600_000;
      await put(m, 'late', clip(0, said, clock));
      expect(at(m)).toEqual([50_000]);
    });

    it('a failed clip read again later keeps the place it was given', async () => {
      transcribe.mockRejectedValueOnce(new Error('engine down'));
      const m = make();
      m.start('c1');
      clock += 20_000;
      await put(m, 'x', clip(0, clock, clock));
      clock += 60_000;
      await m.end('c1');
      clock += 3_600_000;
      await m.retryAudio('c1');
      expect(at(m)).toEqual([20_000]);
    });

    it('a clip captured before a pause and arriving after resume lands before the pause', async () => {
      const m = make();
      m.start('c1');
      clock += 20_000;
      const said = clock;
      clock += 10_000;
      m.pause('c1');
      clock += 600_000;
      m.resume('c1');
      clock += 5_000;
      await put(m, 'before', clip(0, said, clock));
      await put(m, 'after', clip(1, clock, clock));
      expect(at(m)).toEqual([20_000, 35_000]);
    });

    it('a surface whose clock is wrong puts the clip in the same place', async () => {
      const m = make();
      m.start('c1');
      clock += 40_000;
      const skew = 300_000;
      await put(m, 'x', clip(0, clock - 10_000 + skew, clock + skew));
      expect(at(m)).toEqual([30_000]);
    });
  });

  describe('failures', () => {
    it('a clip the service refused is counted and only Retry reads it again', async () => {
      transcribe.mockRejectedValueOnce(
        new ProviderRefusal('Groq', 'refused the request (HTTP 400)', undefined, '', 400),
      );
      const m = make();
      m.start('c1');
      await put(m, 'bad', clip(0));
      expect(m.get('c1')!.audio!.failed).toBe(1);
      transcribe.mockClear();
      await put(m, 'good', clip(1));
      await m.retryAudio('c1', false).catch(() => undefined);
      expect(transcribe.mock.calls.map((c) => c[0].toString())).toEqual(['good', 'bad']);
      expect(m.get('c1')!.audio!.failed).toBe(0);
    });

    it('a service that cannot be reached is tried again after the lane next succeeds, and stops at the first failure', async () => {
      transcribe.mockRejectedValue(new Error('offline'));
      const m = make();
      m.start('c1');
      for (let i = 0; i < 3; i++) await put(m, `f${i}`, clip(i));
      expect(m.get('c1')!.audio!.failed).toBe(3);
      transcribe.mockReset();
      transcribe.mockResolvedValueOnce('live');
      transcribe.mockRejectedValue(new Error('offline'));
      await put(m, 'live', clip(3));
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(2));
      await new Promise((r) => setTimeout(r, 20));
      expect(transcribe).toHaveBeenCalledTimes(2);
      expect(m.get('c1')!.audio!.failed).toBe(3);
    });

    it('a live clip does not wait for the backlog', async () => {
      transcribe.mockRejectedValue(new Error('offline'));
      const m = make();
      m.start('c1');
      await put(m, 'old', clip(0));
      let slow!: (t: string) => void;
      transcribe.mockReset();
      transcribe.mockResolvedValueOnce('first');
      transcribe.mockImplementationOnce(() => new Promise<string>((r) => (slow = r)));
      transcribe.mockResolvedValue('live');
      await put(m, 'a', clip(1)); // succeeds, starts the backlog read of 'old', which hangs
      await vi.waitFor(() => expect(slow).toBeDefined());
      await put(m, 'b', clip(2));
      expect(m.get('c1')!.transcript.map((l) => l.text)).toContain('live');
      slow('old words');
      await vi.waitFor(() => expect(m.get('c1')!.audio!.failed).toBe(0));
    });
  });

  describe('crashes and repeats', () => {
    it('words committed but the file not yet removed: not added twice when the host starts', async () => {
      const first = make();
      first.start('c1');
      const folder = (): string => join(dir, files()[0]!);
      const saved = join(dir, 'saved.clip');
      transcribe.mockImplementation(async (b) => {
        copyFileSync(join(folder(), readdirSync(folder())[0]!), saved);
        return b.toString();
      });
      await put(first, 'once', clip(0));
      // The kill: the words are in, the file is back.
      copyFileSync(saved, join(folder(), 'cap1.mic.00000000.clip'));
      const again = make();
      await again.resumeAudio();
      expect(again.get('c1')!.transcript.map((l) => l.text)).toEqual(['once']);
      expect(held()).toEqual([]);
    });

    it('the file is on the disk before the receipt', async () => {
      const m = make();
      m.start('c1');
      const probe = await open(join(dir, 'probe'), 'w');
      const proto = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
      await probe.close();
      const seen: unknown[] = [];
      const real = proto.sync;
      const spy = vi.spyOn(proto, 'sync').mockImplementation(function (this: unknown) {
        seen.push(received(m));
        return real.call(this);
      });
      await put(m, 'x', clip(0));
      spy.mockRestore();
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((r) => r === undefined)).toBe(true);
    });

    it('files a kill left half written are removed when the host starts', async () => {
      transcribe.mockRejectedValue(new Error('down'));
      const first = make();
      first.start('c1');
      await put(first, 'x', clip(0));
      writeFileSync(join(dir, files()[0]!, 'cap1.mic.00000009.clip.tmp'), 'half');
      transcribe.mockImplementation(async (b) => b.toString());
      await make().resumeAudio();
      expect(held()).toEqual([]);
    });

    it('a clip sent again while the first is being read is only receipted', async () => {
      let release!: (t: string) => void;
      transcribe.mockImplementation(() => new Promise<string>((r) => (release = r)));
      const m = make();
      m.start('c1');
      const a = put(m, 'x', clip(0));
      await vi.waitFor(() => expect(release).toBeDefined());
      await put(m, 'x', clip(0));
      release('words');
      await a;
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(m.get('c1')!.transcript).toHaveLength(1);
    });

    it('two copies of one clip arriving together are written once and read once', async () => {
      const m = make();
      m.start('c1');
      await Promise.all([put(m, 'x', clip(0)), put(m, 'x', clip(0))]);
      expect(transcribe).toHaveBeenCalledTimes(1);
      expect(m.get('c1')!.transcript).toHaveLength(1);
      expect(received(m)).toEqual([[0, 0]]);
    });

    it('a chat whose id the folder name changes is taken up under its own id', async () => {
      const first = new MeetingManager({
        dir,
        transcribe: async () => {
          throw new Error('down');
        },
        analyse: analyse as never,
        writeup: vi.fn(async () => ({ title: 't', sections: [] })),
        prompts: () => ({ now: '', notes: '', actions: '' }),
        startChat: vi.fn(async () => 'c'),
        logger,
        emit: () => undefined,
        now: () => clock,
        newId: () => 'id',
        setInterval: () => 1,
        clearInterval: () => undefined,
      });
      first.start('chat/1:x');
      await first.ingestAudio(
        'chat/1:x',
        'mic',
        Buffer.from('kept'),
        undefined,
        undefined,
        clip(0),
      );
      const again = make();
      await again.resumeAudio();
      expect(again.get('chat/1:x')!.transcript.map((l) => l.text)).toEqual(['kept']);
    });

    it('one meeting that cannot be taken up does not stop the others', async () => {
      transcribe.mockRejectedValue(new Error('down'));
      const first = make();
      first.start('c1');
      first.start('c2');
      await first.ingestAudio('c1', 'mic', Buffer.from('one'), undefined, undefined, clip(0));
      await first.ingestAudio('c2', 'mic', Buffer.from('two'), undefined, undefined, clip(0));
      writeFileSync(join(dir, 'c1.json'), '{ not json');
      transcribe.mockImplementation(async (b) => b.toString());
      const again = make();
      await again.resumeAudio();
      expect(again.get('c2')!.transcript.map((l) => l.text)).toEqual(['two']);
    });
  });

  describe('End while clips are still to come', () => {
    const wants = { 'cap1/mic': [[0, 1]] as [number, number][] };
    const written = (m: MeetingManager): boolean => m.get('c1')!.writeup != null;

    it('ends the meeting at once but finishes the notes only when the host holds every clip', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'the first words said', clip(0));
      await m.end('c1', { held: wants });
      expect(m.get('c1')!.status).toBe('ended');
      expect(written(m)).toBe(false);
      await put(m, 'and the second', clip(1));
      await vi.waitFor(() => expect(written(m)).toBe(true));
      expect(m.get('c1')!.transcript).toHaveLength(2);
    });

    it('keeps waiting across a host restart', async () => {
      const first = make();
      first.start('c1');
      await put(first, 'the first words said', clip(0));
      await first.end('c1', { held: wants });
      const again = make();
      await again.resumeAudio();
      expect(written(again)).toBe(false);
      await again.ingestAudio('c1', 'mic', Buffer.from('two'), undefined, undefined, clip(1));
      await vi.waitFor(() => expect(written(again)).toBe(true));
    });

    it('an End sent again with fewer clips replaces the list', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'the first words said', clip(0));
      await m.end('c1', { held: wants });
      expect(written(m)).toBe(false);
      await m.end('c1', { held: {} });
      await vi.waitFor(() => expect(written(m)).toBe(true));
    });

    it('an End with no list finishes at once, and a clip that comes after is put in the notes', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'first', clip(0));
      await m.end('c1');
      expect(written(m)).toBe(true);
      analyse.mockClear();
      await put(m, 'late', clip(1));
      await vi.waitFor(() => expect(analyse).toHaveBeenCalledTimes(1));
    });
  });
  describe('a control that waited to be sent is placed where it was pressed', () => {
    it('Pause and Resume pressed offline open and close the stretches at the pressed times, on the surface clock', async () => {
      const m = make();
      m.start('c1');
      // Pressed 20 s and 30 s in, sent an hour later from a clock 5 minutes fast.
      const skew = 300_000;
      clock += 3_600_000;
      const sent = clock + skew;
      m.pause('c1', m.timeOf({ at: 1_000_000 + 20_000 + skew, sentAt: sent }));
      m.resume('c1', m.timeOf({ at: 1_000_000 + 30_000 + skew, sentAt: sent }));
      await put(m, 'x', clip(0, 1_000_000 + 25_000, clock));
      expect(m.get('c1')!.stretches).toEqual([
        { from: 1_000_000, to: 1_000_000 + 20_000 },
        { from: 1_000_000 + 30_000 },
      ]);
    });

    it('an End pressed offline ends the meeting at the pressed time, not the arrival', async () => {
      const m = make();
      m.start('c1');
      clock += 3_600_000;
      await m.end('c1', { at: m.timeOf({ at: 1_000_000 + 45_000, sentAt: clock }) });
      expect(m.get('c1')!.stretches).toEqual([{ from: 1_000_000, to: 1_000_000 + 45_000 }]);
    });
  });

  describe('what the notes wait for is said on the meeting', () => {
    const wants = { 'cap1/mic': [[0, 1]] as [number, number][] };
    it('names the clips and the device while it waits, and clears when they come', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'the first words said', clip(0));
      await m.end('c1', { held: wants, device: 'Pixel' });
      expect(m.get('c1')!.audio!.waiting).toEqual({ clips: 1, device: 'Pixel' });
      await put(m, 'and the second', clip(1));
      await vi.waitFor(() => expect(m.get('c1')!.writeup).toBeTruthy());
      expect(m.get('c1')!.audio!.waiting).toBeUndefined();
    });

    it('Finish without (an End with nothing held) finishes the notes and clears the wait', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'the first words said', clip(0));
      await m.end('c1', { held: wants, device: 'Pixel' });
      await m.end('c1', { held: {} });
      await vi.waitFor(() => expect(m.get('c1')!.writeup).toBeTruthy());
      expect(m.get('c1')!.audio!.waiting).toBeUndefined();
    });
  });

  describe('notes the person edited', () => {
    it('are not written over by audio that arrives late, but Regenerate replaces them', async () => {
      const m = make();
      m.start('c1');
      await put(m, 'the first words said', clip(0));
      await m.end('c1');
      m.setWriteup('c1', { title: 'mine', sections: [] });
      await put(m, 'a late clip of words', clip(1));
      await vi.waitFor(() => expect(analyse).toHaveBeenCalledTimes(2));
      expect(m.get('c1')!.writeup!.title).toBe('mine');
      await m.regenerateWriteup('c1');
      expect(m.get('c1')!.writeup!.title).toBe('t');
    });
  });
});
