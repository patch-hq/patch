import { spawn } from 'node:child_process';

/** Any audio ffmpeg can read, decoded to mono 16-bit PCM at `sampleRate`. */
export function decodeWithFfmpeg(audio: Buffer, sampleRate: number): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      'ffmpeg',
      [
        '-v',
        'error',
        // A playlist is not followed: it can name this host's files and network.
        '-protocol_whitelist',
        'pipe',
        '-i',
        'pipe:0',
        '-f',
        's16le',
        '-ar',
        String(sampleRate),
        '-ac',
        '1',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const out: Buffer[] = [];
    let err = '';
    proc.stdout.on('data', (b: Buffer) => out.push(b));
    proc.stderr.on('data', (b: Buffer) => (err += b.toString()));
    proc.on('error', (e) =>
      reject(new Error(`reading this audio needs ffmpeg, and it could not be run: ${e.message}`)),
    );
    proc.on('close', (code) => {
      if (code !== 0)
        return reject(new Error(`ffmpeg could not decode the audio (exit ${code}): ${err.trim()}`));
      const buf = Buffer.concat(out);
      resolve(new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2)).slice());
    });
    proc.stdin.on('error', () => undefined);
    proc.stdin.end(audio);
  });
}
