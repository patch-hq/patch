// spec/07 § Call cost.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cascadeSpeechUsd,
  callSummaryLine,
  costCall,
  costDirectCall,
  ELEVENLABS_USD_PER_CREDIT,
  engineCostUsd,
  liveCallCost,
  ELEVENLABS_AGENT_USD_PER_MINUTE,
  mergeEngineCostings,
  mergeRealCharges,
  stillRunning,
  ZERO_TOKENS,
  type EngineCosting,
} from '../src/audio/voiceCost.js';
import { formatCallCost, formatUsd } from '@patch/wire/audio';
import { createVoiceLedger } from '../src/audio/voiceLedger.js';

const base = {
  sessionId: 's1',
  chatId: 'c1',
  surfaceKind: 'desktop',
  startedAt: Date.UTC(2026, 9, 4, 11, 0, 0),
  endedAt: Date.UTC(2026, 9, 4, 11, 0, 52),
};

describe('engine pricing', () => {
  it('prices Gemini Flash audio and text tokens per million', () => {
    const usd = engineCostUsd('models/gemini-2.5-flash-native-audio-preview-12-2025', {
      ...ZERO_TOKENS,
      audioIn: 1_000_000,
      audioOut: 1_000_000,
      textIn: 1_000_000,
    });
    expect(usd).toBeCloseTo(3 + 12 + 0.5, 6);
  });

  it('prices OpenAI realtime mini, including cached input', () => {
    const usd = engineCostUsd('gpt-realtime-2.1-mini', {
      ...ZERO_TOKENS,
      audioIn: 1_000_000,
      cachedIn: 1_000_000,
      audioOut: 1_000_000,
    });
    expect(usd).toBeCloseTo(10 + 0.3 + 20, 6);
  });

  it('returns null for a model with no published price, never a guess', () => {
    expect(engineCostUsd('models/gemini-made-up', { ...ZERO_TOKENS, audioIn: 5 })).toBeNull();
  });
});

describe('costing a call', () => {
  const gemini: EngineCosting = {
    backend: 'gemini',
    model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
    tokens: { ...ZERO_TOKENS, audioIn: 3000, textIn: 2000, audioOut: 600 },
    stt: null,
  };

  it('summarises engine, length and tokens on one line, with no agent cost on it', () => {
    const c = costCall({ ...base, engine: gemini, handoffs: 0 });
    expect(c.engineUsd).toBeCloseTo((3000 * 3 + 2000 * 0.5 + 600 * 12) / 1e6, 9);
    expect(callSummaryLine(c)).toBe(
      'Call ended · 0:52 · Gemini Flash · $0.017 · 5,000 tokens in / 600 out',
    );
  });

  it('leaves tokens out rather than printing 0 or a not-reported note', () => {
    const c = costCall({ ...base, engine: { ...gemini, tokens: { ...ZERO_TOKENS } }, handoffs: 0 });
    const line = callSummaryLine(c);
    expect(line).not.toContain('0 tokens in');
    expect(line).not.toContain('token');
  });

  it('leaves the price out for an unpriced model', () => {
    const c = costCall({
      ...base,
      engine: { ...gemini, model: 'models/gemini-made-up' },
      handoffs: 0,
    });
    expect(c.engineUsd).toBeNull();
    // Said outright, never silently left off.
    expect(callSummaryLine(c)).toContain('cost unknown');
    expect(callSummaryLine(c)).not.toContain('$');
  });

  it('prices Gemini 3.8 Live, so a short call ends with a cost line', () => {
    const c = costCall({
      ...base,
      engine: {
        ...gemini,
        model: 'models/gemini-3.8-live',
        tokens: { ...ZERO_TOKENS, audioIn: 1_000_000, textOut: 1_000_000, audioOut: 1_000_000 },
      },
      handoffs: 0,
    });
    expect(c.engineUsd).toBeCloseTo(3 + 4.5 + 12, 6);
    expect(callSummaryLine(c)).toContain('Gemini 3.8 · $19.50');
  });

  it('the running cost says unknown for an unpriced model', () => {
    expect(liveCallCost({ ...gemini, model: 'models/gemini-made-up' })).toEqual({
      usd: null,
      estimate: false,
    });
    expect(formatCallCost({ usd: null, estimate: false })).toBe('cost unknown');
    expect(liveCallCost({ ...gemini, model: 'models/gemini-3.8-live' }).usd).not.toBeNull();
  });

  it('costs local STT at Groq rates with the 10s minimum per request', () => {
    const c = costCall({
      ...base,
      engine: {
        backend: 'local',
        model: 'whisper-large-v3-turbo',
        tokens: null,
        stt: { requests: 3, audioSeconds: 7, billedSeconds: 30 },
      },
      handoffs: 0,
    });
    expect(c.engineUsd).toBeCloseTo((30 * 0.04) / 3600, 9);
    expect(callSummaryLine(c)).toBe('Call ended · 0:52 · Local · $0.00033');
  });

  it('prices each speech to text model at its own rate; one not in the table has no price', () => {
    const stt = { requests: 1, audioSeconds: 3600, billedSeconds: 3600 };
    const cost = (model: string) =>
      costCall({ ...base, engine: { backend: 'local', model, tokens: null, stt }, handoffs: 0 })
        .engineUsd;
    expect(cost('whisper-large-v3')).toBeCloseTo(0.111, 9);
    expect(cost('whisper-large-v3-turbo')).toBeCloseTo(0.04, 9);
    expect(cost('nova-3')).toBeCloseTo(0.258, 9);
    expect(cost('gpt-4o-transcribe')).toBeCloseTo(0.36, 9);
    expect(cost('gpt-4o-mini-transcribe')).toBeCloseTo(0.18, 9);
    expect(cost('whisper-1')).toBeCloseTo(0.36, 9);
    expect(cost('scribe_v2')).toBeNull();
  });
});

