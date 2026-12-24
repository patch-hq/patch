// The record of the latest request, shown in the editor so a sender can be set
// up from what it really sent.

import {
  webhookPreset,
  type WebhookAddress,
  type WebhookCheck,
  type WebhookLastRequest,
} from '@patch/wire/jobs';
import { filterContext } from '../filter.js';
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

/** What a job's filters, templates and scripts read for a request to `address`. */
export function requestView(
  address: Pick<WebhookAddress, 'check' | 'preset'>,
  at: number,
  body: unknown,
  headers: Record<string, string>,
): ReturnType<typeof filterContext> & Record<string, unknown> {
  const visible = visibleHeaders(address.check, headers);
  const preset = webhookPreset(address.preset);
  const named = preset?.named && {
    [preset.id]: Object.fromEntries(
      Object.entries(preset.named).map(([field, header]) => [field, visible[header] ?? '']),
    ),
  };
  return { ...filterContext(at, body, visible), ...named };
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
