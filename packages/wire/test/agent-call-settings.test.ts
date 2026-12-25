// Agents calling you and Pause when quiet for (spec/07 § Agent-initiated voice,
// § Pause): new shared settings an older server's snapshot does not carry.

import { describe, expect, it } from 'vitest';
import { DEFAULT_MIN_SPEECH_MS, DEFAULT_VAD_THRESHOLD } from '../src/silero-vad.js';
import { handsFreeSpeechSettings } from '../src/smart-turn.js';
import { AudioSessionStartEvent, HANDS_FREE_FOLLOW_UP_CHOICES } from '../src/audio.js';
import {
  DEFAULT_SHARED_SETTINGS,
  PAUSE_WHEN_QUIET_CHOICES,
  SharedSettings,
  SharedSettingsPatch,
} from '../src/index.js';

describe('agent call settings', () => {
  it('a snapshot from a server older than them still reads, with the defaults', () => {
    const {
      agentsCanCall: _a,
      agentCallAutoAnswer: _b,
      pauseWhenQuietMinutes: _c,
      ...older
    } = DEFAULT_SHARED_SETTINGS;
    const parsed = SharedSettings.parse(older);
    expect(parsed.agentsCanCall).toBe(true);
    expect(parsed.agentCallAutoAnswer).toBe(false);
    expect(parsed.pauseWhenQuietMinutes).toBe(0);
  });

  it('a write that does not name them leaves them alone', () => {
    expect(SharedSettingsPatch.parse({ addressWord: 'hey' })).toEqual({ addressWord: 'hey' });
  });

  it('Pause when quiet for is one of the offered choices', () => {
    expect(PAUSE_WHEN_QUIET_CHOICES).toEqual([0, 2, 5, 10, 30]);
    for (const m of PAUSE_WHEN_QUIET_CHOICES) {
      expect(SharedSettingsPatch.parse({ pauseWhenQuietMinutes: m })).toEqual({
        pauseWhenQuietMinutes: m,
      });
    }
    expect(SharedSettingsPatch.safeParse({ pauseWhenQuietMinutes: 7 }).success).toBe(false);
  });
});

describe('hands-free follow-up window', () => {
  it('a snapshot from a server older than it still reads, as off', () => {
    const { handsFreeFollowUpSeconds: _f, ...older } = DEFAULT_SHARED_SETTINGS;
    expect(SharedSettings.parse(older).handsFreeFollowUpSeconds).toBe(30);
  });

  it('a write round-trips each offered choice and refuses any other', () => {
    for (const n of HANDS_FREE_FOLLOW_UP_CHOICES) {
      const patch = SharedSettingsPatch.parse({ handsFreeFollowUpSeconds: n });
      expect(patch).toEqual({ handsFreeFollowUpSeconds: n });
      expect(SharedSettings.parse({ ...DEFAULT_SHARED_SETTINGS, ...patch })).toMatchObject(patch);
    }
    expect(SharedSettingsPatch.safeParse({ handsFreeFollowUpSeconds: 7 }).success).toBe(false);
    expect(SharedSettingsPatch.safeParse({ handsFreeFollowUpSeconds: -1 }).success).toBe(false);
  });

  it('a call start without it is valid (older clients), and with it carries it', () => {
    const start = {
      type: 'audio.session_start',
      sessionId: 's',
      accountId: 'a',
      surfaceId: 'x',
      surfaceKind: 'mobile',
      chatId: 'c',
      role: 'voice-call',
      token: 't',
      mode: 'hands-free',
    };
    expect(AudioSessionStartEvent.safeParse(start).success).toBe(true);
    expect(AudioSessionStartEvent.parse({ ...start, followUpSeconds: 30 }).followUpSeconds).toBe(
      30,
    );
    expect(AudioSessionStartEvent.safeParse({ ...start, followUpSeconds: 5 }).success).toBe(false);
  });

  it('carries the direct-call speech settings a hands-free gate uses', () => {
    const start = {
      type: 'audio.session_start' as const,
      sessionId: 's1',
      accountId: 'a1',
      surfaceId: 'x1',
      surfaceKind: 'web' as const,
      chatId: 'c1',
      role: 'voice-call' as const,
      token: 't',
      mode: 'hands-free' as const,
    };
    expect(handsFreeSpeechSettings({})).toEqual({
      turnComplete: 0.5,
      vadThreshold: DEFAULT_VAD_THRESHOLD,
      minSpeechMs: DEFAULT_MIN_SPEECH_MS,
    });
    const settings = handsFreeSpeechSettings({
      directCallTurnComplete: 0.7,
      directCallVadThreshold: 0.6,
      directCallMinSpeechMs: 400,
    });
    expect(AudioSessionStartEvent.parse({ ...start, ...settings })).toMatchObject({
      turnComplete: 0.7,
      vadThreshold: 0.6,
      minSpeechMs: 400,
    });
  });
});

describe('call mode', () => {
  it('accepts only proxy or direct', () => {
    for (const m of ['proxy', 'direct']) {
      expect(SharedSettingsPatch.parse({ callMode: m })).toEqual({ callMode: m });
    }
    expect(SharedSettingsPatch.safeParse({ callMode: 'hands-free' }).success).toBe(false);
  });
});
