// Dictation and calls are experimental: the mic and call buttons only appear
// while Settings → Experimental features is on.
import { describe, it, expect, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from './renderWithRouter.js';
import { Composer } from '../components/Composer.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore, DEFAULT_PREFERENCES } from '../stores/preferencesStore.js';
import { reportAccount } from './presenceHelpers.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

describe('composer dictation and call buttons', () => {
  beforeEach(() => {
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
  });

  it('keep calls behind experimental features, but dictation is for everyone', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_PREFERENCES });
    render(<Composer chatId="c1" hostId="d1" onSend={() => {}} />);
    expect(screen.getByTestId('voice-note-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('call-btn')).toBeNull();
  });

  it('are shown once experimental features are on', () => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_PREFERENCES, ...EXPERIMENTAL_ON },
    });
    render(<Composer chatId="c1" hostId="d1" onSend={() => {}} />);
    expect(screen.getByTestId('voice-note-btn')).toBeInTheDocument();
    expect(screen.getByTestId('call-btn')).toBeInTheDocument();
  });
});
