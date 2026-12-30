// A direct call's cloud speech on the host (spec/07 § Direct calls): each
// request runs on exactly the engine, model, voice and sound it names, and a
// failure names the engine — never another engine's answer.
import { describe, expect, it, vi } from 'vitest';
import type { ModelPrice, WireEvent } from '@patch/wire';
import { HOST_TTS_MODEL } from '@patch/wire/direct-call';
import { CARTESIA_MODEL } from '../src/audio/cartesia-tts.js';
import { GEMINI_TTS_MODEL } from '../src/audio/gemini-tts.js';
import { GOOGLE_VOICE_FAMILY } from '../src/audio/google-tts.js';
import type { TtsBackend } from '../src/audio/tts.js';
import { directSttUsd, directTtsUsd } from '../src/audio/voiceCost.js';
import {
  audioTags,
  directSpeak,
  cancelDirectSpeak,
  directSpeakStream,
  directTranscribe,
  elevenLabsVoiceSettings,
  handleDirectSpeak,
  handleDirectTranscribe,
} from '../src/audio/direct-speech.js';

const logger = { warn: vi.fn(), info: vi.fn() };
const keys =
  (k: Partial<Record<'groq' | 'elevenlabs' | 'openai' | 'deepgram' | 'deepinfra', string>>) =>
  (p: string) =>
    k[p as keyof typeof k];

function fakeFetch(res: Response): { fetch: typeof fetch; calls: [string, RequestInit][] } {
  const calls: [string, RequestInit][] = [];
  return {
    calls,
    fetch: (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return res.clone();
    }) as unknown as typeof fetch,
  };
}

describe('directTranscribe', () => {
  it('reads an utterance with Groq on the chosen model', async () => {
    const f = fakeFetch(
      new Response(
        JSON.stringify({
          text: ' hello there ',
          segments: [{ text: ' hello there ', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
      ),
    );
    const text = await directTranscribe(
      { chatId: 'c1', engine: 'groq', model: 'whisper-large-v3', audioBase64: 'UklGRg==' },
      { key: keys({ groq: 'g' }), fetchImpl: f.fetch, logger },
    );
    expect(text).toBe('hello there');
    const [url, init] = f.calls[0]!;
    expect(url).toContain('api.groq.com');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer g');
    const form = init.body as FormData;
    expect(form.get('model')).toBe('whisper-large-v3');
    expect(form.get('language')).toBe('en');
    expect(form.get('response_format')).toBe('verbose_json');
  });

  it('drops a Groq segment the model scores above the account’s no-speech threshold, and says so', async () => {
    const warn = vi.fn();
    const reply = {
      text: ' open the garage. Thank you.',
      segments: [
        { text: ' open the garage.', no_speech_prob: 0.02, avg_logprob: -0.3 },
        { text: ' Thank you.', no_speech_prob: 0.7, avg_logprob: -0.5 },
      ],
    };
    const read = (threshold?: number) =>
      directTranscribe(
        { chatId: 'c1', engine: 'groq', audioBase64: 'UklGRg==' },
        {
          key: keys({ groq: 'g' }),
          fetchImpl: fakeFetch(new Response(JSON.stringify(reply))).fetch,
          logger: { warn, info: vi.fn() },
          ...(threshold !== undefined ? { noSpeechThreshold: () => threshold } : {}),
        },
      );
    expect(await read()).toBe('open the garage.');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await read(0.8)).toBe('open the garage. Thank you.');
    expect(await read(0.01)).toBe('');
  });

  it('logs the chat, call and clip length with what the model scored', async () => {
    const info = vi.fn();
    const reply = {
      text: ' hi',
      segments: [{ text: ' hi', no_speech_prob: 0, avg_logprob: -0.2 }],
    };
    const wav = Buffer.alloc(44 + 32_000).toString('base64');
    await directTranscribe(
      { chatId: 'c1', engine: 'groq', audioBase64: wav },
      {
        key: keys({ groq: 'g' }),
        fetchImpl: fakeFetch(new Response(JSON.stringify(reply))).fetch,
        callOn: (chatId) => (chatId === 'c1' ? 'call-9' : undefined),
        logger: { warn: vi.fn(), info },
      },
    );
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: 'c1', callId: 'call-9', clipSeconds: 1 }),
      'direct call: speech to text scored',
    );
  });

  it('drops a Groq segment whose word confidence is below the account’s threshold', async () => {
    const warn = vi.fn();
    const reply = {
      text: ' open the garage. you',
      segments: [
        { text: ' open the garage.', no_speech_prob: 0, avg_logprob: -0.3 },
        { text: ' you', no_speech_prob: 0, avg_logprob: -1.15 },
      ],
    };
    const read = (logprob?: number) =>
      directTranscribe(
        { chatId: 'c1', engine: 'groq', audioBase64: 'UklGRg==' },
        {
          key: keys({ groq: 'g' }),
          fetchImpl: fakeFetch(new Response(JSON.stringify(reply))).fetch,
          logger: { warn, info: vi.fn() },
          ...(logprob !== undefined ? { logprobThreshold: () => logprob } : {}),
        },
      );
    expect(await read()).toBe('open the garage.');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'you', reason: 'low_confidence' }),
      'direct call: segment dropped, the model does not believe it is speech',
    );
    expect(await read(-1.5)).toBe('open the garage. you');
    expect(await read(-0.2)).toBe('');
  });

  it('a Groq answer without its scores is an error, not a pass', async () => {
    const f = fakeFetch(new Response(JSON.stringify({ text: 'hello' })));
    await expect(
      directTranscribe(
        { chatId: 'c1', engine: 'groq', audioBase64: 'UklGRg==' },
        { key: keys({ groq: 'g' }), fetchImpl: f.fetch, logger },
      ),
    ).rejects.toThrow(/no_speech_prob/);
  });

  it('reads an utterance with ElevenLabs Scribe', async () => {
    const f = fakeFetch(new Response(JSON.stringify({ text: 'hi' })));
    await directTranscribe(
      { chatId: 'c1', engine: 'elevenlabs', audioBase64: 'UklGRg==' },
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
    );
    expect(f.calls[0]![0]).toContain('/v1/speech-to-text');
    expect((f.calls[0]![1].body as FormData).get('model_id')).toBe('scribe_v2');
  });

  it('a missing key is refused naming the engine and the key', async () => {
    await expect(
      directTranscribe(
        { chatId: 'c1', engine: 'groq', audioBase64: 'AA==' },
        { key: keys({}), logger },
      ),
    ).rejects.toThrow(/^The account has no Groq key\. Add it in Settings → Connected services\./);
  });
});

