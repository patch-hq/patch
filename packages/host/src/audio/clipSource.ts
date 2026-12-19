import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { decodeWithFfmpeg } from './ffmpegDecode.js';
import { CLIP_SAMPLE_RATE } from './callClips.js';

export const MAX_CLIP_BYTES = 50 * 1024 * 1024;
export const MAX_CLIP_SECONDS = 120;

export class ClipSourceError extends Error {}

async function readSource(source: string): Promise<Buffer> {
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(source, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new ClipSourceError(`${source} answered ${res.status}`);
    const declared = Number(res.headers.get('content-length'));
    if (declared > MAX_CLIP_BYTES) throw new ClipSourceError(`${source} is larger than 50 MB`);
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_CLIP_BYTES) throw new ClipSourceError(`${source} is larger than 50 MB`);
    return body;
  }
  if (!isAbsolute(source)) {
    throw new ClipSourceError('source must be an absolute file path or an http(s) URL');
  }
  const info = await stat(source).catch(() => undefined);
  if (info === undefined || !info.isFile()) throw new ClipSourceError(`no file at ${source}`);
  if (info.size > MAX_CLIP_BYTES) throw new ClipSourceError(`${source} is larger than 50 MB`);
  return readFile(source);
}

/** An audio file on this host or at a URL, as the 24 kHz mono PCM a call plays. */
export async function loadClip(source: string): Promise<Int16Array> {
  const pcm = await decodeWithFfmpeg(await readSource(source), CLIP_SAMPLE_RATE);
  if (pcm.length === 0) throw new ClipSourceError(`${source} holds no audio`);
  if (pcm.length > MAX_CLIP_SECONDS * CLIP_SAMPLE_RATE) {
    throw new ClipSourceError(`${source} is longer than ${MAX_CLIP_SECONDS} seconds`);
  }
  return pcm;
}
