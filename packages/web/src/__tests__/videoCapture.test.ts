import { describe, expect, it, vi } from 'vitest';
import { VIDEO_SHARPNESS } from '@patch/wire/audio';
import { frameSize, openVideoStream } from '../lib/videoCapture.js';

describe('frameSize', () => {
  it('scales the longest side down to the sharpness limit, keeping the shape', () => {
    expect(frameSize(1920, 1080, VIDEO_SHARPNESS.low.maxSide)).toEqual({ width: 640, height: 360 });
    expect(frameSize(1080, 1920, VIDEO_SHARPNESS.low.maxSide)).toEqual({ width: 360, height: 640 });
  });
  it('never enlarges a small frame', () => {
    expect(frameSize(320, 240, 640)).toEqual({ width: 320, height: 240 });
  });
  it('high is sharper than low', () => {
    expect(VIDEO_SHARPNESS.high.maxSide).toBeGreaterThan(VIDEO_SHARPNESS.low.maxSide);
  });
});

describe('openVideoStream', () => {
  it('opens the front or back camera by facing mode, with no audio', async () => {
    const getUserMedia = vi.fn(async () => ({}) as MediaStream);
    await openVideoStream('camera', 'environment', { getUserMedia });
    expect(getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: 'environment' },
      audio: false,
    });
  });
  it('opens a screen share with no audio', async () => {
    const getDisplayMedia = vi.fn(async () => ({}) as MediaStream);
    await openVideoStream('screen', 'user', { getDisplayMedia });
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
  });
  it('a refusal is not swallowed', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error('Permission denied');
    });
    await expect(openVideoStream('camera', 'user', { getUserMedia })).rejects.toThrow(
      'Permission denied',
    );
  });
});
