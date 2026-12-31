import type { JSX } from 'react';
import { createContext, useState } from 'react';
import { galleryOf, imagePreview } from '@patch/client';
import { PreviewViewer } from '../../../components/preview/PreviewViewer.js';
import { imageFileName } from '../../../lib/imageFileName.js';
import { thumbUrl } from '../../../lib/thumbUrl.js';
import { ServerFile } from '../../../components/ServerFile.js';

// Which chat's transcript is being drawn, for building blob URLs.
export const BlobChatIdContext = createContext<string | null>(null);

/** Where a blob's bytes are served from. Immutable — the sha is the content. */
export function blobUrl(chatId: string, sha: string): string {
  return `/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`;
}

export { formatBytes } from '@patch/wire';

/** A whole tool result left in the blob store, as replay sends it. */
export interface ToolBlobRef {
  $blob: string;
  bytes: number;
  preview: string;
}

export function asBlobRef(value: unknown): ToolBlobRef | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const sha = v['$blob'];
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) return null;
  const bytes = typeof v['bytes'] === 'number' ? v['bytes'] : 0;
  const preview = typeof v['preview'] === 'string' ? v['preview'] : '';
  return { $blob: sha, bytes, preview };
}

/** A data: URI for a value shaped like Anthropic's image content block. */
export function imageDataUri(value: unknown, chatId: string | null): ToolImageSource | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v['type'] !== 'image') return null;
  const source = v['source'];
  if (typeof source !== 'object' || source === null) return null;
  const s = source as Record<string, unknown>;
  const mediaType = s['media_type'];
  if (typeof mediaType !== 'string' || mediaType.length === 0) return null;
  const width = typeof s['width'] === 'number' ? s['width'] : undefined;
  const height = typeof s['height'] === 'number' ? s['height'] : undefined;
  if (s['type'] === 'blob') {
    // The common case since replay stopped carrying image bytes.
    const sha = s['$blob'];
    if (typeof sha !== 'string' || chatId === null) return null;
    return { src: blobUrl(chatId, sha), width, height, mediaType };
  }
  if (s['type'] !== 'base64') return null;
  const data = s['data'];
  if (typeof data !== 'string' || data.length === 0) return null;
  // Still reached by a LIVE result, which carries its bytes inline — only the logged copy is externalised.
  return { src: `data:${mediaType};base64,${data}`, width, height, mediaType };
}

/** Where a tool image comes from, and the box to hold for it. */
interface ToolImageSource {
  src: string;
  width?: number | undefined;
  height?: number | undefined;
  mediaType?: string | undefined;
}

// A tool call/result's image content block, expanded inline.
export function ToolImage({ src, width, height, mediaType }: ToolImageSource): JSX.Element {
  const [open, setOpen] = useState(false);
  // The intrinsic `width`/`height` below are what reserve the picture's box before any of its bytes arrive.
  return (
    <>
      <button
        type="button"
        className="tool-field-img-btn"
        data-testid="tool-field-image"
        aria-label="View image"
        onClick={() => setOpen(true)}
      >
        <ServerFile address={thumbUrl(src)}>
          {(thumb) => (
            <img
              className="tool-field-img"
              src={thumb}
              alt=""
              loading="lazy"
              decoding="async"
              {...(width !== undefined ? { width } : {})}
              {...(height !== undefined ? { height } : {})}
            />
          )}
        </ServerFile>
      </button>
      {open ? (
        <PreviewViewer
          gallery={galleryOf(imagePreview(src, imageFileName(mediaType ?? src)), () =>
            setOpen(false),
          )}
        />
      ) : null}
    </>
  );
}
