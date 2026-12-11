// Settings → Provider settings: a provider's own settings (spec/10 § Provider settings) and
// Claude Code's settings.json, one text for the account (spec/02 § Provider settings).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  ClaudeSettingsEditor,
  ProviderOwnSettings,
} from '../routes/settings/ProviderSettingsPage.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import * as write from '../routes/settings/sharedWrite.js';

const ROW = 'provider-setting-claude-cleanupPeriodDays';

function load(chosen?: number, claudeSettingsJson = ''): void {
  const prefs = usePreferencesStore.getState().preferences;
  usePreferencesStore.setState({
    loaded: true,
    preferences: {
      ...prefs,
      claudeSettingsJson,
      providerSettings: chosen === undefined ? {} : { claude: { cleanupPeriodDays: chosen } },
    },
  });
}

function show(): void {
  render(
    <MemoryRouter>
      <ProviderOwnSettings />
    </MemoryRouter>,
  );
}

describe("Settings → Providers → a provider's own settings", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows Claude Code's own default when nothing is chosen and the account's settings do not set one", () => {
    load();
    show();
    expect((screen.getByTestId(`${ROW}-input`) as HTMLInputElement).value).toBe('30');
    expect(screen.getByTestId(ROW).textContent).toContain("Claude's own default");
  });

  it("shows what the account's Claude Code settings hold rather than the default", () => {
    load(undefined, '{"cleanupPeriodDays": 365}');
    show();
    expect((screen.getByTestId(`${ROW}-input`) as HTMLInputElement).value).toBe('365');
    expect(screen.getByTestId(ROW).textContent).toContain('Claude Code settings below');
  });

  it('shows the chosen value over the settings text', () => {
    load(14, '{"cleanupPeriodDays": 365}');
    show();
    expect((screen.getByTestId(`${ROW}-input`) as HTMLInputElement).value).toBe('14');
  });

  it('writes a whole number on commit, nothing on a partial keystroke or an unchanged value', () => {
    const spy = vi.spyOn(write, 'patchShared').mockResolvedValue(true);
    load();
    show();
    const input = screen.getByTestId(`${ROW}-input`) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: '30' } });
    fireEvent.blur(input);
    expect(spy).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '90' } });
    fireEvent.blur(input);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('delete sessions after', {
      providerSettings: { claude: { cleanupPeriodDays: 90 } },
    });
  });

  it("shows Codex's prompt-history settings at Codex's own defaults, and a switch writes 0 or 1", () => {
    load();
    const patch = vi.spyOn(write, 'patchShared').mockResolvedValue(true);
    show();
    const keep = screen.getByTestId(
      'provider-setting-codex-history.persistence-input',
    ) as HTMLInputElement;
    expect(keep.checked).toBe(true);
    expect(screen.getByTestId('provider-settings-note-codex').textContent).toMatch(
      /no setting to delete old sessions/,
    );
    const size = screen.getByTestId(
      'provider-setting-codex-history.max_bytes-input',
    ) as HTMLInputElement;
    expect(size.value).toBe('');
    expect(size.placeholder).toBe('No limit');
    fireEvent.click(keep);
    expect(patch).toHaveBeenCalledWith('keep prompt history', {
      providerSettings: { codex: { 'history.persistence': 0 } },
    });
  });

  it("shows Gemini CLI's own session retention under its agent, and saves a number of days", () => {
    load();
    const patch = vi.spyOn(write, 'patchShared').mockResolvedValue(true);
    show();
    expect(screen.getByTestId('provider-settings-acp:gemini').textContent).toContain(
      'Gemini settings',
    );
    const age = screen.getByTestId(
      'provider-setting-acp:gemini-general.sessionRetention.maxAge-input',
    ) as HTMLInputElement;
    expect(age.value).toBe('30');
    fireEvent.change(age, { target: { value: '7' } });
    fireEvent.blur(age);
    expect(patch).toHaveBeenCalledWith('delete sessions after', {
      providerSettings: { 'acp:gemini': { 'general.sessionRetention.maxAge': 7 } },
    });
  });

  it('shows no group for an ACP agent that declares no settings of its own', () => {
    const prefs = usePreferencesStore.getState().preferences;
    usePreferencesStore.setState({
      loaded: true,
      preferences: {
        ...prefs,
        providerSettings: {},
        acpAgents: [{ id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: ['--acp'] }],
      },
    });
    show();
    expect(screen.queryByTestId('provider-settings-acp:gemini')).toBeNull();
  });
});

describe('Settings → Provider settings → Claude Code settings.json', () => {
  const ID = 'claude-settings';
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  function edit(text = '{"model":"opus"}'): void {
    load(undefined, text);
    render(<ClaudeSettingsEditor />);
    fireEvent.click(screen.getByTestId(`${ID}-edit`));
  }

  it('says whether the account customises it, and offers no per-host or keep/discard controls', () => {
    load(undefined, '{"model":"opus"}');
    render(<ClaudeSettingsEditor />);
    expect(screen.getByTestId(ID)).toHaveTextContent('Customised');
    expect(screen.queryByText('Discard')).toBeNull();
    cleanup();
    load();
    render(<ClaudeSettingsEditor />);
    expect(screen.getByTestId(ID)).toHaveTextContent('Using defaults');
  });

  it('opens with the account text and sends an edit to the server as a shared setting', async () => {
    const patch = vi.spyOn(write, 'patchShared').mockResolvedValue(true);
    edit();
    const box = screen.getByTestId(`${ID}-json`) as HTMLTextAreaElement;
    expect(box.value).toBe('{"model":"opus"}');
    expect(screen.getByTestId(`${ID}-save`)).toBeDisabled();
    fireEvent.change(box, { target: { value: '{"model":"haiku"}' } });
    fireEvent.click(screen.getByTestId(`${ID}-save`));
    expect(patch).toHaveBeenCalledWith('Claude Code settings', {
      claudeSettingsJson: '{"model":"haiku"}',
    });
    await waitFor(() => expect(screen.queryByTestId(`${ID}-json`)).toBeNull());
  });

  it('stays open with the text when the server refuses it', async () => {
    const patch = vi.spyOn(write, 'patchShared').mockResolvedValue(false);
    edit();
    fireEvent.change(screen.getByTestId(`${ID}-json`), { target: { value: '[1]' } });
    fireEvent.click(screen.getByTestId(`${ID}-save`));
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect((screen.getByTestId(`${ID}-json`) as HTMLTextAreaElement).value).toBe('[1]');
  });

  it('Cancel closes without sending', () => {
    const patch = vi.spyOn(write, 'patchShared').mockResolvedValue(true);
    edit('{}');
    fireEvent.change(screen.getByTestId(`${ID}-json`), { target: { value: '{"a":1}' } });
    fireEvent.click(screen.getByTestId(`${ID}-cancel`));
    expect(screen.queryByTestId(`${ID}-json`)).toBeNull();
    expect(patch).not.toHaveBeenCalled();
  });
});
