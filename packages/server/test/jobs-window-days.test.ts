// Run window weekdays — spec/08 § Run window. 2026-10-07 is a Wednesday.
import { describe, it, expect } from 'vitest';
import { inRunWindow, RunWindow } from '@patch/wire/jobs';

const at = (day: number, h: number, m = 0): number => Date.UTC(2026, 9, day, h, m);
const weekdays = { start: '09:00', end: '17:00', timezone: 'Europe/London', days: [1, 2, 3, 4, 5] };

describe('run window days', () => {
  it('is open inside the hours on a listed day', () => {
    expect(inRunWindow(weekdays, at(7, 10))).toBe(true); // Wed
  });
  it('is closed inside the hours on an unlisted day', () => {
    expect(inRunWindow(weekdays, at(10, 10))).toBe(false); // Sat
    expect(inRunWindow(weekdays, at(11, 10))).toBe(false); // Sun
  });
  it('is open again on Monday 9am', () => {
    expect(inRunWindow(weekdays, at(12, 7, 59))).toBe(false); // 08:59 BST
    expect(inRunWindow(weekdays, at(12, 8, 0))).toBe(true); // 09:00 BST
  });
  it('uses the weekday in the window zone, not UTC', () => {
    const w = { start: '00:00', end: '06:00', timezone: 'Pacific/Auckland', days: [4] };
    expect(inRunWindow(w, at(7, 14))).toBe(true); // Thu 03:00 NZDT, Wed in UTC
  });
  it('gives the after-midnight part of a wrapping window to the day it opened', () => {
    const w = { start: '22:00', end: '06:00', timezone: 'UTC', days: [5] }; // Friday
    expect(inRunWindow(w, at(9, 23))).toBe(true); // Fri 23:00
    expect(inRunWindow(w, at(10, 3))).toBe(true); // Sat 03:00
    expect(inRunWindow(w, at(11, 3))).toBe(false); // Sun 03:00
    expect(inRunWindow(w, at(10, 23))).toBe(false); // Sat 23:00
  });
  it('without days behaves as before', () => {
    expect(inRunWindow({ start: '09:00', end: '17:00', timezone: 'UTC' }, at(10, 10))).toBe(true);
  });
  it('rejects empty, repeated and out-of-range days', () => {
    const base = { start: '09:00', end: '17:00', timezone: 'UTC' };
    expect(RunWindow.safeParse({ ...base, days: [] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [1, 1] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [0] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [8] }).success).toBe(false);
    expect(RunWindow.safeParse({ ...base, days: [1, 5] }).success).toBe(true);
  });
});
