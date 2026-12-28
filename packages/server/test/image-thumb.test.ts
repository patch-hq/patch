import { it, expect } from 'vitest';
import sharp from 'sharp';
import { resizeImage } from '../src/image-thumb.js';

it('resizes one image at a time, and a corrupt one does not stop the rest', async () => {
  const photo = await sharp({
    create: { width: 2000, height: 2000, channels: 3, background: '#c33' },
  })
    .png()
    .toBuffer();
  let most = 0;
  const watch = setInterval(() => {
    const { queue, process } = sharp.counters();
    most = Math.max(most, queue + process);
  }, 1);
  const results = await Promise.allSettled(
    [Buffer.from('corrupt'), photo, photo, photo, photo].map((b) => resizeImage(b, 'png', 50)),
  );
  clearInterval(watch);
  expect(results.map((r) => r.status)).toEqual(['rejected', ...Array(4).fill('fulfilled')]);
  expect(most).toBe(1);
});
