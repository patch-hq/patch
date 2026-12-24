// The record of the latest request, shown in the editor so a sender can be set
// up from what it really sent.

import type { WebhookCheck, WebhookLastRequest } from '@patch/wire/jobs';
import { proofHeaders, type Verdict } from './check.js';
import type { WebhookRequest } from './source.js';

/** Largest body kept. The field picker reads it, so this is generous. */
const BODY_KEEP = 256 * 1024;
const MASK = '••••';

/** The headers a job's filters and keys may read: the proof headers are removed. */
export function visibleHeaders(
  check: WebhookCheck,
  headers: Record<string, string>,
): Record<string, string> {
  const hidden = new Set(proofHeaders(check));
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !hidden.has(k)));
}

export function lastRequest(
  check: WebhookCheck,
  req: WebhookRequest,
  at: number,
  outcome: { verdict: Verdict } | { handled: NonNullable<WebhookLastRequest['handled']> },
): WebhookLastRequest {
  const hidden = new Set(proofHeaders(check));
  const text = req.raw.toString('utf8');
  const verdict = 'verdict' in outcome ? outcome.verdict : undefined;
  return {
    at,
    ...('handled' in outcome ? { handled: outcome.handled } : {}),
    ...(verdict && !verdict.ok ? { rejected: verdict.rejection } : {}),
    method: req.method,
    headers: Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k, hidden.has(k) ? MASK : v]),
    ),
    // A refused handshake carries the secret its sender offered: kept for nobody.
    body:
      verdict && !verdict.ok && verdict.rejection.code === 'handshake-closed'
        ? MASK
        : text.slice(0, BODY_KEEP),
    ...(text.length > BODY_KEEP ? { bodyTruncated: true } : {}),
    ...(verdict && !verdict.ok && verdict.signature ? { signature: verdict.signature } : {}),
  };
}
