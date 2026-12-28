// Display-size copies of stored images (`?w=<px>` on the blob, attachment and
// artifact serve-backs). A chat shows a picture a few hundred pixels wide, so
// the browser should not download the multi-megabyte original for it; the
// lightbox asks for the URL without `?w=` and gets the original.
//
// Only still raster formats are resized. Anything else (gif would lose its
// animation, svg is already vector, video/pdf are not images) is served as it
// is — that is the type's behaviour, not an error path. A corrupt image makes
// sharp throw, and the route answers 500 rather than quietly sending the
// original.
//
// A few megabytes of file can decode to gigabytes of pixels, so an image over
// MAX_IMAGE_PIXELS is refused from its header, before any pixel is decoded, and
// only MAX_CONCURRENT_RESIZES are decoded at once; the rest wait their turn.

import sharp from 'sharp';

export const MIN_THUMB_WIDTH = 16;
export const MAX_THUMB_WIDTH = 2048;
/** 8192 x 6144: room for the 50-megapixel photos phones take (8160 x 6144). */
export const MAX_IMAGE_PIXELS = 8192 * 6144;
export const MAX_CONCURRENT_RESIZES = 2;

/** Answered as a 413 by the server's error handler. */
export class ImageTooLargeError extends Error {
  override readonly name = 'ImageTooLargeError';
}

const RESIZABLE: Record<string, 'jpeg' | 'png' | 'webp'> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export type ThumbWidth = { ok: true; width: number | undefined } | { ok: false; message: string };

/** `?w=` → a pixel width; absent means "the original". */
export function parseThumbWidth(raw: unknown): ThumbWidth {
  if (raw === undefined) return { ok: true, width: undefined };
  if (typeof raw !== 'string' || !/^\d{1,5}$/.test(raw)) {
    return { ok: false, message: 'w must be a whole number of pixels' };
  }
  const width = Number(raw);
  if (width < MIN_THUMB_WIDTH || width > MAX_THUMB_WIDTH) {
    return { ok: false, message: `w must be ${MIN_THUMB_WIDTH}-${MAX_THUMB_WIDTH}` };
  }
  return { ok: true, width };
}

export function isResizable(mime: string): boolean {
  return mime.split(';')[0]!.trim().toLowerCase() in RESIZABLE;
}

let resizing = 0;
const waiting: Array<() => void> = [];

async function withResizeSlot<T>(work: () => Promise<T>): Promise<T> {
  if (resizing < MAX_CONCURRENT_RESIZES) resizing += 1;
  // Whoever finishes hands its slot straight over, so the count stays as it is.
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else resizing -= 1;
  }
}

/**
 * The image scaled down to `width` px wide, same format; never enlarged. The
 * bytes are asked for only once it is this image's turn, so waiting holds none.
 */
export async function resizeImage(
  readBytes: () => Buffer,
  mime: string,
  width: number,
): Promise<Buffer> {
  const format = RESIZABLE[mime.split(';')[0]!.trim().toLowerCase()];
  if (!format) throw new Error(`not a resizable image type: ${mime}`);
  return withResizeSlot(async () => {
    const bytes = readBytes();
    // Reads the header only, so the limit is off here to learn the real size.
    const size = await sharp(bytes, { limitInputPixels: false }).metadata();
    if (size.width * size.height > MAX_IMAGE_PIXELS) {
      throw new ImageTooLargeError(
        `a ${size.width}x${size.height} image is too large to resize (limit ${MAX_IMAGE_PIXELS} pixels)`,
      );
    }
    return sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .toFormat(format)
      .toBuffer();
  });
}
