// Resizing must not let a small file spend the server's memory: an image over
// the pixel limit is refused, and only a few are ever decoded at once.

import { describe, it, expect, beforeAll } from 'vitest';
import sharp from 'sharp';
import { ImageTooLargeError, MAX_CONCURRENT_RESIZES, resizeImage } from '../src/image-thumb.js';

const png = (width: number, height: number): Promise<Buffer> =>
  sharp({ create: { width, height, channels: 3, background: '#c33' } })
    .png()
    .toBuffer();

describe('resizeImage', () => {
  let small: Buffer;
  beforeAll(async () => {
    small = await png(200, 100);
  });

  it('refuses an image over the pixel limit, however small its file', async () => {
    const bomb = await png(9000, 6000);
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    await expect(resizeImage(() => bomb, 'image/png', 480)).rejects.toThrow(ImageTooLargeError);
  });

  it('resizes a 50-megapixel phone photo', async () => {
    const photo = await png(8160, 6144);
    const out = await resizeImage(() => photo, 'image/png', 480);
    expect((await sharp(out).metadata()).width).toBe(480);
  });

  it('loads and decodes only a few at once, and gets to all of them', async () => {
    let loaded = 0;
    const all = Array.from({ length: MAX_CONCURRENT_RESIZES + 5 }, () =>
      resizeImage(
        () => {
          loaded += 1;
          return small;
        },
        'image/png',
        50,
      ),
    );
    expect(loaded).toBe(MAX_CONCURRENT_RESIZES);
    await Promise.all(all);
    expect(loaded).toBe(all.length);
  });

  it('a failed resize gives its turn back', async () => {
    const corrupt = Array.from({ length: MAX_CONCURRENT_RESIZES * 2 }, () =>
      resizeImage(() => Buffer.from('not an image'), 'image/png', 50),
    );
    for (const r of await Promise.allSettled(corrupt)) expect(r.status).toBe('rejected');
    const out = await resizeImage(() => small, 'image/png', 50);
    expect((await sharp(out).metadata()).width).toBe(50);
  });
});