describe('a direct call', () => {
  const end = (usage: Parameters<typeof costDirectCall>[0]['usage']) =>
    costDirectCall({ ...base, sessionId: 'dc-1', usage });

  it('prices what its cloud engines were sent: Groq per request with the 10 s minimum, ElevenLabs per character', () => {
    const c = end({
      stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [2, 30] },
      tts: { engine: 'elevenlabs', model: 'eleven_flash_v2_5', requests: 2, characters: 600 },
    });
    expect(c.backend).toBe('direct');
    expect(c.direct?.stt).toMatchObject({ requests: 2, audioSeconds: 32, billedSeconds: 40 });
    const want = (40 * 0.04) / 3600 + 600 * 0.5 * ELEVENLABS_USD_PER_CREDIT;
    expect(c.engineUsd).toBeCloseTo(want, 9);
    expect(callSummaryLine(c)).toBe(
      `Call ended · 0:52 · Groq Whisper · ElevenLabs voice · ${formatUsd(want)}`,
    );
  });

  it('costs nothing on the device’s own engines, and still leaves its line', () => {
    const c = end({
      stt: { engine: 'parakeet', model: 'parakeet-tdt-0.6b-v3', utteranceSeconds: [] },
      tts: { engine: 'kokoro', model: 'kokoro-82m', requests: 0, characters: 0 },
    });
    expect(c.engineUsd).toBe(0);
    expect(callSummaryLine(c)).toBe('Call ended · 0:52 · Parakeet · Kokoro voice · $0');
  });

  it('a cloud engine with no price here leaves the price off rather than guessing', () => {
    const c = end({
      stt: { engine: 'elevenlabs', model: 'scribe_v2', utteranceSeconds: [4] },
      tts: { engine: 'openai', model: 'tts-1', requests: 1, characters: 10 },
    });
    expect(c.engineUsd).toBeNull();
    expect(callSummaryLine(c)).toBe(
      'Call ended · 0:52 · ElevenLabs Scribe · OpenAI voice · cost unknown',
    );
  });

  it('counts on the ledger: a call, its dollars, and ElevenLabs credits for its speech', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'voice-usage.jsonl');
    const ledger = createVoiceLedger(path);
    ledger.record(
      end({
        stt: { engine: 'android', model: 'on-device', utteranceSeconds: [] },
        tts: {
          engine: 'elevenlabs',
          model: 'eleven_multilingual_v2',
          requests: 3,
          characters: 900,
        },
      }),
    );
    const t = createVoiceLedger(path).totals(base.endedAt);
    expect(t.monthCalls).toBe(1);
    expect(t.monthCredits).toBe(900);
    expect(t.monthUsd).toBeCloseTo(900 * ELEVENLABS_USD_PER_CREDIT, 9);
  });
});

