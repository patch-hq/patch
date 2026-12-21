// spec/14 § Copy — the reach switch's names are terms of art, so each mode says what it does on hover.

import { usePreferencesStore } from '@patch/client';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReachSwitch } from '../components/ReachSwitch.js';

describe('ReachSwitch tooltip', () => {
  it.each([
    ['notify', 'Alerts and rings only'],
    ['auto-notify', 'Speaks interrupts aloud'],
  ] as const)('explains %s on hover', (reach, tip) => {
    usePreferencesStore.setState({
      loaded: true,
      preferences: { ...usePreferencesStore.getState().preferences, reach },
    });
    render(<ReachSwitch />);
    expect(screen.getByTestId('reach-switch').getAttribute('title')).toBe(tip);
  });
});
