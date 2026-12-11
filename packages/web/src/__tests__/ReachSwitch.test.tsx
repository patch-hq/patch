// spec/14 § Copy — the reach switch's names are terms of art, so each mode says what it does on hover.

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReachSwitch } from '../components/ReachSwitch.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';

describe('ReachSwitch tooltip', () => {
  it.each([
    ['notify', 'Patch notifies you and rings; it never speaks unprompted'],
    ['auto-notify', 'Patch may also speak interrupts aloud without being accepted'],
  ] as const)('explains %s on hover', (reach, tip) => {
    usePreferencesStore.setState({
      loaded: true,
      preferences: { ...usePreferencesStore.getState().preferences, reach },
    });
    render(<ReachSwitch />);
    expect(screen.getByTestId('reach-switch').getAttribute('title')).toBe(tip);
  });
});
