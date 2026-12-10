// Settings → Providers → Provider keys (spec/02 § Provider keys, spec/01 § Settings).
//
// The keys are shared settings: held on the server, sent to every host. A row
// states whether a key is set, with its last four characters — never the value
// — a host's own environment never shows. Every change is a server write and settles on
// its answer.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsFrame } from './helpers/settingsFrame.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProvidersPage } from '../routes/settings/ProvidersPage.js';
import { ErrorToasts } from '../components/ErrorToasts.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { api, ApiError } from '../api/rest.js';
import { reportHost, clearHosts } from './presenceHelpers.js';
import { loadShared, resetShared, sharedState } from './sharedHelpers.js';
import { toastText } from './helpers/errorTitle.js';

function renderSection(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SettingsFrame initialEntries={['/settings/providers']}>
        <ProvidersPage />
        <ErrorToasts />
        <ConfirmModal />
      </SettingsFrame>
    </QueryClientProvider>,
  );
}

const KEYS = {
  providerKeys: [
    { id: 'gemini' as const, set: true, last4: 'WXYZ' },
    { id: 'openai' as const, set: false },
    { id: 'groq' as const, set: false },
  ],
};

describe('Settings → Providers → Provider keys', () => {
  beforeEach(() => {
    clearHosts();
    resetShared();
    useUiStore.getState().clearToasts();
    useUiStore.getState().resolveConfirm(false);
    usePresenceStore.getState().setConnection('connected');
    // The Secrets group on the same page reads /api/secrets; keep it quiet.
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ secrets: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says it is loading until the shared settings arrive', () => {
    renderSection();
    expect(screen.getByTestId('providers-keys-loading')).toBeInTheDocument();
  });

  it('lists every key with whether it is set and its last four, never the value', () => {
    loadShared({ secrets: KEYS });
    renderSection();
    expect(screen.getByTestId('provider-key-gemini-status')).toHaveTextContent('Set · ends WXYZ');
    expect(screen.getByTestId('provider-key-openai-status')).toHaveTextContent('Not set');
    expect(screen.getByTestId('provider-key-gemini-revoke')).toBeInTheDocument();
    expect(screen.queryByTestId('provider-key-openai-revoke')).toBeNull();
    expect(screen.getByTestId('provider-key-gemini-edit')).toHaveTextContent('Replace');
    expect(screen.getByTestId('provider-key-openai-edit')).toHaveTextContent('Add');
  });

  it('marks each key with a status dot and never names an environment variable', () => {
    loadShared({ secrets: KEYS });
    renderSection();
    const gemini = screen.getByTestId('provider-key-gemini');
    expect(gemini.querySelector('.set-dot:not(.off)')).not.toBeNull();
    expect(gemini).not.toHaveTextContent('GEMINI_API_KEY');
    const openai = screen.getByTestId('provider-key-openai');
    expect(openai.querySelector('.set-dot.off')).not.toBeNull();
    expect(screen.getByTestId('provider-key-openai-edit').className).toContain('primary');
    expect(screen.getByTestId('provider-key-gemini-edit').className).not.toContain('primary');
  });

  it('never names a host or an environment, and offers no adopt', () => {
    loadShared({ secrets: KEYS });
    reportHost('host-a', { hostName: 'hetzner' });
    usePresenceStore.getState().setHostOnline('host-a', true);
    renderSection();
    expect(screen.getByTestId('provider-key-groq-status')).toHaveTextContent('Not set');
    expect(screen.queryByTestId('provider-key-groq-adopt')).toBeNull();
  });

  it('Add sends the value in a password field and settles on the server’s answer', async () => {
    loadShared({ secrets: KEYS });
    const next = sharedState({
      version: 2,
      secrets: {
        providerKeys: [
          KEYS.providerKeys[0]!,
          { id: 'openai', set: true, last4: '0000' },
          KEYS.providerKeys[2]!,
        ],
      },
    });
    const set = vi.spyOn(api, 'setProviderKey').mockResolvedValue(next);
    renderSection();
    fireEvent.click(screen.getByTestId('provider-key-openai-edit'));
    const input = screen.getByTestId('provider-key-openai-input');
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.change(input, { target: { value: 'sk-fake-test-key-000000000000' } });
    fireEvent.click(screen.getByTestId('provider-key-openai-save'));
    await waitFor(() =>
      expect(set).toHaveBeenCalledWith('openai', 'sk-fake-test-key-000000000000'),
    );
    await waitFor(() => expect(screen.queryByTestId('provider-key-openai-input')).toBeNull());
    expect(screen.getByTestId('provider-key-openai-status')).toHaveTextContent('Set · ends 0000');
    expect(usePreferencesStore.getState().shared?.version).toBe(2);
  });

  it('shows what a checked key can power, and flags a key the provider refused', () => {
    loadShared({
      secrets: {
        providerKeys: [
          {
            id: 'gemini',
            set: true,
            last4: 'WXYZ',
            check: { status: 'ok', features: ['Gemini voice'], checkedAt: '2026-11-07T10:00:00Z' },
          },
          {
            id: 'elevenlabs',
            set: true,
            last4: '1111',
            check: {
              status: 'limited',
              features: ['Voice and speech'],
              missing: ['Account details'],
              checkedAt: '2026-11-07T10:00:00Z',
            },
          },
          {
            id: 'groq',
            set: true,
            last4: '2222',
            check: {
              status: 'rejected',
              features: [],
              message: 'The provider refused this key (HTTP 401)',
              checkedAt: '2026-11-07T10:00:00Z',
            },
          },
          { id: 'openai', set: true, last4: '3333' },
        ],
      },
    });
    renderSection();
    expect(screen.getByTestId('provider-key-gemini-check')).toHaveTextContent(
      'Working · Gemini voice',
    );
    expect(screen.getByTestId('provider-key-elevenlabs-check')).toHaveTextContent(
      'Works for Voice and speech; not Account details',
    );
    const refused = screen.getByTestId('provider-key-groq-check');
    expect(refused).toHaveTextContent('refused this key');
    expect(refused).toHaveClass('set-sub-error');
    expect(screen.queryByTestId('provider-key-openai-check')).toBeNull();
  });

  it('asks for a workspace when an organisation-level Anthropic key needs one, and saves it', async () => {
    const needs = {
      id: 'anthropic' as const,
      set: true,
      last4: '4QAA',
      check: {
        status: 'rejected' as const,
        features: [],
        needsWorkspace: true as const,
        message: 'This key belongs to your whole Anthropic organisation',
        checkedAt: '2026-12-04T10:00:00Z',
      },
    };
    loadShared({ secrets: { providerKeys: [needs] } });
    const next = sharedState({
      version: 2,
      secrets: {
        providerKeys: [
          {
            id: 'anthropic',
            set: true,
            last4: '4QAA',
            workspaceId: 'wrkspc_01ab',
            check: {
              status: 'ok',
              features: ['Claude voice models'],
              checkedAt: '2026-12-04T10:01:00Z',
            },
          },
        ],
      },
    });
    const save = vi.spyOn(api, 'setAnthropicWorkspace').mockResolvedValue(next);
    renderSection();
    expect(screen.getByTestId('provider-key-anthropic-workspace-edit')).toHaveTextContent(
      'Set workspace',
    );
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-edit'));
    fireEvent.change(screen.getByTestId('provider-key-anthropic-workspace-input'), {
      target: { value: ' wrkspc_01ab ' },
    });
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith('wrkspc_01ab'));
    await waitFor(() =>
      expect(screen.getByTestId('provider-key-anthropic-status')).toHaveTextContent(
        'Set · ends 4QAA · workspace wrkspc_01ab',
      ),
    );
    expect(screen.getByTestId('provider-key-anthropic-workspace-edit')).toHaveTextContent(
      'Change workspace',
    );
  });

  it("offers the organisation's workspaces to choose from when Anthropic lists them", async () => {
    loadShared({
      secrets: {
        providerKeys: [
          {
            id: 'anthropic',
            set: true,
            last4: '4QAA',
            check: {
              status: 'rejected',
              features: [],
              needsWorkspace: true,
              message: 'This key belongs to your whole Anthropic organisation',
              workspaces: [
                { id: 'wrkspc_01a', name: 'Default' },
                { id: 'wrkspc_01b', name: 'Voice' },
              ],
              checkedAt: '2026-12-04T10:00:00Z',
            },
          },
        ],
      },
    });
    const save = vi.spyOn(api, 'setAnthropicWorkspace').mockResolvedValue(sharedState());
    renderSection();
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-edit'));
    expect(screen.queryByTestId('provider-key-anthropic-workspace-input')).toBeNull();
    fireEvent.change(screen.getByTestId('provider-key-anthropic-workspace-select'), {
      target: { value: 'wrkspc_01b' },
    });
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith('wrkspc_01b'));
  });

  it('offers no workspace for a key that works without one', () => {
    loadShared({ secrets: KEYS });
    renderSection();
    expect(screen.queryByTestId('provider-key-gemini-workspace-edit')).toBeNull();
  });

  it('Cancel closes the field without sending anything', () => {
    loadShared({ secrets: KEYS });
    const set = vi.spyOn(api, 'setProviderKey');
    renderSection();
    fireEvent.click(screen.getByTestId('provider-key-openai-edit'));
    fireEvent.change(screen.getByTestId('provider-key-openai-input'), {
      target: { value: 'sk-fake-test-key-000000000000' },
    });
    fireEvent.click(screen.getByTestId('provider-key-openai-cancel'));
    expect(screen.queryByTestId('provider-key-openai-input')).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it('a refusal shows the server’s own sentence and keeps the field open', async () => {
    loadShared({ secrets: KEYS });
    vi.spyOn(api, 'setProviderKey').mockRejectedValue(
      new ApiError(400, 'invalid_value', {
        error: 'invalid_value',
        message: 'A key must be at least 16 characters with no whitespace',
      }),
    );
    renderSection();
    fireEvent.click(screen.getByTestId('provider-key-openai-edit'));
    fireEvent.change(screen.getByTestId('provider-key-openai-input'), {
      target: { value: 'short' },
    });
    fireEvent.click(screen.getByTestId('provider-key-openai-save'));
    await waitFor(() =>
      expect(
        useUiStore.getState().errors.some((e) => toastText(e).includes('at least 16 characters')),
      ).toBe(true),
    );
    expect(screen.getByTestId('provider-key-openai-input')).toBeInTheDocument();
  });

  it('Revoke asks first, and only then deletes', async () => {
    loadShared({ secrets: KEYS });
    const revoke = vi
      .spyOn(api, 'revokeProviderKey')
      .mockResolvedValue(sharedState({ version: 2 }));
    renderSection();
    fireEvent.click(screen.getByTestId('provider-key-gemini-revoke'));
    await waitFor(() => expect(useUiStore.getState().confirmDialog).not.toBeNull());
    expect(revoke).not.toHaveBeenCalled();
    useUiStore.getState().resolveConfirm(true);
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('gemini'));
  });

  it('is disabled while this surface has no link to the server', () => {
    loadShared({ secrets: KEYS });
    usePresenceStore.getState().setConnection('reconnecting');
    renderSection();
    expect(screen.getByTestId('provider-key-openai-edit')).toBeDisabled();
    expect(screen.getByTestId('provider-key-gemini-revoke')).toBeDisabled();
  });
});
