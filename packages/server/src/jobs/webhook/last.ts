// What a request looks like to those it reaches: the view a job's filters and
// prompts read, and the record of the latest one, shown in the editor so a
// sender can be set up from what it really sent. Both are given the request
// with its proof and secrets already masked (redact.ts).

import { webhookPreset, type WebhookAddress, type WebhookLastRequest } from '@patch/wire/jobs';
import { filterContext } from '../filter.js';
import type { Verdict } from './check.js';
import { MASK } from './requests.js';
import type { WebhookRequest } from './source.js';

/** Largest body kept. The field picker reads it, so this is generous. */
const BODY_KEEP = 256 * 1024;

/** What a job's filters, templates and scripts read for a request to `address`; a masked header is left out. */
export function requestView(
  address: Pick<WebhookAddress, 'preset'>,
  at: number,
  req: WebhookRequest,
): ReturnType<typeof filterContext> & Record<string, unknown> {
  const visible = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => v !== MASK));
  const preset = webhookPreset(address.preset);
  const named = preset?.named && {
    [preset.id]: Object.fromEntries(
      Object.entries(preset.named).map(([field, header]) => [field, visible[header] ?? '']),
    ),
  };
  return { ...filterContext(at, req.body, visible), ...named };
}

export function lastRequest(
  req: WebhookRequest,
  at: number,
  outcome: { verdict: Verdict } | { handled: NonNullable<WebhookLastRequest['handled']> },
): WebhookLastRequest {
  const text = req.raw.toString('utf8');
  const verdict = 'verdict' in outcome ? outcome.verdict : undefined;
  return {
    at,
    ...('handled' in outcome ? { handled: outcome.handled } : {}),
    ...(verdict && !verdict.ok ? { rejected: verdict.rejection } : {}),
    method: req.method,
    headers: req.headers,
    body: text.slice(0, BODY_KEEP),
    ...(text.length > BODY_KEEP ? { bodyTruncated: true } : {}),
    ...(verdict && !verdict.ok && verdict.signature ? { signature: verdict.signature } : {}),
  };
}
