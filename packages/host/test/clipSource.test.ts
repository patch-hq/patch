// What an agent plays into a call is the bytes it was given, not what those bytes point at. Needs ffmpeg, which
// a CI runner does not have.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeClip } from '../src/audio/clipSource.js';
import { pcm16ToWav } from '../src/audio/whisper.js';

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
