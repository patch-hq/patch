// Does this request prove it came from the sender? One function per check
// type, all comparisons timing-safe. A request that cannot be shown genuine
// is refused with the reason; nothing is let through for want of a better rule.

import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  WebhookAddress,
  WebhookCheck,
  WebhookRejection,
  WebhookSignatureDetail,
} from '@patch/wire/jobs';
import { readSource, type WebhookRequest } from './source.js';

/**
 * Longest received signature and signed text a rejection carries. The signed
 * text holds the body, and a rejection is anyone's to cause, so it is the start
 * that is kept: enough to see what was signed.
 */
export const SIGNATURE_DETAIL_KEEP = 4 * 1024;

export type Verdict =
  | { ok: true }
  | { ok: false; rejection: WebhookRejection; signature?: WebhookSignatureDetail };

export type Refusal = Extract<Verdict, { ok: false }>;

const refuse = (code: WebhookRejection['code'], field?: string): Refusal => ({
  ok: false,
  rejection: field === undefined ? { code } : { code, field },
});

/** Equal-length digests first, so the compare takes the same time whatever the input. */
function sameText(a: string, b: string): boolean {
  const key = 'patch-compare';
  return timingSafeEqual(
    createHmac('sha256', key).update(a).digest(),
    createHmac('sha256', key).update(b).digest(),
  );
}

function checkToken(
  check: Extract<WebhookCheck, { type: 'token' }>,
  secret: string,
  req: WebhookRequest,
): Verdict {
  const field = check.from.name;
  const raw = readSource(check.from, req)?.trim();
  if (raw === undefined || raw === '') return refuse('missing', field);
  const prefix = check.prefix ?? '';
  if (raw.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
    return refuse('malformed', field);
  }
  return sameText(raw.slice(prefix.length), secret) ? { ok: true } : refuse('mismatch', field);
}

