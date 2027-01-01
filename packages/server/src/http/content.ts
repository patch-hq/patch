// The one way agent- or host-authored bytes leave the server (spec/01
// § Serving content). Every route that returns them ends here, so what a
// browser is allowed to do with them is decided once.
//
// Who may read is decided by the route before it calls this.

import { createReadStream, statSync } from 'node:fs';
import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { CONTENT_CSP } from '@patch/wire';
import { isTooLarge, isUnreadable, resizeImage } from '../image-thumb.js';

export interface Content {
  body: Buffer | string | Readable | { file: string };
  /** The DECLARED type: whatever an agent, a host or an uploader said it is. */
  type: string;
  cacheControl: string;
  /** Names the file for Save As; the type table decides inline or download. */
  filename?: string | undefined;
  /** The page may fetch this cross-origin: a sandboxed page's own files, ES
   * modules and fonts are cross-origin to it. Only for a route reached purely
   * by an unguessable URL, never one that accepts a cookie or bearer credential. */
  capabilityUrl?: boolean;
  status?: number;
  /** The request's `?w=`: a still image is scaled down to this many pixels wide. */
  width?: string | undefined;
}

interface TypeRule {
  match: RegExp;
  /** False only for a type that cannot run script and breaks under the sandbox. */
  sandbox: boolean;
  /** With a filename: shown in place, or downloaded. */
  inline: boolean;
}

/** First match wins; the last row matches everything. */
const TYPE_RULES: readonly TypeRule[] = [
  // Chrome blocks a directly opened media page's own fetch under an opaque origin.
  // Not a `+xml` type, which a browser may read as a scriptable document.
  { match: /^(video|audio)\/(?!.*\+xml$)/, sandbox: false, inline: true },
  // The browser's PDF viewer does not start under the sandbox.
  { match: /^application\/pdf$/, sandbox: false, inline: true },
  // Includes SVG, which is a scriptable document when navigated to.
  { match: /^image\//, sandbox: true, inline: true },
  { match: /^text\/plain$/, sandbox: true, inline: true },
  { match: /^/, sandbox: true, inline: false },
];

const TOKEN = "[a-z0-9!#$%&'*+.^_`|~-]+";
const MIME_RE = new RegExp(`^(${TOKEN}/${TOKEN})(\\s*;\\s*${TOKEN}=(${TOKEN}|"[^"\\\\]*"))*$`, 'i');

export interface ContentPolicy {
  /** The `content-type` actually sent. */
  type: string;
  sandbox: boolean;
  inline: boolean;
}

export function contentPolicy(declaredType: string): ContentPolicy {
  const type = MIME_RE.test(declaredType.trim()) ? declaredType.trim() : 'application/octet-stream';
  const essence = (type.split(';')[0] as string).trim().toLowerCase();
  const rule = TYPE_RULES.find((r) => r.match.test(essence)) as TypeRule;
  return { type, sandbox: rule.sandbox, inline: rule.inline };
}

/** RFC 5987 `filename*` carries any name; the plain `filename` is the ASCII
 * stand-in older clients read (a header value cannot carry chars past U+00FF). */
function contentDisposition(filename: string, inline: boolean): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Not gif, which would lose its animation, nor svg, which is already vector. */
const STILL_IMAGE = /^image\/(jpeg|png|webp)\s*(;|$)/i;

const fileOf = (body: Content['body']): string | undefined =>
  typeof body === 'object' && 'file' in body ? body.file : undefined;

/** What a browser says it wants a file for when a page is to run it. */
const TO_RUN = /^(script|((shared|service)?worker)|(audio|paint)worklet)$/;

export async function serveContent(reply: FastifyReply, content: Content): Promise<FastifyReply> {
  const { 'sec-fetch-site': site, 'sec-fetch-dest': dest } = reply.request.headers;
  // Only the app's own pages are of the server's origin: a page served here runs in an opaque one.
  if (site === 'same-origin' && TO_RUN.test(String(dest))) {
    return reply.code(403).send({ error: 'not_the_apps_own_script' });
  }
  const policy = contentPolicy(content.type);
  let body = content.body;
  if (content.width !== undefined) {
    const width = Number(content.width);
    if (!Number.isInteger(width) || width < 16 || width > 2048) {
      return reply.code(400).send({ error: 'bad_width', message: 'w must be 16-2048 pixels' });
    }
    const format = STILL_IMAGE.exec(policy.type)?.[1]?.toLowerCase();
    const image = Buffer.isBuffer(body) ? body : fileOf(body);
    if (format && image !== undefined) {
      try {
        body = await resizeImage(image, format as 'jpeg' | 'png' | 'webp', width);
      } catch (err) {
        if (isTooLarge(err)) {
          return reply.code(413).send({ error: 'too_large', message: err.message });
        }
        if (isUnreadable(err)) {
          return reply.code(422).send({ error: 'unreadable_image', message: err.message });
        }
        throw err;
      }
    }
  }
  reply
    .code(content.status ?? 200)
    .header('content-type', policy.type)
    .header('x-content-type-options', 'nosniff')
    // A capability may be in the URL; outbound requests must not carry it.
    .header('referrer-policy', 'no-referrer')
    .header('cache-control', content.cacheControl);
  if (policy.sandbox) reply.header('content-security-policy', CONTENT_CSP);
  if (content.capabilityUrl === true) reply.header('access-control-allow-origin', '*');
  if (content.filename !== undefined) {
    reply.header('content-disposition', contentDisposition(content.filename, policy.inline));
  }
  const file = fileOf(body);
  if (file === undefined) return reply.send(body);
  reply.header('content-length', statSync(file).size);
  return reply.send(createReadStream(file));
}
