// Artifacts — Patch's own version of the Artifact tool (spec/14 § Artifacts).
//
// Claude runs on the host with the chat folder as cwd, so the agent writes an
// HTML file and calls `patch_artifact({ path, title? })`. This module owns the
// host half: validating + reading the source file, deriving the stable
// artifact id, and shipping the page to the server (which owns the public
// origin) over the `patch.artifact.publish_{request,response}` pair.
//
// NO FALLBACK anywhere: a path outside the chat folder, a non-HTML file, an
// oversize page, a downed link or a server-side write failure all raise. The
// tool never hands back a URL the server cannot serve.

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, basename, extname } from 'node:path';
import type { ArtifactTabRef, WireEvent } from '@patch/wire';
import { escapesFolder } from './pathEscape.js';
import { imageSize } from './imageSize.js';
import type { LinkPort } from './linkPort.js';
import { PatchArtifactPublishResponseEvent } from '@patch/wire';

/** spec/14 § Artifacts — HTML only, 2 MB ceiling. */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const HTML_EXT = /\.html?$/i;

export class ArtifactInputError extends Error {
  override readonly name = 'ArtifactInputError';
}
export class ArtifactNotFoundError extends Error {
  override readonly name = 'ArtifactNotFoundError';
}

/**
 * Resolve `path` (chat-folder-relative) to an absolute file inside `folder`.
 * Absolute paths and `..` escapes are rejected, as is any non-HTML extension.
 */
export function resolveArtifactPath(
  folder: string,
  path: string,
): { absPath: string; relPath: string } {
  if (path.length === 0) throw new ArtifactInputError('path is required');
  if (isAbsolute(path)) {
    throw new ArtifactInputError(`path must be relative to the chat folder (got ${path})`);
  }
  const absPath = resolve(folder, path);
  const relPath = relative(resolve(folder), absPath);
  if (escapesFolder(relPath)) {
    throw new ArtifactInputError(`path must resolve inside the chat folder (got ${path})`);
  }
  if (!HTML_EXT.test(relPath)) {
    throw new ArtifactInputError(
      `artifacts are HTML only — write a .html file (got ${basename(relPath)})`,
    );
  }
  return { absPath, relPath };
}

/** Extensions `view_file` can put on screen, and what each one renders as. */
const VIEW_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

/**
 * An image travels to the server as base64, which costs 4/3 — cap the SOURCE
 * so the encoded body still clears the server's raw ceiling (10 MiB) with room
 * to spare. 7 MB covers an ordinary full-screen screenshot.
 */
export const MAX_VIEW_IMAGE_BYTES = 7_000_000;

/** A PDF travels as raw base64 like an image, so the same source cap applies. */
export const MAX_VIEW_PDF_BYTES = MAX_VIEW_IMAGE_BYTES;

const VIEW_PDF_MIME = 'application/pdf';

/** Audio `view_file` plays inline; travels raw like an image, same source cap. */
const VIEW_AUDIO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
};

/** Documents and data files `view_file` hands over as a download card. */
const VIEW_FILE_MIME: Record<string, string> = {
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.rtf': 'application/rtf',
  '.epub': 'application/epub+zip',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.zip': 'application/zip',
};

/** Video `view_file` plays inline. Only containers every browser and webview decodes. */
const VIEW_VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/**
 * Videos and download-card files are far bigger than screenshots (a demo
 * recording is tens of MB), so they get their own source cap. Base64 makes the
 * body 4/3 of this; the server's raw ceiling is sized to clear it.
 */
export const MAX_VIEW_VIDEO_BYTES = 50_000_000;
export const MAX_VIEW_FILE_BYTES = MAX_VIEW_VIDEO_BYTES;

export type ViewFileKind = 'image' | 'pdf' | 'audio' | 'video' | 'html' | 'file';

/**
 * Resolve a `view_file` path to a file inside `folder`. Unlike
 * `resolveArtifactPath` this accepts an ABSOLUTE path — the agent has just
 * been reading absolute paths off disk, so demanding a relative one is
 * friction — but the resolved file must still land inside the chat folder.
 * That containment is the boundary, not the spelling of the argument.
 * `extraRoots` are further directories the chat owns that count as inside.
 */
