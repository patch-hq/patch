import sharp from 'sharp';

/** 8192 x 6144: room for the 50-megapixel photos phones take (8160 x 6144). */
const MAX_PIXELS = 8192 * 6144;

let last: Promise<unknown> = Promise.resolve();

/**
 * An image (its bytes, or the path of its file) scaled down to `width` px wide, never enlarged.
 * One at a time: a single image within MAX_PIXELS can take half a gigabyte to decode.
 */
export function resizeImage(
  image: Buffer | string,
  format: 'jpeg' | 'png' | 'webp',
  width: number,
): Promise<Buffer> {
  const resized = last.then(() =>
    sharp(image, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .toFormat(format)
      .toBuffer(),
  );
  last = resized.catch(() => undefined);
  return resized;
}

export const isTooLarge = (err: unknown): err is Error =>
  err instanceof Error && err.message === 'Input image exceeds pixel limit';
