import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Sidebar } from '../components/Sidebar.js';
import { useChatStore, usePresenceStore } from '@patch/client';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useUiStore } from '../stores/uiStore.js';

describe('the sidebar brand row', () => {
  beforeEach(() => {
    useChatStore.getState()._reset();
    usePresenceStore.getState().setConnection('connected');
    useVoiceStore.setState({ activeDevices: {} });
    useUiStore.setState({ errors: [] });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('still reports the connection state on the dot', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    render(
      <MemoryRouter>
        <Sidebar />
      </MemoryRouter>,
    );
    const dot = screen.getByTestId('conn-dot');
    expect(dot.className).toContain('offline');
    expect(dot.getAttribute('aria-label')).toBe('connection: reconnecting');
  });
});
