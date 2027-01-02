// A reply that stays open and gives its answers as server-sent events.

import { PassThrough } from 'node:stream';
import type { FastifyReply } from 'fastify';

/** Under the minute or so that a proxy keeps a silent connection open. */
const BEAT_MS = 25_000;

/**
 * Sends what `open` tells until it ends, the client goes, or the client is too slow to take it. `open` resolves to
 * what stops it; while it has told nothing it may reject, and nothing is sent.
 */
export async function eventStream(
  reply: FastifyReply,
  open: (tell: (data: object) => void, end: () => void) => Promise<() => void>,
): Promise<FastifyReply> {
  const stream = new PassThrough({ highWaterMark: 1024 * 1024 });
  const tell = (data: object): void => {
    if (stream.writableEnded || stream.destroyed) return;
    if (!stream.write(`data: ${JSON.stringify(data)}\n\n`)) stream.destroy();
  };
  const stop = await open(tell, () => stream.end());
  const beat = setInterval(() => {
    if (!stream.writableEnded) stream.write(':\n\n');
  }, BEAT_MS);
  beat.unref();
  const over = (): void => {
    clearInterval(beat);
    stop();
  };
  stream.once('close', over);
  reply.raw.once('close', () => stream.destroy());
  if (reply.raw.destroyed) stream.destroy();
  return reply
    .header('content-type', 'text/event-stream')
    .header('cache-control', 'no-store')
    .header('x-accel-buffering', 'no')
    .send(stream);
}
