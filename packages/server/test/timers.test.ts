import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { Timer } from '@patch/wire';
import { TimerService, speakDuration } from '../src/timers.js';

const logger = pino({ level: 'silent' });

describe('TimerService', () => {
  let dir: string;
  let changes: Timer[][];
  let rang: Timer[];
  const make = (file?: string): TimerService =>
    new TimerService({
      logger,
      timeZone: () => 'Europe/London',
      ...(file ? { file } : {}),
      onChanged: (t) => changes.push(t),
      onRing: (t) => rang.push(t),
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-20T10:00:00Z'));
    dir = mkdtempSync(join(tmpdir(), 'patch-timers-'));
    changes = [];
    rang = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sets a timer, reads it back, and rings it when it is done', () => {
    const svc = make();
    const out = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'set',
      seconds: 600,
      label: 'pasta',
      deviceId: 'kitchen',
    });
    expect(out).toEqual({ ok: true, message: 'Timer set: the pasta timer, 10 minutes.' });
    vi.advanceTimersByTime(4 * 60_000);
    const listed = svc.handle({ type: 'timers.request', requestId: 'r', action: 'list' });
    expect(listed.message).toContain('the pasta timer has 6 minutes left');
    // Reading state never creates a timer.
    expect(svc.list()).toHaveLength(1);
    vi.advanceTimersByTime(6 * 60_000);
    expect(svc.list()[0]!.state).toBe('ringing');
    expect(changes.at(-1)![0]!.state).toBe('ringing');
    svc.close();
  });

  it('an alarm for a wall-clock time is kind alarm; a past time is refused', () => {
    const svc = make();
    const past = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'set',
      at: Date.now() - 1000,
    });
    expect(past.ok).toBe(false);
    const ok = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'set',
      at: Date.now() + 3600_000,
    });
    expect(ok.ok).toBe(true);
    // 10:00 UTC now; the alarm is an hour on, told in the account's zone (London, GMT in November).
    expect(ok.message).toContain('Alarm set for 11:00 GMT');
    expect(svc.list()[0]!.kind).toBe('alarm');
    svc.close();
  });

  it('changes and cancels by label, and says when the label is ambiguous', () => {
    const svc = make();
    const set = (label: string, seconds: number): void => {
      svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds, label });
    };
    set('pasta', 600);
    set('pasta sauce', 300);
    const ambiguous = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'cancel',
      timer: 'pasta',
    });
    expect(ambiguous.ok).toBe(false);
    expect(ambiguous.message).toContain('Several timers match');
    const changed = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'update',
      timer: 'sauce',
      addSeconds: 120,
    });
    expect(changed.message).toBe('the pasta sauce timer has 7 minutes left.');
    const gone = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'cancel',
      timer: 'sauce',
    });
    expect(gone.ok).toBe(true);
    expect(svc.list().map((t) => t.label)).toEqual(['pasta']);
    svc.close();
  });

  it('pauses, resumes, renames and retimes; a paused timer does not ring', () => {
    const svc = make();
    svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 600 });
    vi.advanceTimersByTime(60_000);
    const paused = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'update',
      paused: true,
    });
    expect(paused.message).toBe('the 10 minutes timer is paused with 9 minutes left.');
    expect(svc.list()[0]).toMatchObject({ state: 'paused', leftMs: 540_000 });
    vi.advanceTimersByTime(60 * 60_000);
    expect(svc.list()[0]!.state).toBe('paused');
    expect(rang).toEqual([]);
    svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'update',
      addSeconds: 60,
      label: 'rice',
    });
    expect(svc.list()[0]).toMatchObject({ state: 'paused', leftMs: 600_000, label: 'rice' });
    svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'update',
      paused: false,
      setSeconds: 30,
    });
    expect(svc.list()[0]).toMatchObject({ state: 'running', label: 'rice' });
    expect(svc.list()[0]!.leftMs).toBeUndefined();
    vi.advanceTimersByTime(30_000);
    expect(svc.list()[0]!.state).toBe('ringing');
    expect(rang.map((t) => t.label)).toEqual(['rice']);
    const ringing = svc.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'update',
      paused: true,
    });
    expect(ringing.ok).toBe(false);
    svc.close();
  });

  it('an update that changes nothing is refused', () => {
    const svc = make();
    svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 600 });
    expect(svc.handle({ type: 'timers.request', requestId: 'r', action: 'update' }).ok).toBe(false);
    svc.close();
  });

  it('a paused timer survives a restart still paused', () => {
    const file = join(dir, 'timers.json');
    const a = make(file);
    a.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 600 });
    a.handle({ type: 'timers.request', requestId: 'r', action: 'update', paused: true });
    a.close();
    vi.advanceTimersByTime(3_600_000);
    const b = make(file);
    expect(b.list()[0]).toMatchObject({ state: 'paused', leftMs: 600_000 });
    b.close();
  });

  it('stopping a ringing timer removes it; an unknown id is reported', () => {
    const svc = make();
    svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 5 });
    vi.advanceTimersByTime(5000);
    const id = svc.list()[0]!.id;
    expect(svc.stop(id)).toBe(true);
    expect(svc.stop(id)).toBe(false);
    expect(svc.list()).toEqual([]);
    svc.close();
  });

  it('a ringing timer nobody stops is silenced after ten minutes', () => {
    const svc = make();
    svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 5 });
    vi.advanceTimersByTime(5000 + 10 * 60_000);
    expect(svc.list()).toEqual([]);
    svc.close();
  });

  it('survives a restart: running timers keep their time, and a file that cannot be read starts with none', () => {
    const file = join(dir, 'timers.json');
    const a = make(file);
    a.handle({
      type: 'timers.request',
      requestId: 'r',
      action: 'set',
      seconds: 900,
      label: 'tea',
    });
    a.close();
    vi.advanceTimersByTime(60_000);
    const b = make(file);
    expect(b.list()).toHaveLength(1);
    expect(b.handle({ type: 'timers.request', requestId: 'r', action: 'list' }).message).toContain(
      '14 minutes left',
    );
    b.close();
    writeFileSync(file, '{not json');
    expect(make(file).list()).toEqual([]);
  });

  it('a ring still wakes surfaces, and is logged loudly, when the store cannot be written', () => {
    const blocker = join(dir, 'not-a-dir');
    writeFileSync(blocker, '');
    const lines: string[] = [];
    const loud = pino({ level: 'error' }, { write: (l: string) => void lines.push(l) });
    const svc = new TimerService({
      logger: loud,
      timeZone: () => 'Europe/London',
      file: join(blocker, 'timers.json'),
      onChanged: (t) => changes.push(t),
      onRing: (t) => rang.push(t),
    });
    svc.handle({ type: 'timers.request', requestId: 'r', action: 'set', seconds: 60 });
    expect(() => vi.advanceTimersByTime(60_000)).not.toThrow();
    expect(rang).toHaveLength(1);
    expect(changes.at(-1)![0]!.state).toBe('ringing');
    expect(lines.some((l) => l.includes('timers: could not save the timer store'))).toBe(true);
    svc.close();
  });

  it('says durations the way a person would', () => {
    expect(speakDuration(90_000)).toBe('1 minute 30 seconds');
    expect(speakDuration(3_900_000)).toBe('1 hour 5 minutes');
    expect(speakDuration(45_000)).toBe('45 seconds');
  });
});
