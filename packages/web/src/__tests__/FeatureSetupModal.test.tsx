import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { api } from '../api/rest.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { setActiveWs } from '../api/ws.js';
import { openFeatureSetup } from '../lib/featureSetup.js';
import { useFeatureSetupStore } from '../stores/featureSetupStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { FeatureSetupModal } from '../components/FeatureSetupModal.js';

const sendToHost = vi.fn();
const setProviderKey = vi.spyOn(api, 'setProviderKey');
const update = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  setProviderKey.mockResolvedValue({} as never);
  update.mockResolvedValue(undefined);
  usePreferencesStore.setState({ update } as never);
  useFeatureSetupStore.getState().close();
  window.localStorage.setItem(
    'patch.credential.v1',
    `h.${btoa(JSON.stringify({ surface_id: 's1', surface_kind: 'web' }))}.s`,
  );
  setActiveWs({ send: sendToHost } as never);
  usePresenceStore.setState({
    connection: 'connected',
    hosts: {
      h1: {
        hostId: 'h1',
        online: true,
        host: {
          hostName: 'Studio',
          components: [
            { id: 'whisper', label: 'Whisper', bytes: 1_500_000_000, state: 'not-installed' },
            { id: 'kokoro', label: 'Kokoro', bytes: 340_000_000, state: 'not-installed' },
          ],
        },
      },
    } as never,
  });
});

describe('first-use setup window', () => {
  it('dictation lists the real engines with their cost', () => {
    render(<FeatureSetupModal />);
    expect(screen.queryByTestId('feature-setup')).toBeNull();
    openFeatureSetup('dictation');
    return waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Set up dictation' })).toBeInTheDocument();
      expect(screen.getByTestId('feature-setup-whisper')).toHaveTextContent('Whisper on Studio');
      expect(screen.getByTestId('feature-setup-whisper')).toHaveTextContent('1.5 GB');
      expect(screen.getByTestId('feature-setup-deepgram')).toHaveTextContent('Deepgram API key');
      expect(screen.getByTestId('feature-setup-elevenlabs')).toHaveTextContent('ElevenLabs Scribe');
      expect(screen.getByTestId('feature-setup-groq')).toHaveTextContent('Groq');
      expect(screen.getByTestId('feature-setup-groq')).toHaveTextContent(
        'Online. Needs a Groq API key.',
      );
      expect(screen.queryByTestId('feature-setup-local')).toBeNull();
    });
  });

  it('starting a host download closes the window and asks the host to install', async () => {
    render(<FeatureSetupModal />);
    openFeatureSetup('dictation');
    fireEvent.click(await screen.findByTestId('feature-setup-whisper'));
    fireEvent.click(screen.getByTestId('feature-setup-start'));
    await waitFor(() => expect(screen.queryByTestId('feature-setup')).toBeNull());
    expect(sendToHost).toHaveBeenCalledWith({
      type: 'host.component_install',
      hostId: 'h1',
      componentId: 'whisper',
    });
    expect(update).toHaveBeenCalledWith({
      deviceDictation: expect.objectContaining({ s1: 'whisper' }),
    });
  });

  it('a key engine needs the key before it can start, then saves it and picks the engine', async () => {
    render(<FeatureSetupModal />);
    openFeatureSetup('dictation');
    fireEvent.click(await screen.findByTestId('feature-setup-deepgram'));
    const start = screen.getByTestId('feature-setup-start');
    expect(start).toBeDisabled();
    fireEvent.change(screen.getByTestId('feature-setup-key'), { target: { value: ' dg-key ' } });
    fireEvent.click(start);
    await waitFor(() => expect(screen.queryByTestId('feature-setup')).toBeNull());
    expect(setProviderKey).toHaveBeenCalledWith('deepgram', 'dg-key');
    expect(update).toHaveBeenCalledWith({
      deviceDictation: expect.objectContaining({ s1: 'deepgram' }),
    });
  });

  it("Groq saves its key like Deepgram and becomes this device's engine", async () => {
    render(<FeatureSetupModal />);
    openFeatureSetup('dictation');
    fireEvent.click(await screen.findByTestId('feature-setup-groq'));
    const start = screen.getByTestId('feature-setup-start');
    expect(start).toBeDisabled();
    fireEvent.change(screen.getByTestId('feature-setup-key'), { target: { value: ' gq-key ' } });
    fireEvent.click(start);
    await waitFor(() => expect(screen.queryByTestId('feature-setup')).toBeNull());
    expect(setProviderKey).toHaveBeenCalledWith('groq', 'gq-key');
    expect(update).toHaveBeenCalledWith({
      deviceDictation: expect.objectContaining({ s1: 'groq' }),
    });
  });

  it('Later closes without doing anything', async () => {
    render(<FeatureSetupModal />);
    openFeatureSetup('readAloud');
    expect(await screen.findByRole('dialog', { name: 'Set up read aloud' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('feature-setup-later'));
    expect(screen.queryByTestId('feature-setup')).toBeNull();
    expect(sendToHost).not.toHaveBeenCalled();
  });

  it('read aloud offers the Kokoro voice on the host', async () => {
    render(<FeatureSetupModal />);
    openFeatureSetup('readAloud');
    expect(await screen.findByTestId('feature-setup-kokoro')).toHaveTextContent('340 MB');
    fireEvent.click(screen.getByTestId('feature-setup-start'));
    await waitFor(() => expect(sendToHost).toHaveBeenCalled());
  });
});
