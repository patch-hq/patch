import { describe, expect, test } from 'vitest';
import {
  providerAttentionLines,
  providerLimitMessage,
  utcResetText,
  voiceLimitFor,
  voiceLimitStatus,
} from '../src/providerLimit.js';

const reset = Date.UTC(2026, 10, 30, 10, 4);

describe('provider limit text', () => {
  test('the sentence names the provider, when credits return, and the fix', () => {
    expect(providerLimitMessage({ provider: 'elevenlabs' })).toBe(
      'ElevenLabs is out of credits. Switch provider in Settings → Voice calls.',
    );
    expect(providerLimitMessage({ provider: 'gemini', resetsAt: reset })).toBe(
      'Gemini is out of credits (resets 10:04 UTC 30 Nov). Switch provider in Settings → Voice calls.',
    );
  });
  test('times are in UTC whatever the zone of the machine', () => {
    expect(utcResetText(Date.UTC(2026, 0, 5, 0, 7))).toBe('00:07 UTC 5 Jan');
  });
});

describe('what Settings shows beside a provider', () => {
  test('where hosts disagree on the reset, the latest wins', () => {
    const hosts = [
      { voiceLimits: [{ provider: 'openai' as const, resetsAt: 100 }] },
      { voiceLimits: [{ provider: 'openai' as const, resetsAt: 200 }] },
      {},
    ];
    expect(voiceLimitFor(hosts, 'openai')).toEqual({ provider: 'openai', resetsAt: 200 });
    expect(voiceLimitFor(hosts, 'gemini')).toBeUndefined();
    expect(voiceLimitFor(hosts, 'groq')).toBeUndefined();
  });
  test('the status line', () => {
    expect(voiceLimitStatus({ provider: 'openai' })).toBe('Out of credits');
    expect(voiceLimitStatus({ provider: 'openai', resetsAt: reset })).toBe(
      'Out of credits · resets 10:04 UTC 30 Nov',
    );
  });
  test('credits out and a key check that did not pass both reach the person', () => {
    const limited = {
      status: 'limited' as const,
      features: ['Voice and speech'],
      missing: ['Account details'],
      checkedAt: 'x',
    };
    expect(
      providerAttentionLines('elevenlabs', limited, [
        { voiceLimits: [{ provider: 'elevenlabs' }] },
      ]),
    ).toEqual(['Out of credits', 'Key check: Works for Voice and speech; not Account details']);
  });
  test('a passing check and no limit say nothing', () => {
    expect(
      providerAttentionLines(
        'openai',
        { status: 'ok', features: ['OpenAI voice'], checkedAt: 'x' },
        [],
      ),
    ).toEqual([]);
    expect(providerAttentionLines('openai', undefined, [])).toEqual([]);
  });
});