export function resolveViewFilePath(
  folder: string,
  path: string,
  extraRoots: readonly string[] = [],
): { absPath: string; relPath: string; kind: ViewFileKind; mime: string } {
  if (path.length === 0) throw new ArtifactInputError('file_path is required');
  const absPath = resolve(folder, path);
  let relPath = relative(resolve(folder), absPath);
  if (escapesFolder(relPath)) {
    // Not in the chat folder: allowed only inside one of the chat's own extra
    // roots (its private config dir, where the agent's own session files and
    // scratch output live). The path is then keyed by its absolute form so it
    // cannot collide with a same-named file in the chat folder.
    const root = extraRoots.find((r) => !escapesFolder(relative(resolve(r), absPath)));
    if (!root) {
      throw new ArtifactInputError(`file_path must resolve inside the chat folder (got ${path})`);
    }
    relPath = absPath;
  }
  const ext = extname(relPath).toLowerCase();
  const imageMime = VIEW_IMAGE_MIME[ext];
  if (imageMime) return { absPath, relPath, kind: 'image', mime: imageMime };
  if (ext === '.pdf') return { absPath, relPath, kind: 'pdf', mime: VIEW_PDF_MIME };
  const audioMime = VIEW_AUDIO_MIME[ext];
  if (audioMime) return { absPath, relPath, kind: 'audio', mime: audioMime };
  const videoMime = VIEW_VIDEO_MIME[ext];
  if (videoMime) return { absPath, relPath, kind: 'video', mime: videoMime };
  if (HTML_EXT.test(relPath)) return { absPath, relPath, kind: 'html', mime: 'text/html' };
  const fileMime = VIEW_FILE_MIME[ext];
  if (fileMime) return { absPath, relPath, kind: 'file', mime: fileMime };
  throw new ArtifactInputError(
    `view_file shows images (${Object.keys(VIEW_IMAGE_MIME).join(', ')}), videos (${Object.keys(VIEW_VIDEO_MIME).join(', ')}), .pdf, audio (${Object.keys(VIEW_AUDIO_MIME).join(', ')}), .html and ` +
      `downloadable documents (${Object.keys(VIEW_FILE_MIME).join(', ')}) — ` +
      `${basename(relPath)} is none of these. Use Read for text.`,
  );
}

const VIEW_LIMITS: Record<ViewFileKind, [label: string, max: number]> = {
  image: ['image', MAX_VIEW_IMAGE_BYTES],
  pdf: ['pdf', MAX_VIEW_PDF_BYTES],
  audio: ['audio', MAX_VIEW_PDF_BYTES],
  video: ['video', MAX_VIEW_VIDEO_BYTES],
  file: ['file', MAX_VIEW_FILE_BYTES],
  html: ['page', MAX_ARTIFACT_BYTES],
};

/** The size of a file under `limit` bytes; a missing file is `ArtifactNotFoundError`, a directory or oversize one `ArtifactInputError`. */
function statWithin(absPath: string, shown: string, label: string, limit: number): number {
  let size: number;
  try {
    const stat = statSync(absPath);
    if (!stat.isFile()) throw new ArtifactInputError(`not a file: ${shown}`);
    size = stat.size;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw code === 'ENOENT' || code === 'ENOTDIR' ? new ArtifactNotFoundError(shown) : err;
  }
  if (size > limit) {
    throw new ArtifactInputError(`${label} is ${size} bytes — the limit is ${limit}`);
  }
  return size;
}

/** The HTML of an artifact file in the chat folder. */
export function readArtifactSource(
  folder: string,
  path: string,
): { relPath: string; html: string } {
  const { absPath, relPath } = resolveArtifactPath(folder, path);
  statWithin(absPath, path, 'artifact', MAX_ARTIFACT_BYTES);
  const html = readFileSync(absPath, 'utf8');
  if (html.trim().length === 0) throw new ArtifactInputError(`artifact file is empty: ${path}`);
  return { relPath, html };
}

export interface ViewFileContent {
  relPath: string;
  absPath: string;
  kind: ViewFileKind;
  /** A page, wrapped as a document. */
  html?: string;
  /** Everything else, served byte-for-byte under its own content-type: an `<img>`, a player or the browser's PDF viewer needs real bytes, not a wrapper page. */
  raw?: { contentType: string; base64: string; filename: string };
  /** A picture's real size, so the chat can reserve its box before the `<img>` loads. */
  imageSize?: { width: number; height: number };
  /** Bytes of a video or download file. */
  fileBytes?: number;
}

