// The one way agent- or host-authored bytes leave the server (spec/01
// § Serving content). Every route that returns them ends here, so what a
// browser is allowed to do with them is decided once.
//
// Who may read is decided by the route before it calls this.

import type { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { CONTENT_CSP } from '@patch/wire';

export interface Content {
  body: Buffer | string | Readable;
  /** The DECLARED type: whatever an agent, a host or an uploader said it is. */
  type: string;
  cacheControl: string;
  /** Names the file for Save As; the type table decides inline or download. */
  filename?: string;
  /** The page may fetch this cross-origin: a sandboxed page's own files, ES
   * modules and fonts are cross-origin to it. Only for a route reached purely
   * by an unguessable URL, never one that accepts a cookie or bearer credential. */
  capabilityUrl?: boolean;
  status?: number;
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

export function serveContent(reply: FastifyReply, content: Content): FastifyReply {
  const policy = contentPolicy(content.type);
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
  return reply.send(content.body);
}
