// Settings → Voice calls → Who is speaking (spec/16 § Who is speaking): add a
// person, set what they may do, give them a voice from what a device heard, three
// levels of how sure to be with the exact cut-off under Advanced, and the recent
// voices with their scores.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, fireEvent } from '@testing-library/react';
import { voiceSimilarity, type VoiceProfile } from '@patch/wire';
import { usePresenceStore } from '../stores/presenceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import { setActiveWs } from '../api/ws.js';
import {
  makeFetch,
  preferencesServer,
  renderSettings,
  resetSettingsState,
} from './settingsHarness.js';

const axis = (i: number): number[] => Array.from({ length: 256 }, (_, j) => (j === i ? 1 : 0));

beforeEach(() => {
  resetSettingsState();
  usePresenceStore.getState().setHostOnline('d1', true);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setActiveWs(null);
});

function serve(recent: unknown[] = []) {
  const server = preferencesServer(() => ({ ...usePreferencesStore.getState().preferences }));
  vi.stubGlobal(
    'fetch',
    makeFetch({}, (url, init) => {
      if (url.includes('/api/voice/recent-voices')) {
        return new Response(JSON.stringify({ recent }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return server.handler(url, init);
    }),
  );
  return server;
}

function seed(voiceProfiles: VoiceProfile[], provider: 'gemini' | 'openai' = 'openai'): void {
  usePreferencesStore.setState((st) => ({
    preferences: {
      ...st.preferences,
      voiceProfiles,
      voiceAgent: { ...st.preferences.voiceAgent, provider },
    },
    loaded: true,
  }));
}

/** Settings → Voice calls with Who is speaking opened into its own card. */
async function openSpeakers(): Promise<void> {
  renderSettings('/settings/voice');
  fireEvent.click(await screen.findByTestId('voice-more-speakers-open'));
  await screen.findByTestId('settings-voice-profiles');
}

const lastProfiles = (writes: Record<string, unknown>[]): VoiceProfile[] =>
  writes.filter((w) => 'voiceProfiles' in w).at(-1)!.voiceProfiles as VoiceProfile[];

describe('Settings → Voice calls → Who is speaking', () => {
  it('adds the first person as the owner, the next as household', async () => {
    seed([]);
    const server = serve();
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-profile-add-open'));
    const input = await screen.findByTestId('voice-profile-new-name');
    fireEvent.change(input, { target: { value: 'Tom' } });
    fireEvent.click(screen.getByTestId('voice-profile-add'));
    await waitFor(() => expect(lastProfiles(server.writes)).toHaveLength(1));
    expect(lastProfiles(server.writes)[0]).toMatchObject({
      name: 'Tom',
      access: 'owner',
      samples: 0,
    });
    fireEvent.click(await screen.findByTestId('voice-profile-add-open'));
    fireEvent.change(screen.getByTestId('voice-profile-new-name'), {
      target: { value: 'Eleanor' },
    });
    fireEvent.click(screen.getByTestId('voice-profile-add'));
    await waitFor(() => expect(lastProfiles(server.writes)).toHaveLength(2));
    expect(lastProfiles(server.writes)[1]).toMatchObject({ name: 'Eleanor', access: 'household' });
  });

  it('changes what someone may do, and what the voice is told about them', async () => {
    seed([{ id: 'p1', name: 'Eleanor', access: 'household', prompt: '', samples: 0 }]);
    const server = serve();
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-profile-p1-access-guest'));
    await waitFor(() => expect(lastProfiles(server.writes)[0]!.access).toBe('guest'));
    fireEvent.click(screen.getByTestId('voice-profile-p1-voice-toggle'));
    // Default shows the guest default now that she is a guest; Custom saves her own prompt.
    expect(screen.getByTestId('prompt-voice-profile-p1-prompt-shown').textContent).toBe(
      'You are speaking with a guest.',
    );
    fireEvent.click(screen.getByTestId('prompt-voice-profile-p1-prompt-mode-custom'));
    fireEvent.change(screen.getByTestId('prompt-voice-profile-p1-prompt-text'), {
      target: { value: 'Keep it simple.' },
    });
    fireEvent.click(screen.getByTestId('prompt-voice-profile-p1-prompt-save'));
    await waitFor(() => expect(lastProfiles(server.writes)[0]!.prompt).toBe('Keep it simple.'));
  });

  it('edits the guest prompt', async () => {
    seed([]);
    const server = serve();
    renderSettings('/settings/voice');
    fireEvent.click(await screen.findByTestId('voice-instructions-section-toggle'));
    fireEvent.click(await screen.findByTestId('prompt-voice-guest-mode-custom'));
    fireEvent.change(screen.getByTestId('prompt-voice-guest-text'), {
      target: { value: 'A visitor.' },
    });
    fireEvent.click(screen.getByTestId('prompt-voice-guest-save'));
    await waitFor(() =>
      expect(server.writes.some((w) => JSON.stringify(w).includes('A visitor.'))).toBe(true),
    );
  });

  it('gives someone a voice from what a device heard', async () => {
    seed([{ id: 'p1', name: 'Tom', access: 'owner', prompt: '', samples: 0 }]);
    const server = serve([
      {
        id: 'v1',
        at: Date.now() - 120_000,
        text: 'what is the time',
        seconds: 2.1,
        voiceprint: axis(4),
        score: 0.2,
      },
    ]);
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-profile-p1-voice-toggle'));
    fireEvent.click(await screen.findByTestId('voice-profile-p1-pick'));
    expect(await screen.findByText('"what is the time"')).toBeTruthy();
    fireEvent.click(screen.getByTestId('voice-recent-v1-use'));
    await waitFor(() => expect(lastProfiles(server.writes)[0]!.samples).toBe(1));
    expect(voiceSimilarity(lastProfiles(server.writes)[0]!.voiceprint!, axis(4))).toBeCloseTo(1, 4);
    expect(await screen.findByText('Added')).toBeTruthy();
  });

  it('says it does not apply on an engine that does not tell voices apart', async () => {
    seed(
      [{ id: 'p1', name: 'Tom', access: 'owner', prompt: '', samples: 1, voiceprint: axis(0) }],
      'gemini',
    );
    serve();
    await openSpeakers();
    expect(await screen.findByTestId('voice-match-unused')).toHaveTextContent(
      'Match when at least' + 'Not used with Gemini',
    );
    expect(screen.queryByTestId('voice-match-level')).toBeNull();
  });

  it('says the same when calls are with the chat’s agent', async () => {
    seed([]);
    usePreferencesStore.setState((st) => ({
      preferences: { ...st.preferences, callMode: 'direct' },
    }));
    serve();
    await openSpeakers();
    expect(await screen.findByTestId('voice-match-unused')).toHaveTextContent(
      'Not used with the chat’s agent',
    );
  });

  it('shows each recent voice with when, who it matched and how close', async () => {
    seed([
      { id: 'p1', name: 'Jo', access: 'household', prompt: '', samples: 1, voiceprint: axis(0) },
    ]);
    serve([
      {
        id: 'v1',
        at: Date.now() - 120_000,
        text: 'hi',
        seconds: 1,
        voiceprint: axis(0),
        matchedProfileId: 'p1',
        score: 0.82,
      },
      {
        id: 'v2',
        at: Date.now() - 3_600_000,
        text: 'hm',
        seconds: 1,
        voiceprint: axis(5),
        score: 0.61,
      },
    ]);
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-recent-section-toggle'));
    expect(await screen.findByTestId('voice-recent-v1')).toHaveTextContent('Jo');
    expect(screen.getByTestId('voice-recent-v1-score')).toHaveTextContent('82%');
    expect(screen.getByTestId('voice-recent-v1-score')).toHaveClass('ok');
    expect(screen.getByTestId('voice-recent-v2')).toHaveTextContent('No match');
    expect(screen.getByTestId('voice-recent-v2-score')).toHaveTextContent('61%');
    expect(screen.getByTestId('voice-recent-v2-score')).not.toHaveClass('ok');
  });
});

describe('Settings → Voice calls → how sure to be', () => {
  it('writes the chosen strictness as the match threshold', async () => {
    seed([{ id: 'p1', name: 'Tom', access: 'owner', prompt: '', samples: 0 }]);
    const server = serve();
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-match-level-strict'));
    await waitFor(() =>
      expect(server.writes.find((w) => 'voiceMatchThreshold' in w)).toEqual({
        voiceMatchThreshold: 0.85,
      }),
    );
  });

  it('three levels, and the exact cut-off under Advanced', async () => {
    seed([{ id: 'p1', name: 'Tom', access: 'owner', prompt: '', samples: 0 }]);
    const server = serve();
    await openSpeakers();
    const pills = await screen.findByTestId('voice-match-level');
    expect([...pills.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Relaxed',
      'Normal',
      'Strict',
    ]);
    expect(screen.queryByTestId('voice-match-cutoff')).toBeNull();
    expect(screen.getByTestId('voice-match-advanced-summary')).toHaveTextContent('75% similar');
    fireEvent.click(screen.getByTestId('voice-match-advanced-toggle'));
    const input = screen.getByTestId('voice-match-cutoff') as HTMLInputElement;
    expect(input.value).toBe('75');
    fireEvent.change(input, { target: { value: '80' } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(server.writes.find((w) => 'voiceMatchThreshold' in w)).toEqual({
        voiceMatchThreshold: 0.8,
      }),
    );
  });

  it('puts back a cut-off outside 50% to 99% rather than writing it', async () => {
    seed([{ id: 'p1', name: 'Tom', access: 'owner', prompt: '', samples: 0 }]);
    const server = serve();
    await openSpeakers();
    fireEvent.click(await screen.findByTestId('voice-match-advanced-toggle'));
    const input = screen.getByTestId('voice-match-cutoff') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '120' } });
    fireEvent.blur(input);
    expect(input.value).toBe('75');
    expect(server.writes.find((w) => 'voiceMatchThreshold' in w)).toBeUndefined();
  });
});
