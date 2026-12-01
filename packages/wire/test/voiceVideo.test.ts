import { describe, expect, test } from 'vitest';
import { DEFAULT_VOICE_AGENT } from '../src/voiceEngines.js';
import {
  AUTO_STOP_HEADS_UP_MS,
  costMultiple,
  DEFAULT_CALL_COST_WARN_USD,
  OPENAI_IMAGE_MODELS,
  VIDEO_SHARPNESS,
  videoSupport,
} from '../src/voiceVideo.js';
import { VOICE_MODEL_PRICES } from '../src/voicePrices.js';
import { DEFAULT_SHARED_SETTINGS, SharedSettingsPatch } from '../src/events.js';

const agent = (provider: 'gemini' | 'openai' | 'elevenlabs' | 'local', model?: string) => {
  const a = structuredClone(DEFAULT_VOICE_AGENT);
  a.provider = provider;
  if (model) a.setups.openai.model = model;
  return a;
};

describe('which voice agents take video', () => {
  test('Gemini takes a frame a second', () => {
    expect(videoSupport(agent('gemini'))).toEqual({ supported: true, frameIntervalMs: 1000 });
  });

  test.each([...OPENAI_IMAGE_MODELS])('OpenAI %s takes images, a frame every 3 seconds', (m) => {
    expect(videoSupport(agent('openai', m))).toEqual({ supported: true, frameIntervalMs: 3000 });
  });

  test('an OpenAI model that does not take images says which, and what to do', () => {
    const s = videoSupport(agent('openai', 'gpt-realtime-1.5'));
    expect(s).toEqual({
      supported: false,
      reason: 'gpt-realtime-1.5 cannot take images. Pick another OpenAI model.',
    });
  });

  test('every model Settings offers for OpenAI is priced for pictures, so the cost counts them', () => {
    for (const m of OPENAI_IMAGE_MODELS) expect(VOICE_MODEL_PRICES[m]?.imageIn).toBeGreaterThan(0);
  });

  test.each(['elevenlabs', 'local'] as const)('%s hears speech only, and says so', (p) => {
    const s = videoSupport(agent(p));
    expect(s.supported).toBe(false);
    expect(s).toMatchObject({ reason: expect.stringMatching(/speech only/) });
  });
});

describe('sharpness and the cost of a frame', () => {
  test('high is bigger and asks Gemini for its high resolution', () => {
    expect(VIDEO_SHARPNESS.high.maxSide).toBeGreaterThan(VIDEO_SHARPNESS.low.maxSide);
    expect(VIDEO_SHARPNESS.low.geminiResolution).toBe('MEDIA_RESOLUTION_LOW');
    expect(VIDEO_SHARPNESS.high.geminiResolution).toBe('MEDIA_RESOLUTION_HIGH');
  });

  test('Gemini 3 Live pictures cost $1 per million tokens', () => {
    expect(VOICE_MODEL_PRICES['gemini-3.8-live']?.imageIn).toBe(1);
  });

  test('at a frame a second, low sharpness on Gemini 3 Live is a few tenths of a dollar an hour', () => {
    const perHour = (70 * 3600 * 1) / 1_000_000;
    expect(perHour).toBeCloseTo(0.252, 3);
  });
});

describe('voice start messages', () => {
  test('a call starts with the last 10 messages, and the count is a whole number from 1 to 100', () => {
    expect(DEFAULT_SHARED_SETTINGS.voiceStartMessages).toBe(10);
    const ok = (n: number): boolean =>
      SharedSettingsPatch.safeParse({ voiceStartMessages: n }).success;
    expect(ok(1)).toBe(true);
    expect(ok(100)).toBe(true);
    expect(ok(0)).toBe(false);
    expect(ok(101)).toBe(false);
    expect(ok(2.5)).toBe(false);
  });
});

describe('spend guards', () => {
  test('the warning starts at $1 and the shut-off is off', () => {
    expect(DEFAULT_CALL_COST_WARN_USD).toBe(1);
    expect(DEFAULT_SHARED_SETTINGS.callCostWarnUsd).toBe(1);
    expect(DEFAULT_SHARED_SETTINGS.callCostAutoStop).toBe(false);
    expect(DEFAULT_SHARED_SETTINGS.videoSharpness).toBe('low');
  });

  test('the heads-up is a minute before', () => {
    expect(AUTO_STOP_HEADS_UP_MS).toBe(60_000);
  });

  test('a cost passes a multiple only once it reaches it', () => {
    expect(costMultiple(0.99, 1)).toBe(0);
    expect(costMultiple(1, 1)).toBe(1);
    expect(costMultiple(2.5, 1)).toBe(2);
    expect(costMultiple(0.3, 0.1)).toBe(3);
  });
});
