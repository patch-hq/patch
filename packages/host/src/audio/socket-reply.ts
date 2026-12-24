// A reply spoken over ONE WebSocket to an engine with a streaming input
// (Deepgram, ElevenLabs): each sentence is sent the moment it is written, the
// engine speaks as soon as it has enough, and the audio comes back as one
// continuous stream while the rest of the reply is still being written. The end
// of the reply is one closing message; the reply is complete when the engine
// says its audio is done. Speaking over the reply terminates the socket at once,
// which drops everything still unspoken.
//
// The socket is opened when the reply is, before its first sentence exists, so
// the connection is made while the model is still thinking. What is written
// before it is open waits in order and is sent the moment it opens.
//
// Each engine says only how its messages look (`SocketEngine`); everything else
// (ordering, billing once, cancel, failure) is here, the same for every engine.
//
// NO FALLBACK: a refused connection, an error message, or a socket that closes
// before the reply is spoken fails the reply: a refused connection as every
// provider's refusal is (providerRefusal.ts), an error message in the engine's
// own words, out of credits as the shared ProviderLimitError.

import WebSocket from 'ws';
import type { Logger } from 'pino';
import type { LimitedProvider } from '@patch/wire';
import { providerLimitFrom, ProviderLimitError } from './providerLimits.js';
import { refusalFrom } from './providerRefusal.js';
import type { TtsChunk, TtsReply } from './tts.js';

/** What one message from the engine meant. */
export type SocketEvent =
  | { kind: 'audio'; bytes: Buffer }
  | { kind: 'done' }
  | { kind: 'error'; message: string }
  | { kind: 'ignore' };

/** How one engine's streaming socket speaks: where it is, and what its messages look like. */
export interface SocketEngine {
  /** The engine's name, as it starts its failures ("ElevenLabs"). */
  label: string;
  /** Whose credits a refusal can say are spent. */
  provider: LimitedProvider;
  url: string;
  /** Asked for as the reply opens: they carry the engine's key, which may have to be fetched. */
  headers: () => Promise<Record<string, string>>;
  /** Sent first, before any text (an engine's settings for the reply). */
  start?: object;
  /** The message that speaks one sentence. */
  speak(sentence: string): object;
  /** The message that says the reply is all written. */
  end: object;
  /** Sent once the audio is done, when the engine does not close the socket itself. */
  close?: object;
  /** What a message from the engine means. */
  read(data: Buffer, isBinary: boolean): SocketEvent;
  makeError(message: string): Error;
  /** What was sent is billed once, whether it was heard, cut off or failed. Not called when nothing was sent. */
  bill(characters: number): void;
  logger: Pick<Logger, 'info'>;
  now: () => number;
  /** Logged with the socket's opening time. */
  logContext?: Record<string, unknown>;
}

/** PCM16 little-endian bytes as samples; an odd trailing byte is carried to the next frame. */
function samplesOf(bytes: Buffer, carry: { byte?: number }): Int16Array | null {
  let part = bytes;
  if (carry.byte !== undefined) {
    part = Buffer.concat([Buffer.from([carry.byte]), part]);
    delete carry.byte;
  }
  if (part.length % 2 === 1) {
    carry.byte = part[part.length - 1];
    part = part.subarray(0, part.length - 1);
  }
  if (part.length === 0) return null;
  const pcm = new Int16Array(part.length / 2);
  for (let i = 0; i < pcm.length; i++) pcm[i] = part.readInt16LE(i * 2);
  return pcm;
}

