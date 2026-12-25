// spec/12 § Chat status: one module decides when a host is away.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_LINK_GRACE_MS,
  HOST_MIN_REPORTED_OUTAGE_MS,
  HOST_PING_INTERVAL_MS,
  HOST_SILENCE_TIMEOUT_MS,
  HostAway,
  type HostAwayKind,
} from '../src/host-away.js';
import { makeRefuseAway } from '../src/host-away-refusal.js';

/** From a host's last sign of life to its chats reading Host offline (spec/12 § Host → server disconnect). */
const HOST_AWAY_DEADLINE_MS = 15_000;

describe('HostAway', () => {
  let up: Set<string>;
  let away: Array<[string, HostAwayKind]>;
  let announced: Array<[string, string, string | undefined]>;
  let lost: string[];
  let back: string[];
  let clock: number;
  const make = (hostIds: string[] = []) =>
    new HostAway({
      timers: { restartWindowMs: 120_000 },
      now: () => clock,
      isLinkUp: (h) => up.has(h),
      hostIds: () => hostIds,
      announce: (h, s, reason) => announced.push([h, s, reason]),
      lost: (h) => lost.push(h),
      away: (h, k) => away.push([h, k]),
      back: (h) => back.push(h),
    });

  beforeEach(() => {
    vi.useFakeTimers();
    up = new Set(['h1']);
    away = [];
    announced = [];
    lost = [];
    back = [];
    clock = 1_000;
  });
  afterEach(() => vi.useRealTimers());

  it('reads a silent host offline within 15 s end to end', () => {
    const a = make();
    // The link drops a silent host after the silence timeout; the grace follows.
    vi.advanceTimersByTime(HOST_SILENCE_TIMEOUT_MS + HOST_PING_INTERVAL_MS);
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    expect(away).toEqual([]);
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS);
    expect(away).toEqual([['h1', 'offline']]);
    expect(
      HOST_SILENCE_TIMEOUT_MS + HOST_PING_INTERVAL_MS + HOST_LINK_GRACE_MS,
    ).toBeLessThanOrEqual(HOST_AWAY_DEADLINE_MS);
  });

  it('a host that stalls for a few seconds and answers never reads offline or flaps', () => {
    const a = make();
    // The socket stays up: nothing reaches HostAway until the link itself drops.
    vi.advanceTimersByTime(HOST_SILENCE_TIMEOUT_MS - 1_000);
    expect(away).toEqual([]);
    expect(announced).toEqual([]);
    a.stop();
  });

  it('never announces a blip that returns inside the grace', () => {
    const a = make();
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS - 1);
    up.add('h1');
    a.linkChanged('h1', 'online');
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS * 2);
    expect(announced).toEqual([]);
    expect(away).toEqual([]);
  });

  it('an announced restart is restarting, never offline, until the window ends', () => {
    const a = make();
    a.announceRestart('h1');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS + 1_000);
    expect(away).toEqual([['h1', 'restarting']]);
    expect(lost).toEqual(['h1']);
    expect(announced).toEqual([]);
    vi.advanceTimersByTime(120_000);
    expect(away).toEqual([
      ['h1', 'restarting'],
      ['h1', 'offline'],
    ]);
    expect(announced).toEqual([['h1', 'offline', undefined]]);
  });

  it('an update that does not return says so in the offline it ends with, and never reads updating after', () => {
    const a = make();
    a.announceRestart('h1', 'update');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(120_000);
    expect(announced).toEqual([['h1', 'offline', 'did not come back after the update']]);
    expect(a.awayOf('h1')).toMatchObject({ kind: 'offline' });
    vi.advanceTimersByTime(600_000);
    expect(announced).toHaveLength(1);
  });

  it('an unannounced drop is told offline after the grace', () => {
    const a = make();
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS);
    expect(announced).toEqual([['h1', 'offline', undefined]]);
  });

  it('a restart that returns inside the window never reads offline and records no span', () => {
    const a = make();
    a.announceRestart('h1');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(30_000);
    up.add('h1');
    a.linkChanged('h1', 'online');
    vi.advanceTimersByTime(300_000);
    expect(away).toEqual([['h1', 'restarting']]);
    expect(a.takeReturn('h1')).toBeNull();
  });

  it('a host that has not attached when the server starts reads offline after the window', () => {
    up.clear();
    make(['h1', 'h2']).start();
    vi.advanceTimersByTime(120_000);
    expect(away).toEqual([
      ['h1', 'restarting'],
      ['h2', 'restarting'],
      ['h1', 'offline'],
      ['h2', 'offline'],
    ]);
  });

  it('a host back inside the boot window is never marked', () => {
    up.clear();
    const a = make(['h1']);
    a.start();
    vi.advanceTimersByTime(60_000);
    expect(a.awayOf('h1')).toMatchObject({ kind: 'restarting' });
    up.add('h1');
    a.linkChanged('h1', 'online');
    vi.advanceTimersByTime(120_000);
    expect(away).toEqual([['h1', 'restarting']]);
    expect(a.awayOf('h1')).toBeNull();
  });

  it('reports the offline span once when the host is back', () => {
    const a = make();
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    clock = 5_000;
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS);
    clock = 65_000;
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(a.takeReturn('h1')).toEqual({ from: 5_000, to: 65_000 });
    expect(a.takeReturn('h1')).toBeNull();
  });

  it('writes no line for a drop shorter than a minute, even though chats read offline', () => {
    const a = make();
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    clock = 5_000;
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS);
    expect(away).toEqual([['h1', 'offline']]);
    clock = 5_000 + HOST_MIN_REPORTED_OUTAGE_MS - 1;
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(a.takeReturn('h1')).toBeNull();
  });

  it('writes no line for an announced restart, however long it took', () => {
    const a = make();
    a.announceRestart('h1');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    vi.advanceTimersByTime(HOST_LINK_GRACE_MS);
    clock = 100_000;
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(a.takeReturn('h1')).toBeNull();
  });

  it('writes one line for a restart that never came back in its window, once the host returns', () => {
    const a = make();
    a.announceRestart('h1');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    clock = 1_000;
    vi.advanceTimersByTime(120_000);
    expect(away.at(-1)).toEqual(['h1', 'offline']);
    clock = 400_000;
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(a.takeReturn('h1')).toEqual({ from: 1_000, to: 400_000 });
  });

  it('a restart announced over a link that never drops ends with the window, and the chats are told', () => {
    const a = make();
    a.announceRestart('h1', 'update');
    expect(a.awayOf('h1')?.kind).toBe('restarting');
    vi.advanceTimersByTime(120_000);
    expect(a.awayOf('h1')).toBeNull();
    expect(back).toEqual(['h1']);
    expect(announced).toEqual([]);
  });

  it('a host that returns after being away tells its chats it is back; a blip that never was away does not', () => {
    const a = make();
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(back).toEqual([]);
    a.announceRestart('h1', 'restart');
    up.delete('h1');
    a.linkChanged('h1', 'offline');
    up.add('h1');
    a.linkChanged('h1', 'online');
    expect(a.awayOf('h1')).toBeNull();
    expect(back).toEqual(['h1']);
  });
});

describe('refuseAway', () => {
  const labels: Record<string, string> = { 'host-1': 'Studio Mac' };
  const kinds: Record<string, 'restarting' | 'offline'> = { 'host-1': 'restarting' };
  const refuse = makeRefuseAway(
    { hostLabel: (id) => labels[id] ?? id },
    { hostAwayKind: (id) => kinds[id] ?? 'offline' },
  );

  it('keeps the host_offline code and names the host by its label', () => {
    expect(refuse('host-1')).toEqual({
      error: 'host_offline',
      message: 'Studio Mac is restarting',
      hostId: 'host-1',
    });
  });

  it('reads offline for a host that is not announced as restarting', () => {
    expect(refuse('host-2').message).toBe('host-2 is offline');
  });
});
