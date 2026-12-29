import { publicFetch } from '@patch/wire/public-fetch';
import type { SizeLimit } from '../chatFiles.js';
import { decodeWithFfmpeg } from './ffmpegDecode.js';
import { CLIP_SAMPLE_RATE } from './callClips.js';

export const CLIP_FILE: SizeLimit = { label: 'audio', max: 50 * 1024 * 1024 };
const MAX_CLIP_SECONDS = 120;

export const isClipUrl = (source: string): boolean => /^https?:\/\//i.test(source);

/** What is at an address an agent named, which is only ever one on the public internet. */
export async function fetchClip(url: string): Promise<Buffer> {
  const res = await publicFetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const declared = Number(res.headers.get('content-length'));
  if (declared > CLIP_FILE.max) throw new Error(`${url} is larger than 50 MB`);
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > CLIP_FILE.max) throw new Error(`${url} is larger than 50 MB`);
  return body;
}

/** An audio file's bytes, as the 24 kHz mono PCM a call plays. */
export async function decodeClip(bytes: Buffer): Promise<Int16Array> {
  const pcm = await decodeWithFfmpeg(bytes, CLIP_SAMPLE_RATE);
  if (pcm.length === 0) throw new Error('it holds no audio');
  if (pcm.length > MAX_CLIP_SECONDS * CLIP_SAMPLE_RATE) {
    throw new Error(`it is longer than ${MAX_CLIP_SECONDS} seconds`);
  }
  return pcm;
}
