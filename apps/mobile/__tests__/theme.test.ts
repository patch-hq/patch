// Dark / night mode (spec/15 § Dark mode). The app ships a warm dark
// translation of the leaf/cream identity and follows the OS colour scheme via
// useTheme(). These guard the thing that makes dark mode correct rather
// than half-done: the resolver/hook actually swaps palette with the OS scheme.

import { describe, it, expect, afterEach } from 'vitest';
import { lightColors, darkColors, resolveTheme, useTheme } from '../src/lib/theme';
// The vitest config aliases 'react-native' to this stub, so this is the exact
// module theme.ts's useColorScheme() reads from — driving it here IS mocking
// the OS colour scheme.
import { __setColorScheme } from './stubs/react-native';

afterEach(() => {
  // Leave the shared stub back on its default so ordering can't leak.
  __setColorScheme('light');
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
});
