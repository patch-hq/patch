/** A whole tool result left in the blob store, as replay sends it. */
export interface ToolBlobRef {
  $blob: string;
  bytes: number;
  preview: string;
}

export function asBlobRef(value: unknown): ToolBlobRef | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const sha = v['$blob'];
  if (typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha)) return null;
  return {
    $blob: sha,
    bytes: typeof v['bytes'] === 'number' ? v['bytes'] : 0,
    preview: typeof v['preview'] === 'string' ? v['preview'] : '',
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ViewFileView {
  kind: 'image' | 'pdf' | 'video' | 'html' | 'file';
  /** Server-relative URL of the wrapped page (`/api/chats/:id/artifact/:aid`). */
  url: string;
  name: string;
  /** An image's real pixel size, when the host could read its header. */
  width?: number | undefined;
  height?: number | undefined;
  /** A downloadable file's size in bytes. */
  size?: number | undefined;
}

function asViewFile(v: unknown): ViewFileView | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const { kind, url, name } = v as Record<string, unknown>;
  if (kind !== 'image' && kind !== 'pdf' && kind !== 'video' && kind !== 'html' && kind !== 'file')
    return null;
  if (typeof url !== 'string' || !url.startsWith('/api/')) return null;
  if (typeof name !== 'string' || name === '') return null;
  const { width, height, size } = v as Record<string, unknown>;
  return {
    kind,
    url,
    name,
    size: typeof size === 'number' ? size : undefined,
    width: typeof width === 'number' ? width : undefined,
    height: typeof height === 'number' ? height : undefined,
  };
}

/**
 * Parse a `view_file` result: the host's small json ack, delivered either as
 * the bare content-block array (live chat) or inside `{ content }` (replay).
 */
export function viewFilePayload(result: unknown): ViewFileView | null {
  const direct = asViewFile(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asViewFile(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a `view_file` ack is always valid JSON.
    }
  }
  return null;
}

export interface LinkFileView {
  name: string;
  absPath: string;
  isDirectory: boolean;
  size?: number | undefined;
}

function asLinkFile(v: unknown): LinkFileView | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o['kind'] !== 'link') return null;
  const name = o['name'];
  const absPath = o['absPath'];
  if (typeof name !== 'string' || name === '') return null;
  if (typeof absPath !== 'string' || absPath === '') return null;
  return {
    name,
    absPath,
    isDirectory: o['isDirectory'] === true,
    size: typeof o['size'] === 'number' ? o['size'] : undefined,
  };
}

/** Parse a `link_file` result: the host's json ack, bare or in content blocks. */
export function linkFilePayload(result: unknown): LinkFileView | null {
  const direct = asLinkFile(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asLinkFile(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block — a `link_file` ack is always valid JSON.
    }
  }
  return null;
}

/** A `{ id, label }` delegate-create ack, however the tool layer wrapped it. */
export function delegateAckPayload(result: unknown): { id: string; label: string } | null {
  const asAck = (v: unknown): { id: string; label: string } | null => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const id = (v as Record<string, unknown>)['id'];
    const label = (v as Record<string, unknown>)['label'];
    return typeof id === 'string' && id !== '' && typeof label === 'string' && label !== ''
      ? { id, label }
      : null;
  };
  const direct = asAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block.
    }
  }
  return null;
}

/** The still-running child a not-yet-answered `patch_agent` call started. */
export function liveDelegateForCall(
  updates: Record<string, { label: string; status: string }>,
  args: Record<string, unknown>,
): { id: string; label: string } | null {
  const title = typeof args['title'] === 'string' ? args['title'].trim() : '';
  const prompt =
    typeof args['prompt'] === 'string' ? args['prompt'].replace(/\s+/g, ' ').trim() : '';
  for (const [id, d] of Object.entries(updates)) {
    if (d.status !== 'running' && d.status !== 'awaiting-permission') continue;
    const stem = d.label.replace(/…$/, '').trim();
    if (title !== '' ? d.label === title : stem !== '' && prompt.startsWith(stem)) {
      return { id, label: d.label };
    }
  }
  return null;
}

/** The line the host writes where a restart cut a turn off (spec/12 § Continue). */
export const INTERRUPTION_LINE = 'Turn interrupted by restart';
