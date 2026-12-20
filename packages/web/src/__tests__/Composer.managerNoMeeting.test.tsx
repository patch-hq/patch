// The Manager coordinates other chats; it has no Meeting button.
import { usePresenceStore, usePreferencesStore } from '@patch/client';
import { describe, it, expect, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { render } from './renderWithRouter.js';
import { SPECIAL_THREAD_IDS, DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { Composer } from '../components/Composer.js';
import { reportAccount } from './presenceHelpers.js';
import { EXPERIMENTAL_ON } from './experimentalOn.js';

describe('composer meeting button', () => {
  beforeEach(() => {
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, ...EXPERIMENTAL_ON },
    });
    usePresenceStore.getState().setConnection('connected');
    usePresenceStore.getState().setHostOnline('d1', true);
    reportAccount('d1', true);
  });

  it('is shown in an ordinary chat', () => {
    render(<Composer chatId="c1" hostId="d1" onSend={() => {}} />);
    expect(screen.getByTestId('meeting-btn')).toBeInTheDocument();
  });

  it('is hidden while experimental features are off', () => {
    usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
    render(<Composer chatId="c1" hostId="d1" onSend={() => {}} />);
    expect(screen.queryByTestId('meeting-btn')).toBeNull();
  });

  it('is absent in the Manager chat', () => {
    render(<Composer chatId={SPECIAL_THREAD_IDS.manager} hostId="d1" onSend={() => {}} />);
    expect(screen.queryByTestId('meeting-btn')).toBeNull();
  });
});