export function socketReply(engine: SocketEngine): TtsReply {
  const openedAt = engine.now();
  let ws: WebSocket | null = null;
  const limitOr = (status: number | undefined, text: string, err: Error): Error => {
    const limit = providerLimitFrom(engine.provider, {
      ...(status !== undefined ? { status } : {}),
      text,
    });
    return limit !== null ? new ProviderLimitError(limit) : err;
  };

  const outbox: string[] = engine.start ? [JSON.stringify(engine.start)] : [];
  const chunks: TtsChunk[] = [];
  const carry: { byte?: number } = {};
  let characters = 0;
  let ended = false;
  let cancelled = false;
  let finished = false;
  let failure: Error | undefined;
  let first = true;
  let billed = false;
  const bill = (): void => {
    if (billed) return;
    billed = true;
    if (characters > 0) engine.bill(characters);
  };
  let wake: (() => void) | null = null;
  const poke = (): void => {
    const w = wake;
    wake = null;
    w?.();
  };
  const send = (msg: object): void => {
    const line = JSON.stringify(msg);
    if (ws?.readyState === WebSocket.OPEN) ws.send(line);
    else outbox.push(line);
  };
  const fail = (err: Error): void => {
    if (finished || cancelled || failure !== undefined) return;
    failure = err;
    bill();
    ws?.terminate();
    poke();
  };
  const finish = (): void => {
    if (finished) return;
    finished = true;
    bill();
    if (engine.close && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(engine.close));
    poke();
  };

  const listen = (socket: WebSocket): void => {
    socket.on('open', () => {
      engine.logger.info(
        { ...engine.logContext, ms: engine.now() - openedAt },
        `${engine.label}: reply socket open`,
      );
      for (const line of outbox.splice(0)) socket.send(line);
    });
    socket.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString()));
      res.on('end', () => {
        const after = res.headers['retry-after'];
        fail(
          refusalFrom(
            engine.label,
            res.statusCode ?? 0,
            body,
            Array.isArray(after) ? after[0] : after,
          ),
        );
      });
    });
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      const ev = engine.read(data, isBinary);
      if (ev.kind === 'audio') {
        const pcm = samplesOf(ev.bytes, carry);
        if (pcm === null) return;
        chunks.push({ pcm, first });
        first = false;
        poke();
      } else if (ev.kind === 'done') {
        finish();
      } else if (ev.kind === 'error') {
        fail(limitOr(undefined, ev.message, engine.makeError(`${engine.label}: ${ev.message}`)));
      }
    });
    socket.on('error', (err: Error) => {
      fail(engine.makeError(`${engine.label} stream failed: ${err.message}`));
    });
    socket.on('close', (code: number, reason: Buffer) => {
      if (finished || cancelled) return;
      // A socket that closes with nothing to say was asked for nothing.
      if (ended && characters === 0) {
        finished = true;
        poke();
        return;
      }
      const said = reason.toString();
      fail(
        limitOr(
          undefined,
          said,
          engine.makeError(
            `${engine.label} closed the stream before the reply was spoken (${code}${said ? ` ${said}` : ''})`,
          ),
        ),
      );
    });
  };

  engine.headers().then(
    (headers) => {
      // Cancelled, or ended with nothing to say, while the key was on its way.
      if (cancelled || finished) return;
      ws = new WebSocket(engine.url, { headers });
      listen(ws);
    },
    (err: Error) => fail(engine.makeError(`${engine.label}: ${err.message}`)),
  );

  async function* audio(): AsyncIterableIterator<TtsChunk> {
    for (;;) {
      const chunk = chunks.shift();
      if (chunk !== undefined) {
        yield chunk;
        continue;
      }
      if (cancelled) return;
      if (failure !== undefined) throw failure;
      if (finished) return;
      await new Promise<void>((r) => (wake = r));
    }
  }

  return {
    say(sentence) {
      if (cancelled || ended || sentence.trim() === '') return;
      characters += sentence.length;
      send(engine.speak(sentence));
    },
    end() {
      if (cancelled || ended) return;
      ended = true;
      if (characters === 0) {
        // Nothing was said: there is nothing to finish.
        finished = true;
        ws?.terminate();
        poke();
        return;
      }
      send(engine.end);
    },
    async cancel() {
      if (cancelled) return;
      cancelled = true;
      chunks.length = 0;
      bill();
      ws?.terminate();
      poke();
    },
    audio: audio(),
  };
}
