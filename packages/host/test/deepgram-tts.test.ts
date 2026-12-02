// Deepgram Aura-2 speech (deepgram-tts.ts): one socket per reply against a local
// stand-in for Deepgram's streaming speech API that answers as Deepgram does
// (Metadata, binary linear16, Flushed), one HTTP request per single synthesis,
// and the voice list from a recorded copy of Deepgram's model list.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import pino from 'pino';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { createDeepgramTts, DEEPGRAM_DEFAULT_VOICE } from '../src/audio/deepgram-tts.js';
import { ProviderLimitError } from '../src/audio/providerLimits.js';
import type { TtsChunk } from '../src/audio/tts.js';
import type { SpeechUsage } from '../src/audio/voiceCost.js';

const logger = pino({ level: 'silent' });
const KEY = 'dg-test-key-0123456789';
const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

/** PCM16 little-endian bytes of `n` samples of `value`. */
function pcmBytes(n: number, value: number): Buffer {
  const b = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) b.writeInt16LE(value, i * 2);
  return b;
}

interface FakeDeepgram {
  url: string;
  /** Every JSON message the client sent, in order. */
  received: Array<{ type: string; text?: string }>;
  requests: IncomingMessage[];
  sockets: WebSocket[];
  closedByClient: Promise<void>;
  close(): Promise<void>;
}

/**
 * Speaks each `Speak` as 480 samples whose value is the sentence's number and
 * answers `Flush` with `Flushed`, as Deepgram does. `refuse` answers the upgrade
 * with an HTTP refusal instead; `warn` answers the first Speak with a Warning.
 */
