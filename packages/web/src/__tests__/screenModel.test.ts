// The display page's decisions (spec/16 § Screens): which layout, how long left, the clock.

import { describe, it, expect } from 'vitest';
import type { ScreenPage } from '@patch/wire';
import {
  chooseView,
  clockText,
  deviceIdOf,
  formatLeft,
  fractionLeft,
  leftMs,
  pickActive,
  formatTotal,
  timerName,
  type ScreenTimer,
} from '../screen/model.js';

const page = (id: string, fullscreen = false): ScreenPage => ({
  id,
  title: id,
  html: '<p/>',
  fullscreen,
});
const timer = (over: Partial<ScreenTimer> = {}): ScreenTimer => ({
  id: 't1',
  label: 'Pasta',
  kind: 'timer',
  endsAt: 10_000,
  totalMs: 10_000,
  state: 'running',
  ...over,
});

describe('chooseView', () => {
  it('shows the clock when nothing is showing and no timer is set', () => {
    expect(chooseView([], null, [])).toEqual({ kind: 'idle', bubbles: [] });
  });
  it('fills the screen with a lone timer', () => {
    expect(chooseView([], null, [timer()]).kind).toBe('one-timer');
  });
  it('keeps the clock, with every timer as a bubble, when there are several and no page', () => {
    const v = chooseView([], null, [timer(), timer({ id: 't2' })]);
    expect(v.kind).toBe('idle');
    expect(v.kind === 'idle' && v.bubbles).toHaveLength(2);
  });
  it('puts a page in the box with timers as bubbles over it', () => {
    const v = chooseView([page('a'), page('b')], 'a', [timer()]);
    expect(v.kind === 'page' && v.active.id).toBe('a');
    expect(v.kind === 'page' && v.bubbles).toHaveLength(1);
  });
  it('shows the most recent page when the active one is gone', () => {
    const v = chooseView([page('a'), page('b')], 'zzz', []);
    expect(v.kind === 'page' && v.active.id).toBe('b');
  });
  it('lets a ringing timer take over whatever is showing, the earliest first', () => {
    const v = chooseView([page('a')], 'a', [
      timer({ id: 'late', state: 'ringing', endsAt: 5 }),
      timer({ id: 'early', state: 'ringing', endsAt: 1 }),
      timer({ id: 'run' }),
    ]);
    expect(v.kind === 'alarm' && v.timer.id).toBe('early');
  });
});

describe('pickActive', () => {
  const pages = [page('a'), page('b')];
  it('follows a page the server just brought to the front', () => {
    expect(pickActive(pages, 'b', 'a', 'a')).toBe('b');
  });
  it('stays on the tab the user chose while the front page has not changed', () => {
    expect(pickActive(pages, 'b', 'b', 'a')).toBe('a');
  });
  it('falls back to the front page when the current tab was removed, and to none with no pages', () => {
    expect(pickActive([page('b')], 'b', 'b', 'a')).toBe('b');
    expect(pickActive([], null, 'b', 'b')).toBeNull();
  });
});

describe('timer arithmetic', () => {
  it('counts down on this clock using the server skew, holds when paused, is zero when ringing', () => {
    const t = timer({ endsAt: 100_000 });
    expect(leftMs(t, 40_000, 0)).toBe(60_000);
    expect(leftMs(t, 40_000, 10_000)).toBe(50_000);
    expect(leftMs(t, 500_000, 0)).toBe(0);
    expect(leftMs(timer({ state: 'paused', leftMs: 7_000 }), 0, 0)).toBe(7_000);
    expect(leftMs(timer({ state: 'ringing' }), 0, 0)).toBe(0);
  });
  it('formats whole seconds rounded up, with hours only when there are some', () => {
    expect(formatLeft(384_000)).toBe('6:24');
    expect(formatLeft(4_100)).toBe('0:05');
    expect(formatLeft(3_723_000)).toBe('1:02:03');
    expect(formatLeft(0)).toBe('0:00');
  });
  it('draws the ring as the share still to run', () => {
    expect(fractionLeft(timer({ endsAt: 5_000, totalMs: 10_000 }), 0, 0)).toBe(0.5);
  });
  it('says how long a timer was set for and what it is called', () => {
    expect(formatTotal(600_000)).toBe('10 min');
    expect(formatTotal(5_400_000)).toBe('1 h 30 min');
    expect(formatTotal(30_000)).toBe('30 s');
    expect(timerName(timer({ label: 'Pasta' }))).toBe('Pasta');
    expect(timerName(timer({ label: '' }))).toBe('Timer');
    expect(timerName(timer({ label: '', kind: 'alarm' }))).toBe('Alarm');
  });
});

describe('clock and token', () => {
  it('writes the time as 24-hour hours and minutes and the date in full', () => {
    expect(clockText(new Date(2026, 10, 20, 14, 32))).toEqual({
      time: '14:32',
      day: 'Friday 20 November',
    });
  });
  it('reads the device id out of a screen token and refuses anything else', () => {
    const tok = (claims: object): string =>
      `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '')}.s`;
    expect(deviceIdOf(tok({ surface_id: 'abc', surface_kind: 'screen' }))).toBe('abc');
    expect(() => deviceIdOf(tok({ surface_id: 'abc', surface_kind: 'voice-device' }))).toThrow();
    expect(() => deviceIdOf('nonsense')).toThrow();
  });
});
