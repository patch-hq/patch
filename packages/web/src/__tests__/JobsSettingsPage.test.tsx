// The job defaults (default model, account autonomy prompt) live on the
// Settings → Jobs page.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { reportHost } from './presenceHelpers.js';
import {
  json,
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

describe('job defaults on the Settings Jobs page', () => {
  beforeEach(() => resetSettingsState());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the account autonomy prompt is previewed on the Jobs page and edited in Prompts', async () => {
    const DEFAULT = "You are running autonomously, don't stop to ask the user questions";
    vi.stubGlobal('fetch', makeFetch());
    renderSettings('/settings/jobs');
    expect((await screen.findByTestId('prompt-job.autonomy-shown')).textContent).toBe(DEFAULT);
    expect(screen.getByTestId('prompt-job.autonomy-open').getAttribute('href')).toBe(
      '/app/settings/prompts?prompt=job.autonomy',
    );
  });

  it('the default model for jobs is picked on the Jobs page and written to the account', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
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
    renderSettings('/settings/jobs');
    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: 'Sonnet 5' })).toHaveLength(2),
    );
    fireEvent.change(screen.getByTestId('job-default-model'), {
      target: { value: 'claude-sonnet-5' },
    });
    await waitFor(() => expect(server.writes).toEqual([{ jobDefaultModel: 'claude-sonnet-5' }]));
  });

  it('the default model for agents is a separate setting written to the account', async () => {
    const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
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
    renderSettings('/settings/jobs');
    await waitFor(() =>
      expect(screen.getAllByRole('option', { name: 'Sonnet 5' })).toHaveLength(2),
    );
    fireEvent.change(screen.getByTestId('agent-default-model'), {
      target: { value: 'claude-sonnet-5' },
    });
    await waitFor(() => expect(server.writes).toEqual([{ agentDefaultModel: 'claude-sonnet-5' }]));
  });
});
