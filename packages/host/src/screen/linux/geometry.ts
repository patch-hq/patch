export interface Size {
  width: number;
  height: number;
}

/** The size that fits `maxSide` on the longer side, keeping the aspect; never enlarges. */
export function scaleToFit(width: number, height: number, maxSide: number): Size {
  if (!(width > 0) || !(height > 0)) throw new Error(`screen size ${width}×${height} is not valid`);
  const longer = Math.max(width, height);
  if (longer <= maxSide) return { width, height };
  const f = maxSide / longer;
  return { width: Math.max(1, Math.round(width * f)), height: Math.max(1, Math.round(height * f)) };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from a PNG's IHDR; throws when the bytes are not a PNG. */
export function pngSize(png: Buffer): Size {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('the screen capture did not return a PNG image');
  }
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}
