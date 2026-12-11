// Settings → Connected services (spec/02 § Provider keys, spec/01 § Settings).
//
// The keys are shared settings: held on the server, sent to every host. A row
// has one status line and never shows the value. Every change is a server
// write and settles on its answer.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SettingsFrame } from './helpers/settingsFrame.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServicesPage } from '../routes/settings/ServicesPage.js';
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
      <SettingsFrame initialEntries={['/settings/services']}>
        <ServicesPage />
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

describe('Settings → Connected services', () => {
  beforeEach(() => {
    clearHosts();
    resetShared();
    useUiStore.getState().clearToasts();
    useUiStore.getState().resolveConfirm(false);
    usePresenceStore.getState().setConnection('connected');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says it is loading until the shared settings arrive', () => {
    renderSection();
    expect(screen.getByTestId('providers-keys-loading')).toBeInTheDocument();
  });

  it('lists every key with one status line and no part of the value', () => {
    loadShared({ secrets: KEYS });
    renderSection();
    expect(screen.getByTestId('provider-key-gemini-status')).toHaveTextContent('Checking…');
    expect(screen.getByTestId('provider-key-gemini')).not.toHaveTextContent('WXYZ');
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
    expect(gemini.querySelector('.set-dot.neutral')).not.toBeNull(); // set, not yet checked
    expect(gemini).not.toHaveTextContent('GEMINI_API_KEY');
    const openai = screen.getByTestId('provider-key-openai');
    expect(openai.querySelector('.set-dot.neutral')).not.toBeNull();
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
    expect(screen.getByTestId('provider-key-openai-status')).toHaveTextContent('Checking…');
    expect(usePreferencesStore.getState().shared?.version).toBe(2);
  });

  it('says in one line what the check found, and flags a key that needs attention', () => {
    const at = '2026-11-07T10:00:00Z';
    loadShared({
      secrets: {
        providerKeys: [
          { id: 'gemini', set: true, last4: 'WXYZ', check: { status: 'ok', checkedAt: at } },
          { id: 'elevenlabs', set: true, check: { status: 'limited', checkedAt: at } },
          { id: 'groq', set: true, check: { status: 'rejected', checkedAt: at } },
          { id: 'deepgram', set: true, check: { status: 'unreachable', checkedAt: at } },
          { id: 'openai', set: true },
        ],
      },
    });
    renderSection();
    const line = (id: string) => screen.getByTestId(`provider-key-${id}-status`);
    expect(line('gemini')).toHaveTextContent('Working');
    expect(line('gemini')).not.toHaveClass('set-sub-error');
    expect(line('elevenlabs')).toHaveTextContent(
      'Missing permissions. Make a new key with all permissions on.',
    );
    expect(line('groq')).toHaveTextContent('Key refused. Replace it.');
    expect(line('groq')).toHaveClass('set-sub-error');
    expect(line('deepgram')).toHaveTextContent("Couldn't check the key. Try again later.");
    expect(line('openai')).toHaveTextContent('Checking…');
    const dot = (id: string) => screen.getByTestId(`provider-key-${id}`).querySelector('.set-dot');
    expect(dot('gemini')).toHaveClass('ok');
    for (const id of ['elevenlabs', 'groq', 'deepgram']) expect(dot(id)).toHaveClass('problem');
    expect(dot('openai')).toHaveClass('neutral');
  });

  it('asks for a workspace when an organisation-level Anthropic key needs one, and saves it', async () => {
    const needs = {
      id: 'anthropic' as const,
      set: true,
      last4: '4QAA',
      check: {
        status: 'rejected' as const,
        needsWorkspace: true as const,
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
            check: { status: 'ok', checkedAt: '2026-12-04T10:01:00Z' },
          },
        ],
      },
    });
    const save = vi.spyOn(api, 'setAnthropicWorkspace').mockResolvedValue(next);
    renderSection();
    expect(screen.getByTestId('provider-key-anthropic-status')).toHaveTextContent(
      'This key needs a workspace. Add its ID.',
    );
    expect(screen.getByTestId('provider-key-anthropic-workspace-edit')).toHaveTextContent(
      'Set workspace',
    );
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-edit'));
    const input = screen.getByTestId('provider-key-anthropic-workspace-input');
    expect(input).toHaveAttribute('placeholder', 'wrkspc_…');
    fireEvent.change(input, { target: { value: ' wrkspc_01ab ' } });
    fireEvent.click(screen.getByTestId('provider-key-anthropic-workspace-save'));
    await waitFor(() => expect(save).toHaveBeenCalledWith('wrkspc_01ab'));
    await waitFor(() =>
      expect(screen.getByTestId('provider-key-anthropic-status')).toHaveTextContent('Working'),
    );
    expect(screen.getByTestId('provider-key-anthropic-workspace-edit')).toHaveTextContent(
      'Change workspace',
    );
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
