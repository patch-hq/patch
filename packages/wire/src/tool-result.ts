// The shapes a tool result's body takes on a surface (spec/04 § History — blobs): text and image
// content blocks, or a reference to a body the replay left in the blob store.

/** Where a blob's bytes are served from. Immutable — the sha is the content. */
export function blobUrl(chatId: string, sha: string): string {
  return `/api/chats/${encodeURIComponent(chatId)}/blob/${sha}`;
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

/** Where a tool image comes from, and the box to hold for it. */
export interface ToolImageSource {
  src: string;
  width?: number | undefined;
  height?: number | undefined;
  mediaType?: string | undefined;
}

/** The address of an image content block: a blob's, or a `data:` URI while a live result still carries its bytes. */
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
    const sha = s['$blob'];
    if (typeof sha !== 'string' || chatId === null) return null;
    return { src: blobUrl(chatId, sha), width, height, mediaType };
  }
  if (s['type'] !== 'base64') return null;
  const data = s['data'];
  if (typeof data !== 'string' || data.length === 0) return null;
  return { src: `data:${mediaType};base64,${data}`, width, height, mediaType };
}

/** A result's content blocks: the bare array (live chat), inside `{ content }` (replay), or one block. */
export function resultBlocks(result: unknown): readonly unknown[] {
  if (Array.isArray(result)) return result;
  if (typeof result !== 'object' || result === null) return [];
  const content = (result as Record<string, unknown>)['content'];
  return Array.isArray(content) ? content : [result];
}
