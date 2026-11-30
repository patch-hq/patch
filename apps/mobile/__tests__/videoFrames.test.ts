import { describe, expect, it } from 'vitest';
import { MAX_VIDEO_FRAME_BASE64, VIDEO_SHARPNESS } from '@patch/wire/audio';
import { frameFits, pickPictureSize } from '../src/lib/videoFrames';

const sizes = ['4000x3000', '1920x1080', '1280x720', '640x480', '320x240', 'auto'];

describe('pickPictureSize', () => {
  it('low takes the smallest size that still covers its longest side', () => {
    expect(pickPictureSize(sizes, VIDEO_SHARPNESS.low.maxSide)).toBe('640x480');
  });
  it('high takes the smallest size at or over its longest side', () => {
    expect(pickPictureSize(sizes, VIDEO_SHARPNESS.high.maxSide)).toBe('1920x1080');
  });
  it('a camera with nothing big enough gives its largest', () => {
    expect(pickPictureSize(['320x240', '640x480'], 1568)).toBe('640x480');
  });
  it('ignores entries that are not sizes', () => {
    expect(pickPictureSize(['auto', '800x600'], 640)).toBe('800x600');
  });
  it('a camera that lists no sizes is an error, not a guess', () => {
    expect(() => pickPictureSize(['auto'], 640)).toThrow(/no picture sizes/);
  });
});

describe('frameFits', () => {
  it('accepts a frame up to the limit and refuses one over it', () => {
    expect(frameFits('a'.repeat(MAX_VIDEO_FRAME_BASE64))).toBe(true);
    expect(frameFits('a'.repeat(MAX_VIDEO_FRAME_BASE64 + 1))).toBe(false);
  });
});