describe('a Local call on a Claude subscription', () => {
  const engine: EngineCosting = {
    backend: 'cascade',
    model: 'claude-haiku-5-5',
    subscription: true,
    tokens: { ...ZERO_TOKENS, textIn: 1200, cachedIn: 300, textOut: 80 },
    stt: null,
    tts: { backend: 'kokoro', characters: 100, audioSeconds: 5 },
  };

  it('breaks a paid call down by part', () => {
    const c = costCall({
      ...base,
      engine: {
        ...engine,
        subscription: undefined,
        tts: {
          backend: 'elevenlabs',
          model: 'eleven_turbo_v2',
          characters: 1000,
          audioSeconds: 60,
        },
      },
      handoffs: 0,
    });
    expect(c.parts?.voiceOut).toBeCloseTo(0.04);
    expect(callSummaryLine(c)).toMatch(/ \(voice in \$0, model \$[\d.]+, voice out \$0\.04\) /);
  });

  it('costs no dollars for its tokens, and says they are subscription usage', () => {
    const c = costCall({ ...base, engine, handoffs: 0 });
    expect(c.engineUsd).toBe(0);
    const line = callSummaryLine(c);
    expect(line).toContain('Local Claude Haiku 5.5 (Claude subscription)');
    expect(line).toContain('1,500 subscription tokens in / 80 out');
    // The dollars broken down by part; the model is on the subscription.
    expect(line).toContain(' · $0 (voice in $0, model on subscription, voice out $0) · ');
    expect(liveCallCost(engine).usd).toBe(0);
  });

  it('is counted on the ledger as subscription tokens, apart from paid ones', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'voice-usage.jsonl');
    const ledger = createVoiceLedger(path);
    ledger.record(costCall({ ...base, engine, handoffs: 0 }));
    const t = createVoiceLedger(path).totals(base.endedAt);
    expect(t.allSubscriptionTokens).toBe(1580);
    expect(t.monthSubscriptionTokens).toBe(1580);
    expect(t.allTokens).toBe(0);
    expect(t.allUsd).toBe(0);
  });
});

describe('a Local call’s speech on the engines billed by character', () => {
  it('prices Deepgram Aura-2 at $0.030 per thousand characters', () => {
    expect(
      cascadeSpeechUsd({ backend: 'deepgram', characters: 1000, audioSeconds: 60 }),
    ).toBeCloseTo(0.03, 12);
  });

  it('puts the speech in the call’s cost with the model’s tokens', () => {
    const engine: EngineCosting = {
      backend: 'cascade',
      model: 'gpt-6-luna',
      tokens: { ...ZERO_TOKENS, textIn: 1_000_000, textOut: 0 },
      stt: null,
      tts: { backend: 'deepgram', characters: 200, audioSeconds: 12 },
    };
    // $0.10 for the million input tokens, $0.006 for 200 characters of Aura-2.
    expect(liveCallCost(engine).usd).toBeCloseTo(0.106, 9);
  });
});

