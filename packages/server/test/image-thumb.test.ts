import { it, expect } from 'vitest';
import sharp from 'sharp';
import { resizeImage } from '../src/image-thumb.js';

it('resizes one image at a time, and a corrupt one does not stop the rest', async () => {
  // A colour of its own each time: a retry with an image already drawn would draw nothing.
  const background = { r: Date.now() % 256, g: (Date.now() >> 8) % 256, b: 0 };
  const photo = await sharp({ create: { width: 2000, height: 2000, channels: 3, background } })
    .png()
    .toBuffer();
  let most = 0;
  const watch = setInterval(() => {
    most = Math.max(most, sharp.counters().process);
  }, 1);
  const results = await Promise.allSettled(
    [Buffer.from('corrupt'), photo, photo, photo, photo].map((b, i) =>
      resizeImage(b, 'png', [320, 320, 480, 720, 960][i]!),
    ),
  );
  clearInterval(watch);
  expect(results.map((r) => r.status)).toEqual(['rejected', ...Array(4).fill('fulfilled')]);
  expect(most).toBe(1);
});

it('draws an image a few times at most, whatever widths are asked for', async () => {
  const photo = await sharp({ create: { width: 900, height: 9, channels: 3, background: '#3c3' } })
    .png()
    .toBuffer();
  const drawn = await Promise.all(
    Array.from({ length: 300 }, (_, i) => resizeImage(Buffer.from(photo), 'png', 20 + i)),
  );
  expect(new Set(drawn).size).toBe(1);
  expect((await sharp(drawn[0]).metadata()).width).toBe(320);
  await expect(resizeImage(Buffer.from('torn'), 'png', 320)).rejects.toThrow();
  await expect(resizeImage(Buffer.from('torn'), 'png', 320)).rejects.toThrow();
});
