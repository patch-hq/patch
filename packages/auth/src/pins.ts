// Every download of someone else's software or model, fixed to one URL and digest (spec/11
// § Release verification). The list ships inside the signed build that does the download,
// so nothing fetched from the download's own origin decides what is accepted.

import { createHash } from 'node:crypto';
import { createWriteStream, renameSync, rmSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pins from './pins.json' with { type: 'json' };
import { checkPinned } from './release.js';

export interface PinnedDownload {
  url: string;
  bytes: number;
  sha256: string;
}

export const PINS = pins;

/**
 * Stream `pin` to `dest`. The file appears there only once its bytes match the pin; on any
 * failure nothing is left behind.
 */
export async function downloadPinned(
  pin: PinnedDownload,
  dest: string,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal; onBytes?: (n: number) => void } = {},
): Promise<void> {
  const res = await (opts.fetchImpl ?? fetch)(pin.url, {
    headers: { 'accept-encoding': 'identity' },
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (!res.ok || res.body === null) throw new Error(`GET ${pin.url} → HTTP ${res.status}`);
  const partial = `${dest}.download`;
  const hash = createHash('sha256');
  let received = 0;
  try {
    await pipeline(
      Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          hash.update(chunk);
          received += chunk.length;
          opts.onBytes?.(received);
          yield chunk;
        }
      },
      createWriteStream(partial),
      ...(opts.signal ? [{ signal: opts.signal }] : []),
    );
    checkPinned(pin, hash.digest('hex'));
    renameSync(partial, dest);
  } finally {
    rmSync(partial, { force: true });
  }
}
