import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import sharp from 'sharp';

/** 8192 x 6144: room for the 50-megapixel photos phones take (8160 x 6144). */
const MAX_PIXELS = 8192 * 6144;

/** The widths drawn: one asked for between two gets the wider, so an image is decoded a few times at most. */
const WIDTHS = [320, 480, 720, 960, 1440, 2048];

/** The last images drawn, oldest first. */
const drawn = new Map<string, Promise<Buffer>>();
const MAX_DRAWN = 16;

let last: Promise<unknown> = Promise.resolve();

const versionOf = (image: Buffer | string): string => {
  if (typeof image !== 'string') return createHash('sha256').update(image).digest('hex');
  const { mtimeMs, size } = statSync(image);
  return `${image}|${mtimeMs}|${size}`;
};

/**
 * An image (its bytes, or the path of its file) scaled down to about `width` px wide, never enlarged.
 * One at a time: a single image within MAX_PIXELS can take half a gigabyte to decode.
 */
export function resizeImage(
  image: Buffer | string,
  format: 'jpeg' | 'png' | 'webp',
  asked: number,
): Promise<Buffer> {
  const width = WIDTHS.find((w) => w >= asked) ?? WIDTHS.at(-1)!;
  const key = `${versionOf(image)}|${format}|${width}`;
  const had = drawn.get(key);
  if (had) return had;
  const resized = last.then(() =>
    sharp(image, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .toFormat(format)
      .toBuffer(),
  );
  last = resized.catch(() => drawn.delete(key));
  drawn.set(key, resized);
  if (drawn.size > MAX_DRAWN) drawn.delete(drawn.keys().next().value!);
  return resized;
}

export const isTooLarge = (err: unknown): err is Error =>
  err instanceof Error && err.message === 'Input image exceeds pixel limit';

/** sharp's message for bytes it cannot decode: a truncated file, a corrupt header, or not an image at all. */
export const isUnreadable = (err: unknown): err is Error =>
  err instanceof Error &&
  /^Input (file|buffer) (has corrupt header|contains unsupported image format|is corrupt)|premature end of JPEG|corrupt header/i.test(
    err.message,
  );