/** A `view_file` target read from disk; see `resolveViewFilePath` for where it may live. */
export function readViewFile(
  folder: string,
  filePath: string,
  extraRoots: readonly string[],
): ViewFileContent {
  const { absPath, relPath, kind, mime } = resolveViewFilePath(folder, filePath, extraRoots);
  const [label, max] = VIEW_LIMITS[kind];
  const bytes = statWithin(absPath, filePath, label, max);
  if (kind === 'html') {
    const source = readFileSync(absPath, 'utf8');
    if (source.trim().length === 0) throw new ArtifactInputError(`file is empty: ${filePath}`);
    return { relPath, absPath, kind, html: toDocument(source, basename(relPath)) };
  }
  const data = readFileSync(absPath);
  const size = kind === 'image' ? imageSize(data) : undefined;
  return {
    relPath,
    absPath,
    kind,
    raw: { contentType: mime, base64: data.toString('base64'), filename: basename(relPath) },
    ...(size ? { imageSize: size } : {}),
    ...(kind === 'video' || kind === 'file' ? { fileBytes: bytes } : {}),
  };
}

/**
 * Stable id for (chat, source path): republishing the same file replaces the
 * page at the same URL instead of littering the chat with near-identical
 * copies. Hex-only, so it is safe as a path segment on the serving side.
 */
export function artifactIdFor(chatId: string, relPath: string): string {
  return createHash('sha256').update(`${chatId} ${relPath}`).digest('hex').slice(0, 32);
}

/**
 * A full document is published byte-for-byte; a fragment is wrapped in a
 * minimal document carrying the title (spec/14 § Artifacts).
 */
export function toDocument(html: string, title: string): string {
  if (/<html[\s>]/i.test(html)) return html;
  const safeTitle = title.replace(/[&<>]/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;',
  );
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeTitle}</title></head><body>${html}</body></html>`;
}

export interface PublishArtifactInput {
  chatId: string;
  artifactId: string;
  title: string;
  path: string;
  /** An HTML document. Exactly one of `html`/`raw` is set. */
  html?: string;
  /** Non-HTML bytes served with their own content-type (an image `view_file`
   * result — see `toImageDocument`'s doc comment for why this can't just be
   * another HTML wrapper). Exactly one of `html`/`raw` is set. */
  raw?: { contentType: string; base64: string; filename?: string };
}

/** What `control.ts` calls; resolves with the URL the server now serves. */
export type PublishArtifact = (input: PublishArtifactInput) => Promise<{ url: string }>;

export class ArtifactLinkOfflineError extends Error {
  override readonly name = 'ArtifactLinkOfflineError';
  constructor() {
    super('artifact publish: host→server link is offline');
  }
}

/** Extra wait granted per byte of payload on top of the base timeout — a
 * multi-MB image over a home uplink legitimately takes longer than 15s. */
const PUBLISH_MS_PER_BYTE = 1 / 50; // 50 KB/s floor

/** Base timeout plus time proportional to the payload being shipped. */
export function publishTimeoutMs(baseMs: number, payloadBytes: number): number {
  return baseMs + Math.ceil(payloadBytes * PUBLISH_MS_PER_BYTE);
}

export interface ArtifactPublisherOptions extends Pick<LinkPort, 'emit' | 'isLinkOnline'> {
  requestTimeoutMs?: number;
  idGen?: () => string;
}

/**
 * Host→server RPC for artifact publishing — same shape as RemoteJobsStore:
 * emit a request upstream, park the promise, resolve it when the matching
 * response arrives (routed in by the host's `handleServerEvent`).
 */
export class ArtifactPublisher {
  private readonly pending = new Map<
    string,
    { resolve: (v: { url: string }) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly emit: (event: WireEvent) => void;
  private readonly isLinkOnline: () => boolean;
  private readonly timeoutMs: number;
  private readonly idGen: () => string;

  constructor(opts: ArtifactPublisherOptions) {
    this.emit = opts.emit;
    this.isLinkOnline = opts.isLinkOnline;
    this.timeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.idGen = opts.idGen ?? ((): string => randomUUID());
  }

  /** Feed a `patch.artifact.publish_response` in. True when it matched. */
  handleResponse(event: WireEvent): boolean {
    if (event.type !== 'patch.artifact.publish_response') return false;
    const parsed = PatchArtifactPublishResponseEvent.safeParse(event);
    if (!parsed.success) return false;
    const waiter = this.pending.get(parsed.data.requestId);
    if (!waiter) return false;
    clearTimeout(waiter.timer);
    this.pending.delete(parsed.data.requestId);
    if (parsed.data.ok && parsed.data.url) {
      waiter.resolve({ url: parsed.data.url });
    } else {
      waiter.reject(
        new Error(parsed.data.error?.message ?? 'artifact publish failed on the server'),
      );
    }
    return true;
  }

  /** The link dropped: every request in flight lost its answer — fail them now, not at the timeout. */
  failAll(reason: string): void {
    for (const [id, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      this.pending.delete(id);
      waiter.reject(new Error(reason));
    }
  }

  publish: PublishArtifact = (input) => {
    if ((input.html === undefined) === (input.raw === undefined)) {
      return Promise.reject(new Error('publishArtifact: exactly one of html/raw must be set'));
    }
    if (!this.isLinkOnline()) return Promise.reject(new ArtifactLinkOfflineError());
    const requestId = this.idGen();
    const timeoutMs = publishTimeoutMs(this.timeoutMs, (input.html ?? input.raw!.base64).length);
    return new Promise<{ url: string }>((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`artifact publish timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { resolve: resolvePromise, reject, timer });
      this.emit({
        type: 'patch.artifact.publish_request',
        requestId,
        chatId: input.chatId,
        artifactId: input.artifactId,
        title: input.title,
        path: input.path,
        ...(input.html !== undefined ? { html: input.html } : {}),
        ...(input.raw !== undefined ? { raw: input.raw } : {}),
      });
    });
  };
}