describe('directSpeak', () => {
  it('speaks with ElevenLabs as 24 kHz PCM with the device’s sound controls', async () => {
    const f = fakeFetch(new Response(new Uint8Array([1, 2, 3, 4])));
    const pcm = await directSpeak(
      {
        engine: 'elevenlabs',
        model: 'eleven_v3',
        voice: 'voice id',
        sound: { stability: 0.7, similarity: 0.8, speed: 0.95, tone: 'calm [whispers] please' },
        text: 'Done.',
      },
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
    );
    expect([...pcm]).toEqual([1, 2, 3, 4]);
    const [url, init] = f.calls[0]!;
    expect(url).toContain('/v1/text-to-speech/voice%20id/stream?output_format=pcm_24000');
    expect(JSON.parse(init.body as string)).toEqual({
      text: '[whispers] Done.',
      model_id: 'eleven_v3',
      voice_settings: { stability: 0.7, similarity_boost: 0.8, speed: 0.95 },
    });
  });

  it('speaks with OpenAI, the tone as instructions', async () => {
    const f = fakeFetch(new Response(new Uint8Array([9, 9])));
    await directSpeak(
      {
        engine: 'openai',
        model: 'gpt-4o-mini-tts',
        voice: 'coral',
        sound: { tone: 'warm', speed: 1.1 },
        text: 'Hi.',
      },
      { key: keys({ openai: 'o' }), fetchImpl: f.fetch, logger },
    );
    expect(JSON.parse(f.calls[0]![1].body as string)).toEqual({
      model: 'gpt-4o-mini-tts',
      voice: 'coral',
      input: 'Hi.',
      response_format: 'pcm',
      speed: 1.1,
      instructions: 'warm',
    });
  });
});

