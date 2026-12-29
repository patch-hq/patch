// What an agent plays into a call is the bytes it was given, not what those bytes point at. Decoding needs ffmpeg,
// which a CI runner does not have.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { publicFetch } from '@patch/wire/public-fetch';
import { decodeClip, fetchClip } from '../src/audio/clipSource.js';
import { pcm16ToWav } from '../src/audio/whisper.js';

vi.mock('@patch/wire/public-fetch', () => ({ publicFetch: vi.fn() }));

it('stops taking a clip once it is past the limit, whatever size it says it is', async () => {
  const MB = 1024 * 1024;
  const stopped = vi.fn();
  let sent = 0;
  const clip = new ReadableStream<Uint8Array>({
    pull: (to) => {
      sent += MB;
      if (sent > 80 * MB) to.close();
      else to.enqueue(new Uint8Array(MB));
    },
    cancel: stopped,
  });
  vi.mocked(publicFetch).mockResolvedValueOnce(
    new Response(clip, { headers: { 'content-length': '10' } }),
  );
  await expect(fetchClip('https://clips.example/a.mp3')).rejects.toThrow('larger than 50 MB');
  expect(stopped).toHaveBeenCalled();
  expect(sent).toBeLessThan(55 * MB);
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

it.skipIf(!hasFfmpeg)('plays a sound, and not a file a playlist names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'patch-clip-'));
  try {
    const wav = pcm16ToWav(new Int16Array(24_000).fill(1000), 24_000);
    expect((await decodeClip(wav)).length).toBe(24_000);
    const file = join(dir, 'private.wav');
    writeFileSync(file, wav);
    for (const playlist of [
      `ffconcat version 1.0\nfile '${file}'\n`,
      `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nfile://${file}\n#EXT-X-ENDLIST\n`,
    ]) {
      await expect(decodeClip(Buffer.from(playlist))).rejects.toThrow('could not decode');
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});
