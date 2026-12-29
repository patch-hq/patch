import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  oneLine,
  type AttachmentKind,
  type AttachmentRef,
  type ChatMessageEvent,
  type WireEvent,
} from '@patch/wire';
import { writeFileAtomicSync } from './atomicWrite.js';
import { attachmentsDirFor } from './chatMove.js';

/** `store` or `remove` was asked about a chat that doesn't exist. */
export class AttachmentChatNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentChatNotFoundError';
  }
}

/** Metadata for a stored attachment (spec § Composer). */
export interface StoredAttachment {
  path: string;
}

/**
 * On-disk filename for a stored attachment: `<id>-<sanitized name>`. The id is a
 * ULID the server minted, and one that is not a plain word is refused; the name is
 * sanitized to a basename. So neither can lead out of the attachments dir.
 * Deterministic, so the path can be reconstructed at send time.
 */
export function attachmentFileName(id: string, name: string): string {
  if (!/^[\w-]+$/.test(id)) throw new Error('not an attachment id');
  /* v8 ignore next -- String.split() always returns >=1 element, so .pop() is never undefined; the `?? name` fallback is unreachable defensive code. */
  const base = name.split(/[/\\]/).pop() ?? name;
  let safe = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_') || 'file';
  // A file name is at most 255 bytes, and `safe` is ASCII by now. Only a name too
  // long to store at all is shortened (keeping its extension), so every name that
  // has ever been stored still resolves to the same file.
  const room = 255 - id.length - 1;
  if (safe.length > room) {
    const ext = /\.[A-Za-z0-9]{1,16}$/.exec(safe)?.[0] ?? '';
    safe = safe.slice(0, room - ext.length) + ext;
  }
  return `${id}-${safe}`;
}

/**
 * Header line that opens the attachment block folded into a user turn's prompt.
 * Human-readable so Claude reads the files by path, but stable and host-parseable
 * so replay can lift the refs back out and never draws the block as transcript text.
 */
export const ATTACHMENT_BLOCK_HEADER = '[Attachments]';

/** One line whatever the name holds: a line break in it would end the block and start text that reads as the user's. */
export function attachmentLine(kind: AttachmentKind, path: string, name: string): string {
  return `- ${kind}: ${path} (${oneLine(name, '_')})`;
}

/**
 * Every attachment ever stored for a chat folder, keyed by ref id, at
 * `<attachments dir>/manifest.json`. Replay reads it to rebuild the full ref
 * (the `mimeType` is not in the prompt block).
 */
type AttachmentManifest = Record<string, AttachmentRef>;

function manifestPathFor(attachDir: string): string {
  return join(attachDir, 'manifest.json');
}

function readManifest(attachDir: string): AttachmentManifest {
  const path = manifestPathFor(attachDir);
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (typeof parsed === 'object' && parsed !== null) return parsed as AttachmentManifest;
  } catch {
    // A corrupt manifest is not fatal to replay: the block parser rebuilds refs from the line itself.
    return {};
  }
  return {};
}

/** The manifest is shared by every chat in the folder; a torn in-place write dropped every earlier entry. */
function writeManifest(dir: string, manifest: AttachmentManifest): void {
  writeFileAtomicSync(manifestPathFor(dir), JSON.stringify(manifest));
}

function writeManifestEntry(dir: string, ref: AttachmentRef): void {
  const manifest = readManifest(dir);
  manifest[ref.id] = ref;
  writeManifest(dir, manifest);
}

function removeManifestEntry(attachDir: string, id: string): void {
  const manifest = readManifest(attachDir);
  if (!(id in manifest)) return;
  delete manifest[id];
  writeManifest(attachDir, manifest);
}

/**
 * Extract the attachment ids + parsed shape out of a persisted user message's
 * appended `[Attachments]` block, and return the message text with the block
 * stripped. Returns `null` when there is no block, so the caller leaves the
 * message untouched. The block is always a suffix, so we anchor on the LAST
 * header occurrence.
 */