async function fakeDeepgram(
  opts: { refuse?: { status: number; body: string }; warn?: boolean } = {},
): Promise<FakeDeepgram> {
  const server: Server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  const received: FakeDeepgram['received'] = [];
  const requests: IncomingMessage[] = [];
  const sockets: WebSocket[] = [];
  let resolveClosed!: () => void;
  const closedByClient = new Promise<void>((r) => (resolveClosed = r));
  server.on('upgrade', (req, socket, head) => {
    requests.push(req);
    if (opts.refuse) {
      socket.write(
        `HTTP/1.1 ${opts.refuse.status} Refused\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(opts.refuse.body)}\r\n\r\n${opts.refuse.body}`,
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.push(ws);
      let spoken = 0;
      ws.send(
        JSON.stringify({ type: 'Metadata', request_id: 'r', model_name: 'aura-2-thalia-en' }),
      );
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { type: string; text?: string };
        received.push(msg);
        if (msg.type === 'Speak') {
          spoken += 1;
          if (opts.warn) {
            ws.send(
              JSON.stringify({
                type: 'Warning',
                code: 'TEXT_TOO_LONG',
                description: 'Text exceeds 2000 characters',
              }),
            );
            return;
          }
          // Two frames, the second ending mid-sample, as a network may split it.
          const audio = pcmBytes(480, spoken);
          ws.send(audio.subarray(0, 481));
          ws.send(audio.subarray(481));
        } else if (msg.type === 'Flush') {
          ws.send(JSON.stringify({ type: 'Flushed', sequence_id: 0 }));
        } else if (msg.type === 'Close') {
          ws.close(1000);
        }
      });
      ws.on('close', () => resolveClosed());
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/v1/speak`,
    received,
    requests,
    sockets,
    closedByClient,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.terminate();
        wss.close();
        server.close(() => r());
      }),
  };
}

async function drain(audio: AsyncIterableIterator<TtsChunk>): Promise<TtsChunk[]> {
  const out: TtsChunk[] = [];
  for await (const c of audio) out.push(c);
  return out;
}

let fake: FakeDeepgram | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe('a reply over one Deepgram socket', () => {
  test('each sentence is sent as it is said, one Flush ends it, and the audio streams back in order', async () => {
    fake = await fakeDeepgram();
    const usage: SpeechUsage[] = [];
    const tts = createDeepgramTts({
      apiKey: KEY,
      logger,
      wsUrl: fake.url,
      onUsage: (u) => usage.push(u),
    });
    const reply = tts.openReply('aura-2-thalia-en');
    const heard = drain(reply.audio);
    reply.say('Hello there.');
    reply.say('How can I help?');
    reply.end();
    const chunks = await heard;
    await fake.closedByClient;

    // One socket, opened with the voice and every engine's output format, authorised with the key.
    expect(fake.requests).toHaveLength(1);
    const url = new URL(fake.requests[0]!.url!, 'ws://x');
    expect(url.searchParams.get('model')).toBe('aura-2-thalia-en');
    expect(url.searchParams.get('encoding')).toBe('linear16');
    expect(url.searchParams.get('sample_rate')).toBe('24000');
    expect(fake.requests[0]!.headers.authorization).toBe(`Token ${KEY}`);
    // The text as it was said, one flush at the end, then a clean close.
    expect(fake.received).toEqual([
      { type: 'Speak', text: 'Hello there.' },
      { type: 'Speak', text: 'How can I help?' },
      { type: 'Flush' },
      { type: 'Close' },
    ]);
    const samples = chunks.flatMap((c) => [...c.pcm]);
    expect(samples).toEqual([...new Array(480).fill(1), ...new Array(480).fill(2)]);
    expect(chunks[0]!.first).toBe(true);
    expect(chunks.slice(1).every((c) => !c.first)).toBe(true);
    // Billed once, by the characters sent, at Aura-2's $0.030 per 1,000.
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      provider: 'deepgram',
      model: 'aura-2-thalia-en',
      characters: 27,
    });
    expect(usage[0]!.usd).toBeCloseTo(27 * 0.00003, 12);
  });

  test('sentences said before the socket is open are sent once it is, in order', async () => {
    fake = await fakeDeepgram();
    const tts = createDeepgramTts({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply('aura-2-thalia-en');
    // All synchronously, before the connection can have opened.
    reply.say('One.');
    reply.say('Two.');
    reply.end();
    await drain(reply.audio);
    await fake.closedByClient;
    expect(fake.received.map((m) => m.text ?? m.type)).toEqual(['One.', 'Two.', 'Flush', 'Close']);
  });

  test('speaking over the reply closes the socket at once and ends the audio', async () => {
    fake = await fakeDeepgram();
    const usage: SpeechUsage[] = [];
    const tts = createDeepgramTts({
      apiKey: KEY,
      logger,
      wsUrl: fake.url,
      onUsage: (u) => usage.push(u),
    });
    const reply = tts.openReply('aura-2-thalia-en');
    const it = reply.audio;
    reply.say('A long answer that the user cuts off.');
    expect((await it.next()).done).toBe(false);
    await reply.cancel();
    await fake.closedByClient;
    expect((await it.next()).done).toBe(true);
    expect(fake.received.some((m) => m.type === 'Flush')).toBe(false);
    // What was sent is billed even though it was not all heard.
    expect(usage.map((u) => u.characters)).toEqual([37]);
  });

  test('a round with nothing to say opens and closes without a flush or a charge', async () => {
    fake = await fakeDeepgram();
    const onUsage = vi.fn();
    const tts = createDeepgramTts({ apiKey: KEY, logger, wsUrl: fake.url, onUsage });
    const reply = tts.openReply('aura-2-thalia-en');
    reply.end();
    expect(await drain(reply.audio)).toEqual([]);
    expect(fake.received).toEqual([]);
    expect(onUsage).not.toHaveBeenCalled();
  });

  test('a refused key fails the reply in Deepgram’s own words', async () => {
    fake = await fakeDeepgram({
      refuse: {
        status: 401,
        body: JSON.stringify({ err_code: 'INVALID_AUTH', err_msg: 'Invalid credentials.' }),
      },
    });
    const tts = createDeepgramTts({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply('aura-2-thalia-en');
    reply.say('Hi.');
    reply.end();
    await expect(drain(reply.audio)).rejects.toThrow(
      'Deepgram refused speech: HTTP 401: Invalid credentials.',
    );
  });

  test('an account with no credits left is the shared out-of-credits error', async () => {
    fake = await fakeDeepgram({
      refuse: {
        status: 402,
        body: JSON.stringify({
          err_code: 'PAYMENT_REQUIRED',
          err_msg: 'Project does not have enough credits.',
        }),
      },
    });
    const tts = createDeepgramTts({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply('aura-2-thalia-en');
    reply.say('Hi.');
    reply.end();
    const err = await drain(reply.audio).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderLimitError);
    expect((err as Error).message).toMatch(/Deepgram is out of credits/);
  });

  test('a warning means text was dropped: the reply fails rather than going quiet', async () => {
    fake = await fakeDeepgram({ warn: true });
    const tts = createDeepgramTts({ apiKey: KEY, logger, wsUrl: fake.url });
    const reply = tts.openReply('aura-2-thalia-en');
    reply.say('Hi.');
    reply.end();
    await expect(drain(reply.audio)).rejects.toThrow('Deepgram: Text exceeds 2000 characters');
  });

  test('no key or no voice is refused before anything is sent', () => {
    const tts = createDeepgramTts({ apiKey: undefined, logger, wsUrl: 'ws://127.0.0.1:1' });
    expect(() => tts.openReply('aura-2-thalia-en')).toThrow(/no Deepgram key/);
    const keyed = createDeepgramTts({ apiKey: KEY, logger, wsUrl: 'ws://127.0.0.1:1' });
    expect(() => keyed.openReply(undefined)).toThrow(/no voice is chosen/);
  });
});

describe('one Deepgram synthesis', () => {
  test('is one HTTP request for raw linear16 at 24 kHz, streamed', async () => {
    const fetchImpl = vi.fn(async () => new Response(pcmBytes(240, 7)));
    const usage: SpeechUsage[] = [];
    const tts = createDeepgramTts({
      apiKey: KEY,
      logger,
      fetchImpl,
      onUsage: (u) => usage.push(u),
    });
    const s = await tts.synthesize('Your build finished.', 'aura-2-draco-en');
    const chunks = await drain(s.iterator);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const u = new URL(url);
    expect(u.pathname).toBe('/v1/speak');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      model: 'aura-2-draco-en',
      encoding: 'linear16',
      sample_rate: '24000',
      container: 'none',
    });
    expect((init.headers as Record<string, string>).authorization).toBe(`Token ${KEY}`);
    expect(JSON.parse(init.body as string)).toEqual({ text: 'Your build finished.' });
    expect(chunks.flatMap((c) => [...c.pcm])).toEqual(new Array(240).fill(7));
    expect(usage[0]).toMatchObject({ provider: 'deepgram', characters: 20 });
  });

  test('a refusal is thrown in Deepgram’s words', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            err_code: 'INSUFFICIENT_PERMISSIONS',
            err_msg: 'Project does not have access to the requested model.',
          }),
          { status: 403 },
        ),
    );
    const tts = createDeepgramTts({ apiKey: KEY, logger, fetchImpl });
    await expect(tts.synthesize('Hi.', 'aura-2-nope-en')).rejects.toThrow(
      'Deepgram refused speech: HTTP 403: Project does not have access to the requested model.',
    );
  });
});

describe('Deepgram voices', () => {
  test('are the Aura-2 models of Deepgram’s own list, its documented default first, then English', async () => {
    const fetchImpl = vi.fn(async () => new Response(fixture('deepgram-models.json')));
    const tts = createDeepgramTts({ apiKey: KEY, logger, fetchImpl });
    const voices = await tts.listVoices();
    expect(voices.map((v) => v.id)).toEqual([
      DEEPGRAM_DEFAULT_VOICE,
      'aura-2-andromeda-en',
      'aura-2-draco-en',
      'aura-2-agathe-fr',
    ]);
    expect(voices[0]).toEqual({
      id: 'aura-2-thalia-en',
      name: 'Thalia (American)',
      category: 'en',
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.deepgram.com/v1/models');
    expect((init.headers as Record<string, string>).authorization).toBe(`Token ${KEY}`);
  });

  test('a list that cannot be read says why', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ err_msg: 'Invalid credentials.' }), { status: 401 }),
    );
    const tts = createDeepgramTts({ apiKey: KEY, logger, fetchImpl });
    await expect(tts.listVoices()).rejects.toThrow(
      'Deepgram model list refused: HTTP 401: Invalid credentials.',
    );
  });
});