describe('voice ledger', () => {
  it("keeps every call on disk and totals this month's and all-time spend", () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'voice-usage.jsonl');
    const ledger = createVoiceLedger(path);
    // 9000 billed seconds of Groq STT at $0.04 per hour is $0.10 a call.
    const engine: EngineCosting = {
      backend: 'local',
      model: 'whisper-large-v3-turbo',
      tokens: null,
      stt: { requests: 1, audioSeconds: 10, billedSeconds: 9000 },
    };
    ledger.record(costCall({ ...base, engine }));
    ledger.record(
      costCall({
        ...base,
        startedAt: Date.UTC(2026, 8, 1),
        endedAt: Date.UTC(2026, 8, 1, 0, 1),
        engine,
      }),
    );

    const reopened = createVoiceLedger(path);
    const t = reopened.totals(Date.UTC(2026, 9, 20));
    expect(t.allCalls).toBe(2);
    expect(t.monthCalls).toBe(1);
    expect(t.allUsd).toBeCloseTo(0.2, 9);
    expect(t.monthUsd).toBeCloseTo(0.1, 9);
  });

  it('totals tokens and ElevenLabs credits in the providers’ own units', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'patch-ledger-')), 'voice-usage.jsonl');
    const ledger = createVoiceLedger(path);
    ledger.record(
      costCall({
        ...base,
        engine: {
          backend: 'gemini',
          model: 'x',
          tokens: {
            textIn: 100,
            audioIn: 400,
            imageIn: 0,
            cachedIn: 50,
            textOut: 20,
            audioOut: 300,
          },
          stt: null,
        },
      }),
    );
    ledger.record({
      ...costCall({
        ...base,
        engine: { backend: 'elevenlabs', model: 'x', tokens: null, stt: null },
      }),
      real: { credits: 2923, usd: null, creditsLeft: 144271 },
    });
    ledger.recordSpeech({
      kind: 'tts',
      provider: 'elevenlabs',
      model: 'eleven_flash_v2_5',
      characters: 200,
      at: base.endedAt,
      usd: null,
    });
    const t = createVoiceLedger(path).totals(base.endedAt);
    expect(t.monthTokens).toBe(870);
    expect(t.allTokens).toBe(870);
    // 2923 for the call, plus 200 characters of Flash at half a credit each.
    expect(t.monthCredits).toBe(3023);
    expect(t.allCalls).toBe(2);
  });
});

describe('formatUsd — amounts too small for plain digits', () => {
  it('never prints scientific notation', () => {
    expect(formatUsd(5e-7)).toBe('$0.0000005');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(0.05)).toBe('$0.05');
    expect(formatUsd(1.234)).toBe('$1.23');
    expect(formatUsd(0)).toBe('$0');
  });
});

describe('ElevenLabs Agents', () => {
  const engine: EngineCosting = {
    backend: 'elevenlabs',
    model: 'claude-haiku-4-5',
    tokens: ZERO_TOKENS,
    stt: null,
    agentSeconds: 52,
    conversationIds: ['conv_1'],
  };

  it('has no written-down dollar rate: the price comes from ElevenLabs', () => {
    const c = costCall({ ...base, engine, handoffs: 1 });
    expect(c.engineUsd).toBeNull();
    expect(c.conversationIds).toEqual(['conv_1']);
    expect(callSummaryLine(c)).toContain('cost not checked');
  });

  it('shows credits and credits left, and no dollars on a plan', () => {
    const c = costCall({ ...base, engine, handoffs: 1 });
    c.real = { credits: 1616, usd: null, creditsLeft: 82000 };
    const line = callSummaryLine(c);
    expect(line).toContain('ElevenLabs Haiku · 1,616 credits · 82,000 left this month');
    expect(line).not.toContain('$');
  });

  it('names ElevenLabs and the model family whatever model the agent runs', () => {
    const c = costCall({ ...base, engine: { ...engine, model: 'claude-sonnet-5-5' }, handoffs: 0 });
    c.real = { error: 'no conversation id' };
    const line = callSummaryLine(c);
    expect(line).toContain('ElevenLabs Sonnet · cost unavailable');
    expect(line).not.toContain('claude-');
  });

  it('shows dollars only when paid by usage, and counts them in the ledger', () => {
    const c = costCall({ ...base, engine, handoffs: 1 });
    c.real = { credits: 1616, usd: 0.29, creditsLeft: 0 };
    expect(callSummaryLine(c)).toContain('$0.29');
    const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
    const ledger = createVoiceLedger(join(dir, 'u.jsonl'));
    ledger.record(c);
    expect(createVoiceLedger(join(dir, 'u.jsonl')).totals(base.endedAt).allUsd).toBeCloseTo(0.29);
  });

  it('leaves credits left out when unknown, and says when the charge could not be read', () => {
    const c = costCall({ ...base, engine, handoffs: 0 });
    c.real = { credits: 100, usd: null, creditsLeft: null };
    expect(callSummaryLine(c)).not.toContain('unknown');
    c.real = { error: 'HTTP 401' };
    expect(callSummaryLine(c)).toContain('cost unavailable');
  });
});