export function parseAttachmentBlock(content: string): {
  text: string;
  parsed: { id: string; name: string; kind: AttachmentKind }[];
} | null {
  const idx = content.lastIndexOf(`${ATTACHMENT_BLOCK_HEADER}\n`);
  if (idx < 0) return null;
  const body = content.slice(idx + ATTACHMENT_BLOCK_HEADER.length + 1);
  // The trailing `(<name>)` is the DISPLAY filename, which can itself contain
  // parentheses — duplicate-download / screenshot naming produces `photo
  // (1).jpg`, `Screenshot (2).png`, etc. An `[^)]*` name group rejects those,
  // making the whole line un-parseable → the block leaked into the bubble as
  // raw text and the image VANISHED on replay (patch/todo.md — "image being
  // passed along properly"). `(.*)` tolerates a `)` in the name; the attachment
  // id is taken from the sanitized path basename (never a space or paren — see
  // `attachmentFileName`), so the path group ends at the first space after
  // its last separator — a greedy `(.+)` would swallow `photo ` out of
  // `(photo (1).jpg)` and leave a manifest-less chat naming it `1).jpg`.
  const lineRe = /^- (image|file): (.+[/\\][^\s/\\]+) \((.*)\)$/;
  const parsed: { id: string; name: string; kind: AttachmentKind }[] = [];
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    if (line.length === 0) continue;
    const m = lineRe.exec(line);
    if (!m) return null; // Not our block after all — leave the message intact.
    const kind = m[1] as AttachmentKind;
    /* v8 ignore next -- `m[2]` is the mandatory `(.+)` group; once the regex has matched, it is always a defined (>=1 char) string, so the `?? ''` fallback is unreachable defensive code. */
    const path = m[2] ?? '';
    /* v8 ignore next -- `m[3]` is the `(.*)` group; a successful match always defines it (possibly as ''), so the `?? ''` fallback is unreachable defensive code. */
    const name = m[3] ?? '';
    /* v8 ignore next -- `path` is non-empty (see above), so String.split() always returns >=1 element and .pop() is never undefined; the `?? ''` fallback is unreachable defensive code. */
    const fileName = (path.split(/[/\\]/).pop() ?? '').trim();
    /* v8 ignore next -- String.split() on any string (including '') always returns >=1 element, so `[0]` is never undefined; the `?? ''` fallback is unreachable defensive code. */
    const id = fileName.split('-')[0] ?? '';
    if (id.length === 0) return null;
    parsed.push({ id, name, kind });
  }
  if (parsed.length === 0) return null;
  // Strip the block (and the blank-line separator before it, if any).
  let text = content.slice(0, idx);
  text = text.replace(/\n+$/, '');
  return { text, parsed };
}

import type { ChatPart } from './chat/context.js';
import { patchHomeOf } from './meta.js';

export type ChatAttachmentsHost = ChatPart;

/** Composer attachments: stored under the host's own state dir, never the user's project folder. */
export class ChatAttachments {
  constructor(private readonly host: ChatAttachmentsHost) {}

  private dirFor(chatId: string): string {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new AttachmentChatNotFoundError(`chat not found: ${chatId}`);
    return attachmentsDirFor(join(patchHomeOf(this.host.metaStore), 'attachments'), state.folder);
  }

  /**
   * Persist an attachment before the turn that references it is sent, plus its
   * manifest entry, so replay can rebuild the ref. Throws on an unknown chat.
   */
  store(opts: {
    chatId: string;
    id: string;
    name: string;
    mimeType: string;
    kind: AttachmentKind;
    bytes: Buffer;
  }): StoredAttachment {
    const dir = this.dirFor(opts.chatId);
    const target = join(dir, attachmentFileName(opts.id, opts.name));
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, opts.bytes);
    writeManifestEntry(dir, {
      id: opts.id,
      name: opts.name,
      mimeType: opts.mimeType,
      kind: opts.kind,
    });
    this.host.logger.info(
      { chatId: opts.chatId, id: opts.id, bytes: opts.bytes.byteLength, path: target },
      'attachment stored',
    );
    return { path: target };
  }

  /**
   * Free a composer-draft attachment removed before it was ever sent. A missing
   * file is already the desired end state. Throws on an unknown chat.
   */
  remove(opts: { chatId: string; id: string; name: string }): void {
    const dir = this.dirFor(opts.chatId);
    const target = join(dir, attachmentFileName(opts.id, opts.name));
    try {
      rmSync(target, { force: true });
    } catch (err) {
      // The server doesn't fail the surface's already-completed removal over this.
      this.host.logger.warn(
        { chatId: opts.chatId, id: opts.id, err: (err as Error).message },
        'attachment delete: file removal failed',
      );
    }
    removeManifestEntry(dir, opts.id);
    this.host.logger.info({ chatId: opts.chatId, id: opts.id, path: target }, 'attachment deleted');
  }

  /**
   * Rebuild structured attachment refs on replay: Claude Code's JSONL only has the
   * user turn's text, including the appended `[Attachments]` block. The refs are
   * lifted out of the block (full ref from the manifest) and the block is stripped
   * so it never renders as transcript text.
   */
  hydrateReplay(chatId: string, events: WireEvent[]): WireEvent[] {
    const dir = this.dirFor(chatId);
    let manifest: AttachmentManifest | null = null;
    return events.map((ev) => {
      if (ev.type !== 'chat.message' || ev.role !== 'user') return ev;
      const block = parseAttachmentBlock(ev.content);
      if (!block) return ev;
      if (manifest === null) manifest = readManifest(dir);
      const attachments: AttachmentRef[] = block.parsed.map((p) => {
        const fromManifest = manifest?.[p.id];
        if (fromManifest) return fromManifest;
        // A chat from before the manifest: the served copy carries the authoritative mime type.
        return {
          id: p.id,
          name: p.name,
          kind: p.kind,
          mimeType: p.kind === 'image' ? 'image/*' : 'application/octet-stream',
        };
      });
      return { ...ev, content: block.text, attachments } satisfies ChatMessageEvent;
    });
  }

  /** The absolute path `store` wrote. A missing file throws, so the turn fails rather than naming a phantom path. */
  resolvePath(chatId: string, att: AttachmentRef): string {
    const path = join(this.dirFor(chatId), attachmentFileName(att.id, att.name));
    if (!existsSync(path)) {
      throw new Error(`attachment not found on disk (id=${att.id}, name=${att.name}): ${path}`);
    }
    return path;
  }
}
