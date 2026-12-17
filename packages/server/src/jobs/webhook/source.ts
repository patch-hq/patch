// Reading values out of an incoming request, for checks, handshakes and keys.

import type { WebhookSource } from '@patch/wire/jobs';

/** An incoming request as the checks see it. Header names are lower-case. */
export interface WebhookRequest {
  method: string;
  /** Full public URL, for senders that sign it. */
  url: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  /** Parsed body: an object for JSON and forms, text otherwise. */
  body: unknown;
  /** The bytes as received. Signatures cover these, never a re-encoding. */
  raw: Buffer;
}

/** A value at a dotted path in the body, as text. */
export function bodyField(body: unknown, path: string): string | undefined {
  let cur: unknown = body;
  for (const part of path.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean'
    ? String(cur)
    : undefined;
}

export function readSource(source: WebhookSource, req: WebhookRequest): string | undefined {
  const value =
    source.in === 'header'
      ? req.headers[source.name.toLowerCase()]
      : source.in === 'query'
        ? req.query[source.name]
        : bodyField(req.body, source.name);
  if (value === undefined || source.key === undefined) return value;
  // One entry out of a `a=1,b=2` list.
  for (const part of value.split(/[,;]\s*/)) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === source.key) return part.slice(eq + 1).trim();
  }
  return undefined;
}

/** Most of a webhook event that follows the prompt; a 25 MB body must not become a 25 MB turn. */
const EVENT_PROMPT_CAP = 20_000;

/** The webhook request as the agent is shown it, whole unless it is too big for a turn. */
export function cappedEvent(view: unknown): Record<string, unknown> {
  const text = JSON.stringify(view);
  if (text.length > EVENT_PROMPT_CAP) {
    return {
      truncated: `${text.slice(0, EVENT_PROMPT_CAP)}\n… ${text.length - EVENT_PROMPT_CAP} more characters not shown`,
    };
  }
  return typeof view === 'object' && view !== null && !Array.isArray(view)
    ? (view as Record<string, unknown>)
    : { payload: view };
}
