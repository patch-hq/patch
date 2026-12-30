// The model for chats an agent starts is picked on the Settings → Agent page
// and written to the account.

import { requirePreferences } from '@patch/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { reportHost } from './presenceHelpers.js';
import {
  json,
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

describe('default model for agent-started chats on the Settings Agent page', () => {
  beforeEach(() => resetSettingsState());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is picked here and written to the account as spawnDefaultModel', async () => {
    const server = preferencesServer(() => ({ ...requirePreferences() }));
    vi.stubGlobal(
      'fetch',
      makeFetch({}, (u, init) =>
        u.includes('/api/models')
          ? json({
              models: [
                { id: 'claude-opus-5', label: 'Opus 5' },
                { id: 'claude-sonnet-5', label: 'Sonnet 5' },
              ],
            })
          : server.handler(u, init),
      ),
    );
    reportHost('d1', { hostName: 'mac' });
    renderSettings('/settings/agent');
    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: 'Sonnet 5' })).toHaveLength(2),
    );
    fireEvent.change(screen.getByTestId('spawn-default-model'), {
      target: { value: 'claude-sonnet-5' },
    });
    await waitFor(() => expect(server.writes).toEqual([{ spawnDefaultModel: 'claude-sonnet-5' }]));
  });
});
