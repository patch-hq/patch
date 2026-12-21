// Dark / night mode (spec/15 § Dark mode). The app ships a warm dark
// translation of the leaf/cream identity and follows the OS colour scheme via
// useTheme(). These guard the two things that make dark mode correct rather
// than half-done: the dark palette is COMPLETE (no token silently missing, so a
// screen can never fall back to an undefined colour) and DISTINCT from light,
// and the resolver/hook actually swaps palette with the OS scheme.

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { lightColors, darkColors, radii, resolveTheme, space, useTheme } from '../src/lib/theme';
// The vitest config aliases 'react-native' to this stub, so this is the exact
// module theme.ts's useColorScheme() reads from — driving it here IS mocking
// the OS colour scheme.
import { __setColorScheme } from './stubs/react-native';

afterEach(() => {
  // Leave the shared stub back on its default so ordering can't leak.
  __setColorScheme('light');
});

describe('dark palette completeness', () => {
  it('defines every token the light palette defines — no missing colour', () => {
    expect(Object.keys(darkColors).sort()).toEqual(Object.keys(lightColors).sort());
    for (const key of Object.keys(lightColors) as Array<keyof typeof lightColors>) {
      expect(typeof darkColors[key]).toBe('string');
      expect(darkColors[key].length).toBeGreaterThan(0);
    }
  });

  it('is a genuine dark translation, not the light palette — every token differs', () => {
    for (const key of Object.keys(lightColors) as Array<keyof typeof lightColors>) {
      expect(darkColors[key]).not.toBe(lightColors[key]);
    }
  });
});

describe('resolveTheme — scheme → palette', () => {
  it("returns the dark palette for 'dark'", () => {
    expect(resolveTheme('dark')).toBe(darkColors);
  });
  it("returns the light palette for 'light'", () => {
    expect(resolveTheme('light')).toBe(lightColors);
  });
  it('defaults to light when the OS scheme is unknown (null / undefined)', () => {
    expect(resolveTheme(null)).toBe(lightColors);
    expect(resolveTheme(undefined)).toBe(lightColors);
  });
});

describe('useTheme — follows the OS colour scheme', () => {
  it("returns the dark palette when useColorScheme is 'dark'", () => {
    __setColorScheme('dark');
    expect(useTheme()).toBe(darkColors);
    expect(useTheme().paper).toBe(darkColors.paper);
  });

  it("returns the light palette when useColorScheme is 'light'", () => {
    __setColorScheme('light');
    expect(useTheme()).toBe(lightColors);
    expect(useTheme().paper).toBe(lightColors.paper);
  });
});

// Radii and space are generated from the shared token source, so this pins what
// reached the phone and what reached web's CSS to that one source.
describe('scales match the token source', () => {
  const root = resolve(import.meta.dirname, '../../../packages/web/src/styles/tokens');
  const source = JSON.parse(readFileSync(resolve(root, 'tokens.json'), 'utf8')) as {
    radii: Record<string, number>;
    space: Record<string, number>;
  };
  const css = readFileSync(resolve(root, 'tokens.generated.css'), 'utf8');
  const cssVar = (name: string): string | undefined =>
    new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1];
  const px = (v: number): string => (v === 999 ? '999px' : `${v}px`);

  it('every mobile radius is the source value, and web declares the same', () => {
    expect(radii).toEqual(source.radii);
    for (const [name, value] of Object.entries(source.radii)) {
      expect(cssVar(name === 'radius' ? 'radius' : `radius-${name}`)).toBe(px(value));
    }
  });

  it('every mobile space step is the source value, and web declares the same', () => {
    expect(space).toEqual(source.space);
    for (const [name, value] of Object.entries(source.space)) {
      expect(cssVar(`space-${name}`)).toBe(px(value));
    }
  });
});

describe('waiting colour (responding dot)', () => {
  it('is orange in both palettes', () => {
    const values = [lightColors.waiting, darkColors.waiting].map((c) => c.slice(1));
    for (const hex of values) {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [
        number,
        number,
        number,
      ];
      const hue = 60 * ((g - b) / (Math.max(r, g, b) - Math.min(r, g, b)));
      expect(hue).toBeGreaterThanOrEqual(20);
      expect(hue).toBeLessThanOrEqual(35);
    }
  });
});
