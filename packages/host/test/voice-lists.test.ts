// The voices a host reports for each engine (spec/07 § Direct calls): read once and kept, so what is
// kept has to be the provider's answer and never the server's silence.

import { serverAsksRig } from './helpers/server-asks.js';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeepInfraTts, DEEPINFRA_MODELS } from '../src/audio/deepinfra-tts.js';
import type { TtsBackend } from '../src/audio/tts.js';
import { CredentialBroker } from '../src/credentialBroker.js';
import { ProviderKeyStore } from '../src/providerKeys.js';
import { createTts, type TtsDeps } from '../src/speech/tts.js';

const logger = pino({ level: 'silent' });
type Ask = Extract<WireEvent, { type: 'credential.request' }>;

const closing: Array<() => unknown> = [];
beforeEach(() => void vi.useFakeTimers());
afterEach(async () => {
  vi.useRealTimers();
  for (const close of closing.splice(0)) await close();
});

function hostWithDeepInfra() {
  const asks: Ask[] = [];
  const rig = serverAsksRig({ onSend: (e) => void asks.push(e as Ask) });
  const broker = new CredentialBroker({ hostId: 'h1', asks: rig.asks, logger });
  const providerKeys = new ProviderKeyStore((id, use) => broker.get('providerKey', id, use));
  providerKeys.replaceAll([{ id: 'deepinfra', rev: '1' }]);
  const chatterbox = createDeepInfraTts({
    model: DEEPINFRA_MODELS['deepinfra-chatterbox'],
    apiKey: providerKeys.source('deepinfra'),
    logger,
    fetchImpl: (async () =>
      Response.json({ voices: [{ voice_id: 'v1', name: 'Mine' }] })) as typeof fetch,
  });
  const fixed = { listVoices: async () => [] } as unknown as TtsBackend;
  const tts = createTts({
    config: { patchHome: '/nonexistent', audio: { kokoroBackend: 'off' } },
    components: { describe: () => [], runtimeDir: () => undefined },
    providerKeys,
    settings: { ttsBackend: 'deepinfra-chatterbox' },
    untilAnswered: broker.untilAnswered.bind(broker),
    hosted: {
      'deepinfra-chatterbox': chatterbox,
      'deepinfra-kokoro': fixed,
      'deepinfra-orpheus': fixed,
      'deepinfra-inworld': fixed,
    },
    publishHost: () => undefined,
    lifecycle: {
      own: (_name: string, _phase: string, close: () => unknown) => void closing.push(close),
    },
    logger,
  } as unknown as TtsDeps);
  closing.push(() => broker.close());
  return { broker, asks, tts };
}

describe('voice lists', () => {
  it('a server too slow at startup leaves the list unread, and its late answer gets it read', async () => {
    const { broker, asks, tts } = hostWithDeepInfra();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(tts.voices()['deepinfra-chatterbox']).toBeUndefined();

    broker.answer({ type: 'credential.response', requestId: asks[0]!.requestId, value: 'k' });
    await vi.waitFor(() => expect(asks).toHaveLength(2));
    broker.answer({ type: 'credential.response', requestId: asks[1]!.requestId, value: 'k' });
    await vi.waitFor(() =>
      expect(tts.voices()['deepinfra-chatterbox']).toMatchObject({
        voices: expect.arrayContaining([expect.objectContaining({ id: 'v1', name: 'Mine' })]),
      }),
    );
  });

  it('a list already read is kept while a later read waits for the server', async () => {
    const { broker, asks, tts } = hostWithDeepInfra();
    broker.answer({ type: 'credential.response', requestId: asks[0]!.requestId, value: 'k' });
    await vi.waitFor(() => expect(tts.voices()['deepinfra-chatterbox']).toBeDefined());
    const read = tts.voices()['deepinfra-chatterbox'];
    vi.spyOn(tts.backends['deepinfra-chatterbox'], 'listVoices').mockImplementation(async () => {
      await broker.get('providerKey', 'deepinfra', { purpose: 'voice' });
      return [];
    });
    tts.refreshVoices();
    await vi.advanceTimersByTimeAsync(30_001);
    expect(tts.voices()['deepinfra-chatterbox']).toEqual(read);
  });

  it('a refusal is reported with its reason', async () => {
    const { broker, asks, tts } = hostWithDeepInfra();
    broker.answer({ type: 'credential.response', requestId: asks[0]!.requestId, error: 'no key' });
    await vi.waitFor(() =>
      expect(tts.voices()['deepinfra-chatterbox']).toEqual({ error: 'no key' }),
    );
  });
});