export interface ArtifactAutoRepublisherOptions {
  folderOf: (chatId: string) => string | undefined;
  publish: PublishArtifact;
  emitArtifact: (
    chatId: string,
    a: { artifactId: string; title: string; url: string; path: string; ref: ArtifactTabRef },
  ) => void;
  logger: { error: (obj: object, msg: string) => void };
  debounceMs?: number;
}

/**
 * Editing the source file of an artifact the chat has published republishes it
 * (spec/14 § Artifacts), so a surface showing it refreshes without the agent
 * calling `patch_artifact` again. Fed every host event: a `chat.artifact`
 * records the page's file → artifact, and a file event on a recorded path
 * (an agent finished writing it, or a surface saved it) triggers a debounced
 * republish. Held in memory, so after a host restart a page is tracked again
 * from its next `patch_artifact` call.
 * A failed republish is logged, never swallowed or thrown into the event path.
 */
export class ArtifactAutoRepublisher {
  /** Absolute path of the page's source file → the artifact it was published as. */
  private readonly known = new Map<
    string,
    { chatId: string; path: string; artifactId: string; title: string }
  >();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly debounceMs: number;

  constructor(private readonly opts: ArtifactAutoRepublisherOptions) {
    this.debounceMs = opts.debounceMs ?? 300;
  }

  observe(event: WireEvent): void {
    if (event.type === 'chat.artifact') {
      const folder = this.opts.folderOf(event.chatId);
      if (event.ref?.kind !== 'artifact' || folder === undefined) return;
      this.known.set(resolve(folder, event.path), {
        chatId: event.chatId,
        path: event.path,
        artifactId: event.artifactId,
        title: event.title,
      });
    } else if (
      event.type === 'patch.host_file_changed' ||
      (event.type === 'patch.host_file_activity' && event.state === 'done')
    ) {
      const page = this.known.get(event.path);
      if (page === undefined) return;
      clearTimeout(this.timers.get(event.path));
      const timer = setTimeout(() => {
        this.timers.delete(event.path);
        void this.republish(page);
      }, this.debounceMs);
      timer.unref?.();
      this.timers.set(event.path, timer);
    }
  }

  private async republish(known: {
    chatId: string;
    path: string;
    artifactId: string;
    title: string;
  }): Promise<void> {
    const { chatId, path } = known;
    try {
      const folder = this.opts.folderOf(chatId);
      if (folder === undefined) throw new Error('chat no longer known');
      const { absPath } = resolveArtifactPath(folder, path);
      const size = statSync(absPath).size;
      if (size > MAX_ARTIFACT_BYTES) throw new Error(`artifact is ${size} bytes`);
      const html = readFileSync(absPath, 'utf8');
      if (html.trim().length === 0) throw new Error('artifact file is empty');
      const { url } = await this.opts.publish({
        chatId,
        artifactId: known.artifactId,
        title: known.title,
        path,
        html: toDocument(html, known.title),
      });
      this.opts.emitArtifact(chatId, {
        artifactId: known.artifactId,
        title: known.title,
        url,
        path,
        ref: { kind: 'artifact', chatId, artifactId: known.artifactId },
      });
    } catch (err) {
      this.opts.logger.error({ err, chatId, path }, 'artifact auto-republish failed');
    }
  }
}
