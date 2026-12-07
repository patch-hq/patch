// Open enums (spec/03 § Forward compatibility): a list of values expected to
// grow. The case these pin is the one from 2026-11-30: a newer surface set
// `ttsBackend: 'openai'` and every host that only knew two engines refused the
// whole `host.settings` frame carrying it.

import { describe, test, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import {
  decodeCompat,
  openEnum,
  isOpenEnum,
  resetWireCompatStats,
  wireCompatStats,
  TtsBackendId,
  requireKnownTtsBackend,
  ttsBackendLabel,
  WireDecodeError,
} from '../src/index.js';
import {
  DirectTtsEngine,
  DirectCallSetup,
  ttsEngineLabel,
  resolveDirectCall,
} from '../src/direct-call.js';

beforeEach(() => resetWireCompatStats());

describe('openEnum', () => {
  const Colour = openEnum(['red', 'green']);

  test('a known value decodes as itself and is known', () => {
    const v = Colour.parse('red');
    expect(v).toBe('red');
    expect(Colour.isKnown(v)).toBe(true);
  });

  test('an unknown value passes through unchanged, so writing it back keeps it', () => {
    const v = Colour.parse('ultraviolet');
    expect(v).toBe('ultraviolet');
    expect(Colour.isKnown(v)).toBe(false);
    expect(JSON.stringify({ c: v })).toBe('{"c":"ultraviolet"}');
  });

  test('it is still a string schema: a wrong type or an empty string is refused', () => {
    expect(Colour.safeParse(3).success).toBe(false);
    expect(Colour.safeParse('').success).toBe(false);
  });

  test('carries its options and is recognisable as open', () => {
    expect(Colour.options).toEqual(['red', 'green']);
    expect(Colour.enum.green).toBe('green');
    expect(isOpenEnum(Colour)).toBe(true);
    expect(isOpenEnum(z.enum(['red']))).toBe(false);
  });
});

describe('a newer sender uses a speech engine this build does not know', () => {
  test('the frame is read, the value kept, and it is counted for diagnostics', () => {
    const frame = JSON.stringify({
      type: 'surface.speech_engines',
      stt: [],
      tts: [{ engine: 'future-voice', where: 'cloud', models: ['m'], voices: ['v'] }],
    });
    const result = decodeCompat(frame);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    expect(result.unknownValues).toEqual(['surface.speech_engines.tts.0.engine=future-voice']);
    expect(result.tolerated).toEqual([]);
    expect(wireCompatStats().unknownValues).toEqual({
      'surface.speech_engines.tts.0.engine=future-voice': 1,
    });
    if (result.event.type !== 'surface.speech_engines') throw new Error('unreachable');
    expect(result.event.tts[0]?.engine).toBe('future-voice');
  });

  test('an added field and an unknown value in one frame are both tolerated and both said', () => {
    const frame = JSON.stringify({
      type: 'surface.speech_engines',
      stt: [],
      tts: [{ engine: 'future-voice', where: 'cloud', models: ['m'], voices: ['v'] }],
      futureField: true,
    });
    const result = decodeCompat(frame);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('unreachable');
    expect(result.tolerated).toEqual(['surface.speech_engines.futureField']);
    expect(result.unknownValues).toEqual(['surface.speech_engines.tts.0.engine=future-voice']);
    // Counted once, not once per parse attempt.
    expect(wireCompatStats().unknownValues).toEqual({
      'surface.speech_engines.tts.0.engine=future-voice': 1,
    });
  });

  test('a real error next to an unknown engine is still refused', () => {
    expect(() =>
      DirectCallSetup.parse({
        stt: { engine: 'device' },
        tts: { engine: 42 },
      }),
    ).toThrow();
    expect(() => decodeCompat('{"type":"chat.state"}')).toThrow(WireDecodeError);
  });

  test('a host refuses to speak with it, naming it, rather than picking another engine', () => {
    const unknown = TtsBackendId.parse('future-voice');
    expect(() => requireKnownTtsBackend(unknown)).toThrow(/future-voice.*Update this host/);
    expect(requireKnownTtsBackend(TtsBackendId.parse('kokoro'))).toBe('kokoro');
  });

  test('screens show it as itself, never as another engine', () => {
    expect(ttsBackendLabel(TtsBackendId.parse('future-voice'))).toBe(
      'future-voice (update this app to use it)',
    );
    expect(ttsEngineLabel(DirectTtsEngine.parse('future-voice'))).toBe(
      'future-voice (update this app to use it)',
    );
  });

  test('a direct-call setup naming it is read, and a call on it says to update', () => {
    const setup = DirectCallSetup.parse({
      stt: { engine: 'device' },
      tts: { engine: 'future-voice', model: 'm', voice: 'v' },
    });
    const resolved = resolveDirectCall(
      {
        stt: [{ engine: 'android', where: 'device', models: ['default'] }],
        tts: [{ engine: 'android', where: 'device', models: ['default'], voices: ['x'] }],
      },
      setup,
      {},
    );
    expect(resolved.ok).toBe(false);
    if (resolved.ok) throw new Error('unreachable');
    expect(resolved.reason).toMatch(/future-voice.*Update the app/);
    expect(resolved.settings).toBe(false);
  });
});
