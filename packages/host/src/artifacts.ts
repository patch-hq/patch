// Artifacts — Patch's own version of the Artifact tool (spec/14 § Artifacts).
//
// Claude runs on the host with the chat folder as cwd, so the agent writes an
// HTML file and calls `patch_artifact({ path, title? })`. This module owns the
// host half: validating + reading the source file, deriving the stable
// artifact id, and shipping the page to the server (which owns the public
// origin) over the `patch.artifact.publish_{request,response}` pair.
//
// NO FALLBACK anywhere: a missing file, a non-HTML file, an
// oversize page, a downed link or a server-side write failure all raise. The
// tool never hands back a URL the server cannot serve.

import { createHash, randomUUID } from 'node:crypto';
import { resolve, basename, extname } from 'node:path';
import type { ArtifactTabRef, WireEvent } from '@patch/wire';
import {
  ArtifactInputError,
  ownFile,
  pinFile,
  readPinned,
  type ChatFileRoots,
  type PinnedFile,
  type SizeLimit,
} from './chatFiles.js';
import { imageSize } from './imageSize.js';
import type { LinkPort } from './linkPort.js';
import { PatchArtifactPublishResponseEvent } from '@patch/wire';

/** spec/14 § Artifacts — HTML only, 2 MB ceiling. */
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
const HTML_EXT = /\.html?$/i;

/** `path`, which must name an HTML file. */
export function htmlPath(path: string): string {
  if (path.length === 0) throw new ArtifactInputError('path is required');
  if (!HTML_EXT.test(path)) {
    throw new ArtifactInputError(
      `artifacts are HTML only — write a .html file (got ${basename(path)})`,
    );
  }
  return path;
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

/** What `view_file` shows a file called `path` as. */
function viewKind(path: string): { kind: ViewFileKind; mime: string } {
  if (path.length === 0) throw new ArtifactInputError('file_path is required');
  const ext = extname(path).toLowerCase();
  const imageMime = VIEW_IMAGE_MIME[ext];
  if (imageMime) return { kind: 'image', mime: imageMime };
  if (ext === '.pdf') return { kind: 'pdf', mime: VIEW_PDF_MIME };
  const audioMime = VIEW_AUDIO_MIME[ext];
  if (audioMime) return { kind: 'audio', mime: audioMime };
  const videoMime = VIEW_VIDEO_MIME[ext];
  if (videoMime) return { kind: 'video', mime: videoMime };
  if (HTML_EXT.test(path)) return { kind: 'html', mime: 'text/html' };
  const fileMime = VIEW_FILE_MIME[ext];
  if (fileMime) return { kind: 'file', mime: fileMime };
  throw new ArtifactInputError(
    `view_file shows images (${Object.keys(VIEW_IMAGE_MIME).join(', ')}), videos (${Object.keys(VIEW_VIDEO_MIME).join(', ')}), .pdf, audio (${Object.keys(VIEW_AUDIO_MIME).join(', ')}), .html and ` +
      `downloadable documents (${Object.keys(VIEW_FILE_MIME).join(', ')}) — ` +
      `${basename(path)} is none of these. Use Read for text.`,
  );
}

const VIEW_LIMITS: Record<ViewFileKind, SizeLimit> = {
  image: { label: 'image', max: MAX_VIEW_IMAGE_BYTES },
  pdf: { label: 'pdf', max: MAX_VIEW_PDF_BYTES },
  audio: { label: 'audio', max: MAX_VIEW_PDF_BYTES },
  video: { label: 'video', max: MAX_VIEW_VIDEO_BYTES },
  file: { label: 'file', max: MAX_VIEW_FILE_BYTES },
  html: { label: 'page', max: MAX_ARTIFACT_BYTES },
};

/** The HTML file at `path`, judged and ready to read. */
export const pinArtifact = (roots: ChatFileRoots, path: string): PinnedFile =>
  pinFile(roots, htmlPath(path), { label: 'artifact', max: MAX_ARTIFACT_BYTES });

function readPage(file: PinnedFile, label: string): string {
  const html = readPinned(file).toString('utf8');
  if (html.trim().length === 0) throw new ArtifactInputError(`${label} is empty: ${file.relPath}`);
  return html;
}

export const readArtifact = (file: PinnedFile): string => readPage(file, 'artifact file');

export type PinnedView = PinnedFile & { kind: ViewFileKind; mime: string };

/** The file at `path`, judged and of a kind `view_file` can show. */
export function pinView(roots: ChatFileRoots, path: string): PinnedView {
  const shownAs = viewKind(path);
  return { ...pinFile(roots, path, VIEW_LIMITS[shownAs.kind]), ...shownAs };
}

export interface ViewFileContent {
  /** A page, wrapped as a document. */
  html?: string;
  /** Everything else, served byte-for-byte under its own content-type: an `<img>`, a player or the browser's PDF viewer needs real bytes, not a wrapper page. */
  raw?: { contentType: string; base64: string; filename: string };
  /** A picture's real size, so the chat can reserve its box before the `<img>` loads. */
  imageSize?: { width: number; height: number };
  /** What a video or download file holds. */
  data?: Buffer;
}

export function readView(file: PinnedView): ViewFileContent {
  const { relPath, kind, mime } = file;
  if (kind === 'html') return { html: toDocument(readPage(file, 'file'), basename(relPath)) };
  const data = readPinned(file);
  const size = kind === 'image' ? imageSize(data) : undefined;
  return {
    raw: { contentType: mime, base64: data.toString('base64'), filename: basename(relPath) },
    ...(size ? { imageSize: size } : {}),
    ...(kind === 'video' || kind === 'file' ? { data } : {}),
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
  rootsOf: (chatId: string) => ChatFileRoots | undefined;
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
      const roots = this.opts.rootsOf(event.chatId);
      if (event.ref?.kind !== 'artifact' || roots === undefined) return;
      this.known.set(resolve(roots.folder, event.path), {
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
      const roots = this.opts.rootsOf(chatId);
      if (roots === undefined) throw new Error('chat no longer known');
      const html = readArtifact(ownFile(roots, pinArtifact(roots, path)));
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