/** The signed text: the template with each `{name}` replaced, in one pass so inserted text is never re-read. */
function signedBytes(template: string, values: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [];
  let last = 0;
  for (const m of template.matchAll(/\{(body|timestamp|id|url|method)\}/g)) {
    parts.push(Buffer.from(template.slice(last, m.index)));
    const v = values[m[1] as string] ?? '';
    parts.push(typeof v === 'string' ? Buffer.from(v) : v);
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(Buffer.from(template.slice(last)));
  return Buffer.concat(parts);
}

function signingKey(
  secret: string,
  format: Extract<WebhookCheck, { type: 'signature' }>['secretFormat'],
): Buffer {
  if (format === undefined) return Buffer.from(secret);
  const strip = format.strip ?? '';
  const text = secret.startsWith(strip) ? secret.slice(strip.length) : secret;
  return format.encoding === 'base64' ? Buffer.from(text, 'base64') : Buffer.from(text);
}

/** True when `candidate` is the canonical text of exactly `expected`. */
function sameDigest(candidate: string, expected: Buffer, encoding: 'hex' | 'base64'): boolean {
  const got = Buffer.from(candidate, encoding);
  const canonical = got.toString(encoding);
  if (canonical !== (encoding === 'hex' ? candidate.toLowerCase() : candidate)) return false;
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** The signatures a request's header offers, or why there is none to check. */
function signaturesIn(
  check: Extract<WebhookCheck, { type: 'signature' }>,
  req: WebhookRequest,
): string[] | Refusal {
  const header = req.headers[check.header.toLowerCase()];
  if (header === undefined || header.trim() === '') return refuse('missing', check.header);
  const prefix = check.prefix ?? '';
  const candidates = (check.separator === undefined ? [header] : header.split(check.separator))
    .map((e) => e.trim())
    .filter((e) => e.startsWith(prefix))
    .map((e) => e.slice(prefix.length));
  return candidates.length === 0 ? refuse('malformed', check.header) : candidates;
}

/** What is wrong with the time a request says it was signed at. */
function timeRefused(
  { timestamp, tolerance }: Extract<WebhookCheck, { type: 'signature' }>,
  req: WebhookRequest,
  nowMs: number,
): Refusal | undefined {
  if (!timestamp) return undefined;
  const { name } = timestamp.source;
  const text = readSource(timestamp.source, req);
  if (text === undefined) return refuse('missing', name);
  const at = Number(text) * (timestamp.unit === 'seconds' ? 1000 : 1);
  if (!Number.isFinite(at)) return refuse('malformed', name);
  const late = tolerance !== undefined && Math.abs(nowMs - at) > tolerance * 1000;
  return late ? refuse('stale', name) : undefined;
}

function checkSignature(
  check: Extract<WebhookCheck, { type: 'signature' }>,
  secret: string,
  req: WebhookRequest,
  nowMs: number,
): Verdict {
  const candidates = signaturesIn(check, req);
  if (!Array.isArray(candidates)) return candidates;

  const values: Record<string, Buffer | string> = {
    body: req.raw,
    url: req.url,
    method: req.method,
  };
  const time = timeRefused(check, req, nowMs);
  if (time && time.rejection.code !== 'stale') return time;
  if (check.timestamp) values['timestamp'] = readSource(check.timestamp.source, req)!;
  if (check.id) {
    const id = readSource(check.id, req);
    if (id === undefined) return refuse('missing', check.id.name);
    values['id'] = id;
  }
  const signed = signedBytes(check.content ?? '{body}', values);
  const expected = createHmac(check.hash, signingKey(secret, check.secretFormat))
    .update(signed)
    .digest();
  if (!candidates.some((c) => sameDigest(c, expected, check.encoding))) {
    return {
      ok: false,
      rejection: { code: 'mismatch', field: check.header },
      signature: {
        received: (candidates[0] as string).slice(0, SIGNATURE_DETAIL_KEEP),
        signedText: signed.toString('utf8', 0, SIGNATURE_DETAIL_KEEP),
      },
    };
  }
  return time ?? { ok: true };
}

export function verifyCheck(
  check: WebhookCheck,
  secret: string | undefined,
  req: WebhookRequest,
  nowMs: number,
): Verdict {
  if (check.type === 'none') return { ok: true };
  if (secret === undefined) return refuse('no-secret');
  return check.type === 'token'
    ? checkToken(check, secret, req)
    : checkSignature(check, secret, req, nowMs);
}

/**
 * Why a request is refused before its body is read: the address has no secret and takes none now, what it offers
 * is no signature or is out of time, or its token, outside the body, is none of `secrets`. Undefined when only
 * the body can tell.
 */
export function refusedUnread(
  { check, handshake, handshakeUntil = 0 }: WebhookAddress,
  secrets: string[],
  req: WebhookRequest,
  nowMs: number,
): Refusal | undefined {
  if (check.type === 'none') return undefined;
  if (secrets.length === 0) {
    if (handshake?.type !== 'saveSecret') return refuse('no-secret');
    return nowMs < handshakeUntil ? undefined : refuse('handshake-closed');
  }
  if (check.type === 'signature') {
    const offered = signaturesIn(check, req);
    if (!Array.isArray(offered)) return offered;
    if (check.id && check.id.in !== 'body' && readSource(check.id, req) === undefined) {
      return refuse('missing', check.id.name);
    }
    return check.timestamp?.source.in === 'body' ? undefined : timeRefused(check, req, nowMs);
  }
  if (check.from.in === 'body') return undefined;
  const verdicts = secrets.map((secret) => checkToken(check, secret, req));
  return verdicts.some((v) => v.ok) ? undefined : verdicts.find((v) => !v.ok);
}

/** The header names a check reads its proof from; never shown, stored or passed on. */
export function proofHeaders(check: WebhookCheck): string[] {
  const own =
    check.type === 'signature'
      ? [check.header]
      : check.type === 'token' && check.from.in === 'header'
        ? [check.from.name]
        : [];
  return [...own, 'authorization', 'proxy-authorization', 'cookie'].map((h) => h.toLowerCase());
}
