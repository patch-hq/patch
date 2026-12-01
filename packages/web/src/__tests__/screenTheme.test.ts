// Day and night on the display page (spec/16 § Screens): dark from 19:00 to 07:00.

import { describe, it, expect } from 'vitest';
import { themeFor } from '../screen/theme.js';

const at = (h: number, m = 0): Date => new Date(2026, 11, 1, h, m);

describe('themeFor', () => {
  it('is dark from 19:00 until 07:00 and light between', () => {
    expect(themeFor(at(18, 59), '')).toBe('light');
    expect(themeFor(at(19), '')).toBe('dark');
    expect(themeFor(at(23, 30), '')).toBe('dark');
    expect(themeFor(at(0), '')).toBe('dark');
    expect(themeFor(at(6, 59), '')).toBe('dark');
    expect(themeFor(at(7), '')).toBe('light');
    expect(themeFor(at(12), '')).toBe('light');
  });
  it('can be forced with ?theme= for checking a layout', () => {
    expect(themeFor(at(12), '?theme=night')).toBe('dark');
    expect(themeFor(at(23), '?theme=day')).toBe('light');
  });
  it('refuses a theme it does not know', () => {
    expect(() => themeFor(at(12), '?theme=dusk')).toThrow(/day or night/);
  });
});
