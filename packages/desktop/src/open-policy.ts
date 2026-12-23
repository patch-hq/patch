// What "Open file" may hand to the operating system (spec/05 § Calls from a page
// into the app). The page can write files and name any path, so only a document
// that cannot run code is opened. Electron-free, so it tests under plain node.

import { realpathSync, statSync } from 'node:fs';
import { extname } from 'node:path';

/** Not here on purpose: SVG, HTML, and office formats that can carry macros. */
const INERT_EXTENSIONS = new Set(
  [
    ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif'],
    ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aif', 'aiff'],
    ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'],
    ['pdf', 'txt', 'md', 'csv', 'docx', 'xlsx', 'pptx'],
  ]
    .flat()
    .map((ext) => `.${ext}`),
);

/**
 * The real file behind `path` when it is safe to open, or null when it may only
 * be shown in its folder. A link is judged by what it points at.
 */
export function openableFile(path: string): string | null {
  const real = realpathSync(path);
  if (!statSync(real).isFile()) return null;
  return INERT_EXTENSIONS.has(extname(real).toLowerCase()) ? real : null;
}