describe('a call that went on past a provider session limit (spec/07 § A provider’s session limit)', () => {
  const part = (n: number): EngineCosting => ({
    backend: 'gemini',
    model: 'models/gemini-2.5-flash-native-audio-preview-12-2025',
    tokens: { ...ZERO_TOKENS, audioIn: 1000 * n, audioOut: 100 * n },
    stt: null,
  });

  it('is costed as one call: every session’s tokens added', () => {
    const merged = mergeEngineCostings([part(1), part(2)]);
    expect(merged.tokens).toEqual({ ...ZERO_TOKENS, audioIn: 3000, audioOut: 300 });
    expect(mergeEngineCostings([part(1)])).toEqual(part(1));
  });

  it('adds ElevenLabs minutes and keeps every conversation, to ask what each cost', () => {
    const e = (id: string, seconds: number): EngineCosting => ({
      backend: 'elevenlabs',
      model: 'claude-haiku-4-5',
      tokens: ZERO_TOKENS,
      stt: null,
      agentSeconds: seconds,
      conversationIds: [id],
    });
    const merged = mergeEngineCostings([e('conv-1', 3600), e('conv-2', 125)]);
    expect(merged.agentSeconds).toBe(3725);
    expect(merged.conversationIds).toEqual(['conv-1', 'conv-2']);
  });

  it('refuses to merge sessions of different engines rather than guess', () => {
    expect(() =>
      mergeEngineCostings([part(1), { ...part(1), backend: 'openai', model: 'gpt-realtime-2.1' }]),
    ).toThrow(/share one engine/);
    expect(() => mergeEngineCostings([])).toThrow(/at least one/);
  });

  it('adds what ElevenLabs charged for each conversation; one it could not read makes it unknown', () => {
    expect(
      mergeRealCharges([
        { credits: 100, usd: 0.5, creditsLeft: 900 },
        { credits: 40, usd: 0.2, creditsLeft: 860 },
      ]),
    ).toEqual({ credits: 140, usd: expect.closeTo(0.7, 9), creditsLeft: 860 });
    expect(
      mergeRealCharges([
        { credits: 100, usd: null, creditsLeft: 900 },
        { credits: 40, usd: 0.2, creditsLeft: 860 },
      ]),
    ).toMatchObject({ credits: 140, usd: null });
    expect(
      mergeRealCharges([{ credits: 1, usd: 0, creditsLeft: 1 }, { error: 'no charge yet' }]),
    ).toEqual({
      error: 'no charge yet',
    });
  });
});

describe('the call’s end line (spec/07 § Call lines)', () => {
  const c = costCall({
    ...base,
    engine: {
      backend: 'local',
      model: 'whisper-large-v3-turbo',
      tokens: null,
      stt: { requests: 0, audioSeconds: 0, billedSeconds: 0 },
    },
    handoffs: 0,
  });

  it('says what is still running, singular and plural, and nothing when nothing is', () => {
    expect(stillRunning(0)).toBeNull();
    expect(stillRunning(1)).toBe('1 answer to come');
    expect(stillRunning(3)).toBe('3 answers to come');
    expect(callSummaryLine(c)).toBe('Call ended · 0:52 · Local · $0');
    expect(callSummaryLine(c, 1)).toBe('Call ended · 0:52 · Local · $0 · 1 answer to come');
    expect(callSummaryLine(c, 2).endsWith(' · 2 answers to come')).toBe(true);
  });
});