describe('handlers answer every request', () => {
  it('a transcription answers with the text', async () => {
    const sent: WireEvent[] = [];
    const f = fakeFetch(
      new Response(
        JSON.stringify({
          text: 'ok',
          segments: [{ text: 'ok', no_speech_prob: 0.01, avg_logprob: -0.2 }],
        }),
      ),
    );
    await handleDirectTranscribe(
      {
        type: 'patch.voice.direct_transcribe_request',
        requestId: 'r1',
        chatId: 'c1',
        engine: 'groq',
        audioBase64: 'AA==',
      },
      { key: keys({ groq: 'g' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent).toEqual([
      {
        type: 'patch.voice.direct_transcribe_response',
        requestId: 'r1',
        ok: true,
        transcript: 'ok',
        // Groq bills a request for at least 10 s, whatever its clip.
        costUsd: (10 * 0.04) / 3600,
      },
    ]);
  });

  it('a transcription on an engine with no price says so, never a guess', async () => {
    const sent: WireEvent[] = [];
    const f = fakeFetch(new Response(JSON.stringify({ text: 'ok' })));
    await handleDirectTranscribe(
      {
        type: 'patch.voice.direct_transcribe_request',
        requestId: 'r1',
        chatId: 'c1',
        engine: 'elevenlabs',
        audioBase64: 'AA==',
      },
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({ ok: true, costUsd: null });
  });

  it('a spoken piece is priced by its characters on its engine and model', async () => {
    const sent: WireEvent[] = [];
    const f = fakeFetch(new Response(new Uint8Array([1, 0, 2, 0])));
    await handleDirectSpeak(
      {
        type: 'patch.voice.direct_speak_request',
        requestId: 'r2',
        chatId: 'c1',
        engine: 'openai',
        model: 'tts-1',
        voice: 'alloy',
        sound: {},
        text: 'Hello there.',
      },
      { key: keys({ openai: 'o' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({ ok: true, costUsd: (12 * 15) / 1_000_000 });
  });

  it('speech with no key answers key_missing', async () => {
    const sent: WireEvent[] = [];
    await handleDirectSpeak(
      {
        type: 'patch.voice.direct_speak_request',
        requestId: 'r2',
        chatId: 'c1',
        engine: 'elevenlabs',
        model: 'eleven_flash_v2_5',
        voice: 'v',
        sound: {},
        text: 'x',
      },
      { key: keys({}), logger },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({
      ok: false,
      error: { code: 'key_missing', message: expect.stringMatching(/no ElevenLabs key/) },
    });
  });

  it('empty audio is a failure, not silence', async () => {
    const sent: WireEvent[] = [];
    const f = fakeFetch(new Response(new Uint8Array([])));
    await handleDirectSpeak(
      {
        type: 'patch.voice.direct_speak_request',
        requestId: 'r3',
        chatId: 'c1',
        engine: 'openai',
        model: 'tts-1',
        voice: 'alloy',
        sound: {},
        text: 'x',
      },
      { key: keys({ openai: 'o' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({ ok: false, error: { code: 'engine_failed' } });
  });
});

describe('a rate limit', () => {
  it('answers how long it lasts, and logs what the provider said', async () => {
    const said =
      '{"error":{"message":"Rate limit reached for model `whisper-large-v3` on requests per day (RPD): Limit 100, Used 100"}}';
    const f = fakeFetch(new Response(said, { status: 429, headers: { 'retry-after': '864' } }));
    const warn = vi.fn();
    const sent: WireEvent[] = [];
    await handleDirectTranscribe(
      {
        type: 'patch.voice.direct_transcribe_request',
        requestId: 'r9',
        chatId: 'c1',
        engine: 'groq',
        audioBase64: 'UklGRg==',
      },
      { key: keys({ groq: 'g' }), fetchImpl: f.fetch, logger: { warn, info: vi.fn() } },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({
      ok: false,
      error: { code: 'engine_failed', message: 'rate limited', retryAfterMs: 864_000 },
    });
    expect(warn.mock.calls[0]![0]).toMatchObject({ said: JSON.parse(said).error.message });
  });
});

describe('helpers', () => {
  it('audio tags are only the bracketed parts of the tone', () => {
    expect(audioTags('slow [sighs] and [laughs]')).toBe('[sighs] [laughs]');
    expect(audioTags(undefined)).toBe('');
  });
  it('voice settings carry only what was set', () => {
    expect(elevenLabsVoiceSettings({})).toEqual({});
    expect(elevenLabsVoiceSettings({ style: 0.2 })).toEqual({ style: 0.2 });
  });
});

describe('a direct call spoken by one of the host’s own engines', () => {
  const pcm = Int16Array.from([1, 2, 3, 4]);
  const backend = (over: Partial<{ fail: Error; empty: boolean }> = {}) => {
    const calls: [string, string | undefined][] = [];
    return {
      calls,
      id: 'cartesia',
      synthesize: async (text: string, voice?: string) => {
        calls.push([text, voice]);
        return {
          iterator: (async function* () {
            if (over.fail) throw over.fail;
            if (!over.empty) yield { pcm, first: true };
          })(),
          cancel: async () => undefined,
        };
      },
    } as unknown as TtsBackend & { calls: typeof calls };
  };
  const req = {
    engine: 'cartesia' as const,
    model: HOST_TTS_MODEL.cartesia,
    voice: 'v-1',
    sound: {},
    text: 'Hello there 🙂',
  };

  it('speaks through the host’s engine with the chosen voice and returns its audio', async () => {
    const b = backend();
    const out = await directSpeak(req, { key: keys({}), ttsBackend: () => b, logger });
    expect(out.byteLength).toBe(8);
    expect(b.calls).toEqual([[expect.stringContaining('Hello there'), 'v-1']]);
    expect(b.calls[0]![0]).not.toContain('🙂');
  });

  it('refuses a model the engine does not speak with, never answering with another', async () => {
    await expect(
      directSpeak(
        { ...req, model: 'sonic-9' },
        { key: keys({}), ttsBackend: () => backend(), logger },
      ),
    ).rejects.toThrow(/sonic-3\.6/);
  });

  it('answers a failed or empty engine with its reason and prices what it made', async () => {
    const sent: WireEvent[] = [];
    const event = {
      type: 'patch.voice.direct_speak_request' as const,
      requestId: 'r',
      chatId: 'c',
      ...req,
    };
    await handleDirectSpeak(
      event,
      { key: keys({}), ttsBackend: () => backend({ fail: new Error('no key') }), logger },
      (e) => sent.push(e),
    );
    expect(sent[0]).toMatchObject({
      ok: false,
      error: { code: 'engine_failed', message: 'no key' },
    });
    await handleDirectSpeak(
      event,
      { key: keys({}), ttsBackend: () => backend({ empty: true }), logger },
      (e) => sent.push(e),
    );
    expect(sent[1]).toMatchObject({ ok: false, error: { message: 'it returned no audio' } });
    await handleDirectSpeak(event, { key: keys({}), ttsBackend: () => backend(), logger }, (e) =>
      sent.push(e),
    );
    expect(sent[2]).toMatchObject({ ok: true, costUsd: 14 * (0.05 / 1000) });
  });

  it('prices Gemini by the audio it made, and every other host engine by character', () => {
    expect(directTtsUsd('gemini', 'm', 10, 60)).toBeCloseTo(0.015);
    expect(directTtsUsd('gemini', 'm', 10)).toBeNull();
    expect(directTtsUsd('deepgram', 'aura-2', 1000)).toBeCloseTo(0.03);
    expect(directTtsUsd('google-chirp3', 'Chirp3-HD', 1_000_000)).toBeCloseTo(30);
  });

  it('keeps the wire’s model names equal to each engine’s own', () => {
    expect(HOST_TTS_MODEL.gemini).toBe(GEMINI_TTS_MODEL);
    expect(HOST_TTS_MODEL.cartesia).toBe(CARTESIA_MODEL);
    for (const [id, family] of Object.entries(GOOGLE_VOICE_FAMILY)) {
      expect(HOST_TTS_MODEL[id as keyof typeof HOST_TTS_MODEL]).toBe(family);
    }
  });
});

describe('DeepInfra in a direct call', () => {
  const prices = (m: string): ModelPrice | undefined =>
    ({
      'Qwen/Qwen3-TTS': { per: 'character', usd: 2 / 1_000_000 },
      'XiaomiMiMo/MiMo-V2.5-tts': { per: 'character', usd: 0 },
      'openai/whisper-large-v3-turbo': { per: 'second', usd: 0.000333 / 100 },
    })[m] as ModelPrice | undefined;

  it('prices speech and hearing at the price DeepInfra listed; free is free and unlisted is unknown', () => {
    expect(directTtsUsd('deepinfra', 'Qwen/Qwen3-TTS', 1_000_000, undefined, prices)).toBeCloseTo(
      2,
    );
    expect(directTtsUsd('deepinfra', 'XiaomiMiMo/MiMo-V2.5-tts', 500, undefined, prices)).toBe(0);
    expect(directTtsUsd('deepinfra', 'Some/new', 500, undefined, prices)).toBeNull();
    expect(directTtsUsd('deepinfra', 'Qwen/Qwen3-TTS', 500)).toBeNull();
    expect(directSttUsd('deepinfra', 'openai/whisper-large-v3-turbo', 60, prices)).toBeCloseTo(
      0.0002,
      6,
    );
    expect(directSttUsd('deepinfra', 'Some/new', 60, prices)).toBeNull();
  });

  it('speaks with the model the call names, and says what it cost', async () => {
    const calls: unknown[][] = [];
    const backend = {
      synthesize: async (...args: unknown[]) => {
        calls.push(args);
        return {
          iterator: (async function* () {
            yield { pcm: Int16Array.from([1, 2, 3, 4]), first: true };
          })(),
          cancel: async () => undefined,
        };
      },
    } as unknown as TtsBackend;
    const sent: WireEvent[] = [];
    await handleDirectSpeak(
      {
        type: 'patch.voice.direct_speak_request',
        requestId: 'r',
        chatId: 'c',
        engine: 'deepinfra',
        model: 'Qwen/Qwen3-TTS',
        voice: 'default',
        sound: {},
        text: 'Hello',
      },
      { key: keys({}), ttsBackend: () => backend, prices, logger },
      (e) => sent.push(e),
    );
    expect(calls[0]).toEqual(['Hello', 'default', { model: 'Qwen/Qwen3-TTS' }]);
    expect(sent[0]).toMatchObject({ ok: true, costUsd: 5 * (2 / 1_000_000) });
  });

  it('reads an utterance with the chosen model and the account’s key', async () => {
    const f = fakeFetch(new Response(JSON.stringify({ text: ' hi there ' })));
    const text = await directTranscribe(
      {
        chatId: 'c1',
        engine: 'deepinfra',
        model: 'openai/whisper-large-v3-turbo',
        audioBase64: 'UklGRg==',
      },
      { key: keys({ deepinfra: 'd' }), fetchImpl: f.fetch, logger },
    );
    expect(text).toBe('hi there');
    const [url, init] = f.calls[0]!;
    expect(url).toBe('https://api.deepinfra.com/v1/openai/audio/transcriptions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer d');
    expect((init.body as FormData).get('model')).toBe('openai/whisper-large-v3-turbo');
  });

  it('says so when no model is named or the key is missing, and asks no one else', async () => {
    const f = fakeFetch(new Response('{}'));
    await expect(
      directTranscribe(
        { chatId: 'c1', engine: 'deepinfra', audioBase64: 'UklGRg==' },
        { key: keys({ deepinfra: 'd' }), fetchImpl: f.fetch, logger },
      ),
    ).rejects.toThrow(/no DeepInfra model/);
    await expect(
      directTranscribe(
        { chatId: 'c1', engine: 'deepinfra', model: 'm', audioBase64: 'UklGRg==' },
        { key: keys({}), fetchImpl: f.fetch, logger },
      ),
    ).rejects.toThrow(/no DeepInfra key/);
    expect(f.calls).toEqual([]);
  });
});

describe('directTranscribe with Deepgram', () => {
  it('reads an utterance with nova-3 and the account’s key', async () => {
    const f = fakeFetch(
      new Response(
        JSON.stringify({
          results: { channels: [{ alternatives: [{ transcript: ' hi there ' }] }] },
        }),
      ),
    );
    const text = await directTranscribe(
      { chatId: 'c1', engine: 'deepgram', model: 'nova-3', audioBase64: 'UklGRg==' },
      { key: keys({ deepgram: 'd' }), fetchImpl: f.fetch, logger },
    );
    expect(text).toBe('hi there');
    const [url, init] = f.calls[0]!;
    expect(url).toContain('api.deepgram.com/v1/listen');
    expect(url).toContain('model=nova-3');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Token d');
  });

  it('with no key, or an answer with no transcript, fails naming why', async () => {
    const req = {
      chatId: 'c1',
      engine: 'deepgram' as const,
      model: 'nova-3',
      audioBase64: 'UklGRg==',
    };
    await expect(directTranscribe(req, { key: keys({}), logger })).rejects.toThrow(/Deepgram key/);
    const f = fakeFetch(new Response(JSON.stringify({})));
    await expect(
      directTranscribe(req, { key: keys({ deepgram: 'd' }), fetchImpl: f.fetch, logger }),
    ).rejects.toThrow(/no text/);
  });

  it('is priced at its published per-minute rate', async () => {
    const { directSttUsd } = await import('../src/audio/voiceCost.js');
    expect(directSttUsd('deepgram', 'nova-3', 60)).toBeCloseTo(0.0043, 9);
  });
});

describe('directTranscribe with OpenAI', () => {
  it('posts the clip to OpenAI with the chosen model and the key', async () => {
    const f = fakeFetch(new Response(JSON.stringify({ text: ' hello ' })));
    const text = await directTranscribe(
      { chatId: 'c1', engine: 'openai', model: 'gpt-4o-transcribe', audioBase64: 'UklGRg==' },
      { key: keys({ openai: 'o' }), fetchImpl: f.fetch, logger },
    );
    expect(text).toBe('hello');
    const [url, init] = f.calls[0]!;
    expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer o');
    expect((init.body as FormData).get('model')).toBe('gpt-4o-transcribe');
  });

  it('gpt-4o transcribe models answer json only, so they are read as they come; whisper-1 is filtered', async () => {
    // OpenAI documents `json` as the only response_format of the gpt-4o transcribe models.
    const f4o = fakeFetch(new Response(JSON.stringify({ text: ' Thank you. ' })));
    expect(
      await directTranscribe(
        {
          chatId: 'c1',
          engine: 'openai',
          model: 'gpt-4o-mini-transcribe',
          audioBase64: 'UklGRg==',
        },
        { key: keys({ openai: 'o' }), fetchImpl: f4o.fetch, logger },
      ),
    ).toBe('Thank you.');
    expect((f4o.calls[0]![1].body as FormData).get('response_format')).toBe('json');
    const fw = fakeFetch(
      new Response(
        JSON.stringify({
          text: ' Thank you.',
          segments: [{ text: ' Thank you.', no_speech_prob: 0.9, avg_logprob: -0.3 }],
        }),
      ),
    );
    expect(
      await directTranscribe(
        { chatId: 'c1', engine: 'openai', model: 'whisper-1', audioBase64: 'UklGRg==' },
        { key: keys({ openai: 'o' }), fetchImpl: fw.fetch, logger },
      ),
    ).toBe('');
    expect((fw.calls[0]![1].body as FormData).get('response_format')).toBe('verbose_json');
  });

  it('with no key, or an answer with no text, fails naming why', async () => {
    const req = {
      chatId: 'c1',
      engine: 'openai' as const,
      model: 'whisper-1',
      audioBase64: 'UklGRg==',
    };
    await expect(directTranscribe(req, { key: keys({}), logger })).rejects.toThrow(/OpenAI key/);
    const f = fakeFetch(new Response(JSON.stringify({})));
    await expect(
      directTranscribe(req, { key: keys({ openai: 'o' }), fetchImpl: f.fetch, logger }),
    ).rejects.toThrow(/no text/);
  });

  it('is priced per model, and an unlisted model has no price', async () => {
    const { directSttUsd } = await import('../src/audio/voiceCost.js');
    expect(directSttUsd('openai', 'gpt-4o-mini-transcribe', 60)).toBeCloseTo(0.003, 9);
    expect(directSttUsd('openai', 'gpt-4o-transcribe', 60)).toBeCloseTo(0.006, 9);
    expect(directSttUsd('openai', 'whisper-1', 60)).toBeCloseTo(0.006, 9);
    expect(directSttUsd('openai', 'something-new', 60)).toBeNull();
  });
});

describe('a direct call streamed to the device', () => {
  const sentEvent = (over: object = {}) => ({
    type: 'patch.voice.direct_speak_request' as const,
    requestId: 'r-1',
    chatId: 'c',
    engine: 'elevenlabs' as const,
    model: 'eleven_flash_v2_5',
    voice: 'v',
    sound: {},
    text: 'Done.',
    stream: true,
    ...over,
  });
  /** A response whose body arrives in the given pieces, one at a time. */
  const pieces = (parts: number[][]) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const p of parts) c.enqueue(new Uint8Array(p));
          c.close();
        },
      }),
    );

  it('sends each chunk as it arrives, then the answer with the price and no audio', async () => {
    const f = fakeFetch(
      pieces([
        [1, 0, 2, 0],
        [3, 0],
      ]),
    );
    const sent: WireEvent[] = [];
    await handleDirectSpeak(
      sentEvent(),
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent.map((e) => e.type)).toEqual([
      'patch.voice.direct_speak_chunk',
      'patch.voice.direct_speak_chunk',
      'patch.voice.direct_speak_response',
    ]);
    expect(sent[0]).toMatchObject({ requestId: 'r-1', seq: 0, pcmBase64: 'AQACAA==' });
    expect(sent[1]).toMatchObject({ seq: 1, pcmBase64: 'AwA=' });
    const last = sent[2] as { ok: boolean; pcmBase64?: string; costUsd: number | null };
    expect(last.ok).toBe(true);
    expect(last.pcmBase64).toBeUndefined();
    expect(last.costUsd).toBe(directTtsUsd('elevenlabs', 'eleven_flash_v2_5', 5, 6 / 48_000));
  });

  it('keeps a sample whole when the network splits it between two reads', async () => {
    const f = fakeFetch(
      pieces([
        [1, 0, 2],
        [0, 3, 0],
      ]),
    );
    const out: number[][] = [];
    for await (const b of directSpeakStream(
      { engine: 'elevenlabs', model: 'm', voice: 'v', sound: {}, text: 'x' },
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
    ))
      out.push([...b]);
    expect(out).toEqual([
      [1, 0],
      [2, 0, 3, 0],
    ]);
  });

  it('without `stream` answers once with the whole clip, as before', async () => {
    const f = fakeFetch(
      pieces([
        [1, 0],
        [2, 0],
      ]),
    );
    const sent: WireEvent[] = [];
    await handleDirectSpeak(
      sentEvent({ stream: undefined }),
      { key: keys({ elevenlabs: 'e' }), fetchImpl: f.fetch, logger },
      (e) => sent.push(e),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ ok: true, pcmBase64: 'AQACAA==' });
  });

  it('streams a host engine’s chunks and cancels the engine when the device hangs up', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const cancel = vi.fn(async () => undefined);
    const backend = {
      synthesize: async () => ({
        iterator: (async function* () {
          yield { pcm: Int16Array.from([1, 2]), first: true };
          await gate;
          yield { pcm: Int16Array.from([3, 4]), first: false };
        })(),
        cancel,
      }),
    } as unknown as TtsBackend;
    const sent: WireEvent[] = [];
    const done = handleDirectSpeak(
      sentEvent({ engine: 'cartesia', model: HOST_TTS_MODEL.cartesia }),
      { key: keys({}), ttsBackend: () => backend, logger },
      (e) => sent.push(e),
    );
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ type: 'patch.voice.direct_speak_chunk', seq: 0 });
    cancelDirectSpeak('r-1');
    expect(cancel).toHaveBeenCalled();
    release();
    await done;
    // Nobody is waiting any more: no further chunk and no answer.
    expect(sent).toHaveLength(1);
  });

  it('a stream that dies part-way answers with the reason after the chunks it sent', async () => {
    const backend = {
      synthesize: async () => ({
        iterator: (async function* () {
          yield { pcm: Int16Array.from([1, 2]), first: true };
          throw new Error('connection reset');
        })(),
        cancel: async () => undefined,
      }),
    } as unknown as TtsBackend;
    const sent: WireEvent[] = [];
    await handleDirectSpeak(
      sentEvent({ engine: 'cartesia', model: HOST_TTS_MODEL.cartesia }),
      { key: keys({}), ttsBackend: () => backend, logger },
      (e) => sent.push(e),
    );
    expect(sent.map((e) => e.type)).toEqual([
      'patch.voice.direct_speak_chunk',
      'patch.voice.direct_speak_response',
    ]);
    expect(sent[1]).toMatchObject({
      ok: false,
      error: { code: 'engine_failed', message: 'connection reset' },
    });
  });
});
