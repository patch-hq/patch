/** What `view_file` hands back: where the file is served from, and what it is. */
export interface ViewFileView {
  kind: 'image' | 'pdf' | 'audio' | 'video' | 'html' | 'file';
  /** Server-relative address (`/api/chats/:id/artifact/:aid`). */
  url: string;
  name: string;
  /** An image's real pixel size, so its box is held before it loads. */
  width?: number | undefined;
  height?: number | undefined;
  /** A downloadable file's size in bytes. */
  size?: number | undefined;
  /** A `file`'s preview page, when the host could build one. */
  previewUrl?: string | undefined;
  /** Why a previewable file has no preview. */
  previewError?: string | undefined;
  /** Where the file sits on the host's disk. */
  absPath?: string | undefined;
}

/** What `link_file` hands back: a place on the host's disk, nothing uploaded. */
export interface LinkFileView {
  name: string;
  absPath: string;
  isDirectory: boolean;
  size?: number | undefined;
  previewUrl?: string | undefined;
  previewError?: string | undefined;
}

type Fields = Record<string, unknown>;

const VIEW_KINDS: ReadonlySet<unknown> = new Set<ViewFileView['kind']>([
  'image',
  'pdf',
  'audio',
  'video',
  'html',
  'file',
]);

const numberIn = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const stringIn = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;
const servedIn = (v: unknown): string | undefined => {
  const address = stringIn(v);
  return address?.startsWith('/api/') ? address : undefined;
};

/** A tool's json ack, however it arrived: bare, as content blocks (live), or inside `{ content }` (replay). */
function ackIn<T>(result: unknown, read: (fields: Fields) => T | null): T | null {
  if (typeof result !== 'object' || result === null) return null;
  const direct = Array.isArray(result) ? null : read(result as Fields);
  if (direct) return direct;
  const content = Array.isArray(result) ? result : (result as Fields)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    const text = (block as Fields | null)?.['text'];
    if (typeof text !== 'string') continue;
    let said: unknown;
    try {
      said = JSON.parse(text);
    } catch {
      continue;
    }
    const ack = typeof said === 'object' && said !== null ? read(said as Fields) : null;
    if (ack) return ack;
  }
  return null;
}

export function viewFilePayload(result: unknown): ViewFileView | null {
  return ackIn(result, (v) => {
    const url = servedIn(v['url']);
    const name = stringIn(v['name']);
    if (!VIEW_KINDS.has(v['kind']) || url === undefined || name === undefined) return null;
    return {
      kind: v['kind'] as ViewFileView['kind'],
      url,
      name,
      width: numberIn(v['width']),
      height: numberIn(v['height']),
      size: numberIn(v['size']),
      previewUrl: servedIn(v['previewUrl']),
      previewError: stringIn(v['previewError']),
      absPath: stringIn(v['absPath']),
    };
  });
}

export function linkFilePayload(result: unknown): LinkFileView | null {
  return ackIn(result, (v) => {
    const name = stringIn(v['name']);
    const absPath = stringIn(v['absPath']);
    if (v['kind'] !== 'link' || name === undefined || absPath === undefined) return null;
    return {
      name,
      absPath,
      isDirectory: v['isDirectory'] === true,
      size: numberIn(v['size']),
      previewUrl: servedIn(v['previewUrl']),
      previewError: stringIn(v['previewError']),
    };
  });
}
