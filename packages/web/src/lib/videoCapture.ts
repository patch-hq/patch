// Video on a call, the surface's half (spec/07 § Video on a call): open the
// camera or a screen share, and every interval downscale one frame to a JPEG
// and hand it up the call. Nothing is analysed or kept here; the server relay,
// the host and the provider only carry it.

import { VIDEO_SHARPNESS, type VideoSharpness, type VideoSource } from '@patch/wire/audio';
import { callClock } from './callClock.js';

export type CameraFacing = 'user' | 'environment';

export interface VideoMedia {
  getUserMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
  getDisplayMedia?: (c?: DisplayMediaStreamOptions) => Promise<MediaStream>;
}

/** Open the camera (front or back) or a screen or window share. Rejects when refused: no fallback. */
export async function openVideoStream(
  source: VideoSource,
  facing: CameraFacing,
  media: VideoMedia = {},
): Promise<MediaStream> {
  if (source === 'screen') {
    const get =
      media.getDisplayMedia ??
      (typeof navigator.mediaDevices?.getDisplayMedia === 'function'
        ? (c?: DisplayMediaStreamOptions) => navigator.mediaDevices.getDisplayMedia(c)
        : undefined);
    if (!get) throw new Error('This browser cannot share a screen.');
    return get({ video: true, audio: false });
  }
  const get =
    media.getUserMedia ??
    (typeof navigator.mediaDevices?.getUserMedia === 'function'
      ? (c: MediaStreamConstraints) => navigator.mediaDevices.getUserMedia(c)
      : undefined);
  if (!get) throw new Error('This browser has no camera access.');
  return get({ video: { facingMode: facing }, audio: false });
}

export interface FrameLoopOpts {
  stream: MediaStream;
  /** Read for every frame, so a change in Settings reaches a running call. */
  sharpness: () => VideoSharpness;
  intervalMs: number;
  /** One JPEG, base64 without the data-URL prefix. */
  onFrame: (jpegBase64: string) => void;
  /** The stream ended by itself (the user stopped the share in the browser's own bar). */
  onEnded: () => void;
}

/** The size a frame is drawn at: its longest side is `maxSide`, never enlarged. */
export function frameSize(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Start sending frames. Returns the function that stops them. */
export function startFrameLoop(opts: FrameLoopOpts): () => void {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = opts.stream;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas to downscale video frames with.');
  let stopped = false;
  let handle: unknown;

  const tick = (): void => {
    if (stopped) return;
    if (video.videoWidth > 0) {
      const spec = VIDEO_SHARPNESS[opts.sharpness()];
      const size = frameSize(video.videoWidth, video.videoHeight, spec.maxSide);
      canvas.width = size.width;
      canvas.height = size.height;
      ctx.drawImage(video, 0, 0, size.width, size.height);
      const url = canvas.toDataURL('image/jpeg', spec.quality);
      opts.onFrame(url.slice(url.indexOf(',') + 1));
    }
    handle = callClock.setTimeout(tick, opts.intervalMs);
  };
  const track = opts.stream.getVideoTracks()[0];
  const ended = (): void => {
    if (stopped) return;
    stop();
    opts.onEnded();
  };
  track?.addEventListener('ended', ended);
  function stop(): void {
    if (stopped) return;
    stopped = true;
    callClock.clearTimeout(handle);
    track?.removeEventListener('ended', ended);
    video.srcObject = null;
  }
  void video.play().then(() => {
    if (!stopped) tick();
  });
  return stop;
}

/** Stop every track of a stream: the camera light goes out and the share ends. */
export function stopStream(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}
