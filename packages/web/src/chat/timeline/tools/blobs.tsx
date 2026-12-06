import type { JSX } from 'react';
import { createContext, useState } from 'react';
import { ImageLightbox, imageDownloadName } from '../../../components/ImageLightbox.js';
import { thumbUrl } from '../../../lib/thumbUrl.js';

// Which chat's transcript is being drawn, for building blob URLs.
//
// Replay sends tool output as a REFERENCE, never a body (spec/04 § History —
// blobs), so a row that wants its picture or its result has to know the chat
// to fetch it under. Carried in context rather than threaded as a prop
// through every nesting level of ToolFields, which recurses arbitrarily deep.
export const BlobChatIdContext = createContext<string | null>(null);

/** Where a blob's bytes are served from. Immutable — the sha is the content. */
export function blobUrl(chatId: string, sha: string): string {
  return `/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`;
}

/** Bytes as something a person reads at a glance. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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

/**
 * A data: URI for a value shaped like Anthropic's image content block
 * (`{ type: 'image', source: { type: 'base64', media_type, data } }`), or
 * `null` if `value` isn't one. This is the shape a tool result's content
 * carries when e.g. `Read` loads an image file — the only image shape any
 * tool call/result currently produces, so nothing else is treated as one.
 * Matches the `image` variant of `@patch/wire`'s `ChatToolResultContentBlock`
 * (see the doc comment on `ChatToolResultEvent.result`) — checked
 * field-by-field here rather than parsed against that type directly, since a
 * real image block may carry extra fields (e.g. `cache_control`) that must
 * not stop it from being recognised.
 */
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
    // The common case since replay stopped carrying image bytes: the browser
    // streams the picture itself, on its own schedule, and caches it for good.
    const sha = s['$blob'];
    if (typeof sha !== 'string' || chatId === null) return null;
    return { src: blobUrl(chatId, sha), width, height, mediaType };
  }
  if (s['type'] !== 'base64') return null;
  const data = s['data'];
  if (typeof data !== 'string' || data.length === 0) return null;
  // Still reached by a LIVE result, which carries its bytes inline — only the
  // logged copy is externalised.
  return { src: `data:${mediaType};base64,${data}`, width, height, mediaType };
}

/** Where a tool image comes from, and the box to hold for it. */
interface ToolImageSource {
  src: string;
  width?: number | undefined;
  height?: number | undefined;
  mediaType?: string | undefined;
}

// A tool call/result's image content block, expanded inline: same
// click-to-zoom in-app lightbox as a message's own image attachments
// (`MessageAttachments`/`ImageLightbox`), so an image renders identically
// whether the user attached it or a tool call produced it.
export function ToolImage({ src, width, height, mediaType }: ToolImageSource): JSX.Element {
  const [open, setOpen] = useState(false);
  // The intrinsic `width`/`height` below are what reserve the picture's box
  // before any of its bytes arrive (with `max-width: 100%; height: auto` in
  // index.css). Without them a transcript full of images shoves itself around
  // as each one lands — which is half of what "it scrolls through the
  // messages one by one" actually looks like.
  return (
    <>
      <button
        type="button"
        className="tool-field-img-btn"
        data-testid="tool-field-image"
        aria-label="View image"
        onClick={() => setOpen(true)}
      >
        <img
          className="tool-field-img"
          src={thumbUrl(src)}
          alt=""
          loading="lazy"
          decoding="async"
          {...(width !== undefined ? { width } : {})}
          {...(height !== undefined ? { height } : {})}
        />
      </button>
      {open ? (
        <ImageLightbox
          url={src}
          alt="Tool image"
          downloadName={mediaType ? imageDownloadName(mediaType) : undefined}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
