// The voice picker (spec/07 § Read aloud): opened only by turning Read aloud on or pressing
// Change on its Settings page; Cancel changes nothing; saving turns the feature on.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import { api, usePresenceStore, usePreferencesStore, type HostPresence } from '@patch/client';
import { VoicePickerModal } from '../components/VoicePickerModal.js';
import { useUiStore } from '../stores/uiStore.js';
import { useVoicePickerStore } from '../stores/voicePickerStore.js';
import { SettingsPageFrame } from './helpers/settingsFrame.js';
import { fakeWs, resetSettingsState } from './settingsHarness.js';

const host = (hostId: string, state = 'not-installed', kokoro = false): HostPresence =>
  ({
    hostId,
    online: true,
    host: {
      hostId,
      hostName: hostId,
      voiceLocal: { whisper: false, parakeet: false, kokoro },
      components: [{ id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state }],
      ttsVoices: {
        kokoro: {
          voices: [
            { id: 'v1', name: 'One' },
            { id: 'v2', name: 'Two' },
          ],
        },
      },
    },
  }) as unknown as HostPresence;

let update: ReturnType<typeof vi.fn>;

function seed(hosts: HostPresence[]): void {
  usePresenceStore.setState({ hosts: Object.fromEntries(hosts.map((h) => [h.hostId, h])) });
}

const renderPage = (page: string): void => {
  render(
    <>
      <SettingsPageFrame pageId={page} />
      <VoicePickerModal />
    </>,
  );
};

beforeEach(() => {
  resetSettingsState();
  useVoicePickerStore.getState().close();
  update = vi.fn(async () => undefined);
  usePreferencesStore.setState({
    preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: false },
    update: update as never,
    apply: vi.fn(),
  });
});
afterEach(() => {
  useVoicePickerStore.getState().close();
  vi.restoreAllMocks();
});

describe('turning Read aloud on', () => {
  it('opens the picker without saving, and Cancel leaves it off', async () => {
    seed([host('a')]);
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    expect(await screen.findByRole('dialog', { name: 'Choose a voice' })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('voice-picker-cancel'));
    expect(screen.queryByTestId('voice-picker')).toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByTestId('experimental-readaloud')).not.toBeChecked();
  });

  it('turning it off saves directly and opens nothing', async () => {
    seed([host('a')]);
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: true },
    });
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ experimentalReadAloud: false }));
    expect(screen.queryByTestId('voice-picker')).toBeNull();
  });

  it('saving an installed voice turns Read aloud on with that voice', async () => {
    seed([host('a', 'installed', true)]);
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    fireEvent.change(await screen.findByTestId('voice-picker-voice'), { target: { value: 'v2' } });
    fireEvent.click(screen.getByTestId('voice-picker-save'));
    expect(screen.getByTestId('voice-picker-save')).toHaveTextContent('Use this voice');
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        ttsBackend: 'kokoro',
        kokoroVoice: 'v2',
        experimentalReadAloud: true,
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('voice-picker')).toBeNull());
  });

  it('a download is sent to the computer chosen', async () => {
    seed([host('a'), host('b')]);
    const { sent } = fakeWs();
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    expect(screen.getByTestId('voice-picker-save')).toHaveTextContent('Download');
    fireEvent.change(screen.getByTestId('voice-picker-target'), { target: { value: 'b' } });
    fireEvent.click(screen.getByTestId('voice-picker-save'));
    await waitFor(() =>
      expect(sent).toEqual([
        { type: 'host.component_install', hostId: 'b', componentId: 'kokoro' },
      ]),
    );
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ experimentalReadAloud: true })),
    );
  });

  it('a download with no computer online cannot be started', async () => {
    seed([]);
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    expect(screen.getByTestId('voice-picker-save')).toBeDisabled();
  });

  it('a key engine takes its key first, and stays open to choose its voice', async () => {
    seed([host('a', 'installed', true)]);
    const setKey = vi.spyOn(api, 'setProviderKey').mockResolvedValue({} as never);
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    fireEvent.click(screen.getByTestId('voice-picker-elevenlabs').querySelector('input')!);
    const save = screen.getByTestId('voice-picker-save');
    expect(save).toHaveTextContent('Save key');
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId('voice-picker-key'), { target: { value: ' sk-test ' } });
    fireEvent.click(save);
    await waitFor(() => expect(setKey).toHaveBeenCalledWith('elevenlabs', 'sk-test'));
    await waitFor(() => expect(screen.getByTestId('voice-picker-key')).toHaveValue(''));
    expect(screen.getByTestId('voice-picker')).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it('a refused save keeps the window open and says so', async () => {
    seed([host('a', 'installed', true)]);
    update.mockRejectedValue(new Error('refused'));
    renderPage('experimental');
    fireEvent.click(await screen.findByTestId('experimental-readaloud'));
    fireEvent.click(screen.getByTestId('voice-picker-save'));
    await waitFor(() => expect(useUiStore.getState().errors).toHaveLength(1));
    expect(screen.getByTestId('voice-picker')).toBeInTheDocument();
  });
});

describe('the Read aloud page', () => {
  it('shows the current voice and Change opens the picker', async () => {
    seed([host('a', 'installed', true)]);
    usePreferencesStore.setState({
      preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalReadAloud: true, kokoroVoice: 'v2' },
    });
    renderPage('read-aloud');
    expect(await screen.findByTestId('read-aloud-voice-row')).toHaveTextContent('Two');
    expect(screen.getByTestId('read-aloud-voice-row')).toHaveTextContent('Kokoro');
    fireEvent.click(screen.getByTestId('read-aloud-voice-change'));
    expect(await screen.findByTestId('voice-picker')).toBeInTheDocument();
  });
});
