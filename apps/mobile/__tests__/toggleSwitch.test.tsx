// The shared switch is drawn on the page itself as well as on raised cards, so its knob must stand
// out from both, on and off, in both schemes.

import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';
import { renderRN, findHost, byTestId } from './testUtils/render';
import { __setColorScheme } from './stubs/react-native';
import { ToggleSwitch } from '../src/components/settings/ui';
import { darkColors, lightColors } from '../src/lib/theme';

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

afterEach(() => __setColorScheme('light'));

describe('ToggleSwitch', () => {
  for (const [scheme, colors] of [
    ['light', lightColors],
    ['dark', darkColors],
  ] as const) {
    for (const value of [true, false]) {
      it(`${scheme}, ${value ? 'on' : 'off'}: the knob shows on the page and on a card`, () => {
        __setColorScheme(scheme);
        const r = renderRN(<ToggleSwitch label="x" testID="x" value={value} onChange={() => {}} />);
        const thumb = findHost(r.root, byTestId('x')).props.thumbColor as string;
        expect(contrast(thumb, colors.paper)).toBeGreaterThan(3);
        expect(contrast(thumb, colors.paperRaised)).toBeGreaterThan(3);
        act(() => r.unmount());
      });
    }
  }
});
