// The phone camera's frames (spec/07 § Video on a call): which of the camera's
// picture sizes to ask for, so a frame is born small and needs no downscale.

import { MAX_VIDEO_FRAME_BASE64 } from '@patch/wire/audio';

/**
 * The picture size nearest what the sharpness wants: the smallest whose longest
 * side is at least `maxSide`, else the largest the camera has. Sizes are
 * `WIDTHxHEIGHT` as the camera lists them. Throws on a camera that lists none.
 */
export function pickPictureSize(sizes: readonly string[], maxSide: number): string {
  const parsed = sizes
    .map((s) => {
      const m = /^(\d+)x(\d+)$/.exec(s);
      return m ? { size: s, side: Math.max(Number(m[1]), Number(m[2])) } : null;
    })
    .filter((s): s is { size: string; side: number } => s !== null)
    .sort((a, b) => a.side - b.side);
  if (parsed.length === 0) throw new Error('The camera lists no picture sizes.');
  return (parsed.find((s) => s.side >= maxSide) ?? parsed[parsed.length - 1]!).size;
}

/** True when a frame is small enough for the call to carry; a larger one is a bug to say, never to send. */
export function frameFits(base64: string): boolean {
  return base64.length <= MAX_VIDEO_FRAME_BASE64;
}