describe('the running cost of a live call', () => {
  const tokens = { ...ZERO_TOKENS, audioIn: 1_000_000 };

  it('prices what Gemini and OpenAI have reported so far, from the same table as the call line', () => {
    for (const model of [
      'gemini-2.5-flash-native-audio-preview-12-2025',
      'gpt-realtime-2.1-mini',
    ]) {
      const engine: EngineCosting = {
        backend: model.startsWith('gemini') ? 'gemini' : 'openai',
        model,
        tokens,
        stt: null,
      };
      expect(liveCallCost(engine)).toEqual({
        usd: costCall({ ...base, engine, handoffs: 0 }).engineUsd,
        estimate: false,
      });
    }
  });

  it('is nothing yet, not an estimate, before a provider has reported usage', () => {
    const engine: EngineCosting = {
      backend: 'gemini',
      model: 'gemini-2.5-flash-native-audio-preview-12-2025',
      tokens: ZERO_TOKENS,
      stt: null,
    };
    expect(liveCallCost(engine)).toEqual({ usd: 0, estimate: false });
  });

  it('has no figure for a model that is not in the price table', () => {
    expect(
      liveCallCost({ backend: 'openai', model: 'gpt-unknown', tokens, stt: null }).usd,
    ).toBeNull();
  });

  it('prices a call on the local tier by its billed speech to text, and has none for an unpriced engine', () => {
    const stt = { requests: 1, audioSeconds: 3600, billedSeconds: 3600 };
    expect(
      liveCallCost({ backend: 'local', model: 'whisper-large-v3', tokens: null, stt })?.usd,
    ).toBeCloseTo(0.111, 9);
    expect(
      liveCallCost({ backend: 'local', model: 'scribe_v2', tokens: null, stt }).usd,
    ).toBeNull();
  });

  it('marks ElevenLabs an estimate: the call minutes are known, the LLM charge only after the call', () => {
    const live = liveCallCost({
      backend: 'elevenlabs',
      model: 'claude-sonnet-5-5',
      tokens: ZERO_TOKENS,
      stt: null,
      agentSeconds: 90,
    });
    expect(live?.estimate).toBe(true);
    expect(live?.usd).toBeCloseTo(1.5 * ELEVENLABS_AGENT_USD_PER_MINUTE, 9);
  });

  it('adds up across the provider sessions a call has run', () => {
    const part: EngineCosting = {
      backend: 'openai',
      model: 'gpt-realtime-2.1-mini',
      tokens,
      stt: null,
    };
    const one = liveCallCost(part)!.usd;
    expect(liveCallCost(mergeEngineCostings([part, part]))!.usd).toBeCloseTo(2 * one, 9);
  });
});

describe('a Local voice agent call (cascade)', () => {
  const engine: EngineCosting = {
    backend: 'cascade',
    model: 'gpt-6-luna',
    tokens: {
      textIn: 600_000,
      audioIn: 0,
      imageIn: 0,
      cachedIn: 400_000,
      textOut: 100_000,
      audioOut: 0,
    },
    stt: { requests: 3, audioSeconds: 12, billedSeconds: 30 },
    sttModel: 'whisper-large-v3-turbo',
    tts: { backend: 'openai', characters: 400, audioSeconds: 60 },
  };

  it('adds the text model, the billed speech to text and the speech made', () => {
    const textModel = 0.6 * 0.1 + 0.4 * 0.01 + 0.1 * 0.5;
    const stt = 30 * (0.04 / 3600);
    const tts = 0.015;
    expect(liveCallCost(engine)).toEqual({ usd: textModel + stt + tts, estimate: false });
  });

  it('is free on the host for everything but the text model when speech runs on it', () => {
    const local: EngineCosting = {
      ...engine,
      stt: null,
      tts: { backend: 'kokoro', characters: 400, audioSeconds: 60 },
    };
    expect(liveCallCost(local).usd).toBeCloseTo(0.06 + 0.004 + 0.05, 6);
  });

  it('is unknown, never guessed, when a part has no price', () => {
    expect(liveCallCost({ ...engine, model: 'some-new-model' }).usd).toBeNull();
    expect(liveCallCost({ ...engine, sttModel: 'scribe_v2' }).usd).toBeNull();
  });

  it('prices the OpenAI text models a Local setup can name, from the provider’s published rates', () => {
    const cost = (model: string): number | null => liveCallCost({ ...engine, model }).usd;
    const speech = 30 * (0.04 / 3600) + 0.015;
    expect(cost('gpt-5.4-nano')).toBeCloseTo(0.6 * 0.2 + 0.4 * 0.02 + 0.1 * 1.25 + speech, 9);
    expect(cost('gpt-5.4-mini')).toBeCloseTo(0.6 * 0.75 + 0.4 * 0.075 + 0.1 * 4.5 + speech, 9);
  });

  it('names the engine on the call line with its model and price', () => {
    const c = costCall({
      ...base,
      engine: { ...engine, stt: null, tts: { backend: 'kokoro', characters: 0, audioSeconds: 0 } },
      handoffs: 0,
    });
    expect(callSummaryLine(c)).toMatch(/^Call ended · 0:52 · Local GPT-6 Luna · \$/);
  });

  it('adds up across the provider sessions of one call', () => {
    const merged = mergeEngineCostings([engine, engine]);
    expect(merged.tts).toEqual({ backend: 'openai', characters: 800, audioSeconds: 120 });
  });
});
