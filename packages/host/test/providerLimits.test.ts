import { describe, test, expect, vi } from 'vitest';
import {
  ProviderLimitError,
  ProviderLimits,
  limitNoticePriority,
  UNKNOWN_RESET_RECHECK_MS,
  audioErrorFor,
  providerLimitFrom,
  throwIfProviderLimit,
} from '../src/audio/providerLimits.js';

describe('providerLimitFrom — one mapping for every provider', () => {
  test('ElevenLabs Agents: close code 3000 is out of credits', () => {
    expect(providerLimitFrom('elevenlabs', { wsCode: 3000, text: 'not available' })).toEqual({
      provider: 'elevenlabs',
    });
  });
  test('ElevenLabs HTTP: quota_exceeded and credit words', () => {
    for (const text of [
      '{"detail":{"status":"quota_exceeded"}}',
      'This request exceeds your quota of 185575',
      'insufficient credits',
    ]) {
      expect(providerLimitFrom('elevenlabs', { status: 401, text })).toEqual({
        provider: 'elevenlabs',
      });
    }
  });
  test('ElevenLabs: a busy 429 or another close is not a limit', () => {
    expect(
      providerLimitFrom('elevenlabs', { status: 429, text: 'too_many_concurrent_requests' }),
    ).toBeNull();
    expect(providerLimitFrom('elevenlabs', { wsCode: 1011, text: 'internal' })).toBeNull();
    expect(
      providerLimitFrom('elevenlabs', { wsCode: 1000, text: 'Max call duration exceeded' }),
    ).toBeNull();
  });
  test('OpenAI: insufficient_quota by code or by words; a rate limit is not', () => {
    expect(providerLimitFrom('openai', { errorCode: 'insufficient_quota' })).toEqual({
      provider: 'openai',
    });
    expect(
      providerLimitFrom('openai', {
        status: 429,
        text: 'You exceeded your current quota, check billing',
      }),
    ).toEqual({ provider: 'openai' });
    expect(
      providerLimitFrom('openai', { errorCode: 'rate_limit_exceeded', text: 'slow down' }),
    ).toBeNull();
    expect(providerLimitFrom('openai', { errorCode: 'session_expired' })).toBeNull();
  });
  test('Gemini: a named per-model quota (a busy minute, a day, a model not on the plan) is not out of credits', () => {
    const quota = (metric: string, limit: number): string =>
      'You exceeded your current quota, please check your plan and billing details. ' +
      `* Quota exceeded for metric: generativelanguage.googleapis.com/${metric}, limit: ${limit}, model: gemini-x`;
    for (const text of [
      quota('generate_content_free_tier_requests', 3),
      quota('generate_content_free_tier_requests', 0),
    ]) {
      expect(
        providerLimitFrom('gemini', { status: 429, errorCode: 'RESOURCE_EXHAUSTED', text }),
      ).toBeNull();
    }
  });

  test('Gemini: RESOURCE_EXHAUSTED; any other close is not', () => {
    expect(
      providerLimitFrom('gemini', { wsCode: 1011, text: 'RESOURCE_EXHAUSTED: quota' }),
    ).toEqual({
      provider: 'gemini',
    });
    expect(
      providerLimitFrom('gemini', {
        text: 'Your prepayment credits are depleted. Please go to AI Studio to manage your billing.',
      }),
    ).toEqual({ provider: 'gemini' });
    expect(providerLimitFrom('gemini', { wsCode: 1011, text: 'internal error' })).toBeNull();
  });
  test('one provider’s words are not another’s', () => {
    expect(providerLimitFrom('openai', { text: 'RESOURCE_EXHAUSTED' })).toBeNull();
    expect(providerLimitFrom('gemini', { errorCode: 'insufficient_quota' })).toBeNull();
  });
});

describe('the error a limit becomes', () => {
  test('throwIfProviderLimit throws the sentence; any other refusal returns', () => {
    expect(() => throwIfProviderLimit('elevenlabs', { text: 'quota_exceeded' })).toThrow(
      'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.',
    );
    expect(() => throwIfProviderLimit('elevenlabs', { status: 500, text: 'boom' })).not.toThrow();
  });
  test('names when credits return, in UTC', () => {
    const err = new ProviderLimitError({
      provider: 'elevenlabs',
      resetsAt: Date.UTC(2026, 10, 30, 10, 4),
    });
    expect(err.message).toBe(
      'ElevenLabs is out of credits (resets 10:04 UTC 30 Nov). Switch provider in Settings → Voice calls.',
    );
  });
  test('audioErrorFor: a limit is voice_provider_limit, anything else keeps its own code', () => {
    expect(
      audioErrorFor(new ProviderLimitError({ provider: 'openai' }), 'tts_unavailable', 'x', 's1'),
    ).toEqual({
      type: 'audio.error',
      code: 'voice_provider_limit',
      message: 'OpenAI is out of credits. Switch provider in Settings → Voice calls.',
      provider: 'openai',
      sessionId: 's1',
    });
    expect(audioErrorFor(new Error('boom'), 'tts_unavailable', 'boom', 's1')).toEqual({
      type: 'audio.error',
      code: 'tts_unavailable',
      message: 'boom',
      sessionId: 's1',
    });
  });
});

describe('ProviderLimits', () => {
  test('tells once per episode, then again after it clears', () => {
    const onLimited = vi.fn();
    const limits = new ProviderLimits({ onLimited });
    limits.record({ provider: 'elevenlabs' }, 'chat-1');
    limits.record({ provider: 'elevenlabs' }, 'chat-2');
    expect(onLimited).toHaveBeenCalledTimes(1);
    expect(onLimited).toHaveBeenCalledWith({ provider: 'elevenlabs' }, 'chat-1');
    limits.clear('elevenlabs');
    limits.record({ provider: 'elevenlabs' }, 'chat-3');
    expect(onLimited).toHaveBeenCalledTimes(2);
  });
  test('holds until the stated reset, then lets the provider be tried', () => {
    let now = 1_000;
    const limits = new ProviderLimits({ now: () => now });
    limits.record({ provider: 'openai', resetsAt: 5_000 });
    expect(limits.get('openai')).toEqual({ provider: 'openai', resetsAt: 5_000 });
    now = 5_000;
    expect(limits.get('openai')).toBeUndefined();
    expect(limits.list()).toEqual([]);
  });
  test('with no stated reset, holds for the recheck window only', () => {
    let now = 0;
    const limits = new ProviderLimits({ now: () => now });
    limits.record({ provider: 'gemini' });
    now = UNKNOWN_RESET_RECHECK_MS - 1;
    expect(limits.get('gemini')).toBeDefined();
    now = UNKNOWN_RESET_RECHECK_MS;
    expect(limits.get('gemini')).toBeUndefined();
  });
  test('a reset once learned is kept, and a change is reported', () => {
    const onChange = vi.fn();
    const limits = new ProviderLimits({ onChange, now: () => 0 });
    limits.record({ provider: 'elevenlabs' });
    limits.setReset('elevenlabs', 9_000);
    limits.record({ provider: 'elevenlabs' });
    expect(limits.list()).toEqual([{ provider: 'elevenlabs', resetsAt: 9_000 }]);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('limitNoticePriority', () => {
  test('a refused call is urgent; a limit read from the plan is not', () => {
    expect(limitNoticePriority('chat-1')).toBe('urgent');
    expect(limitNoticePriority(undefined)).toBe('normal');
  });
});
