// A provider's refusal, the same for every provider: a few plain words read
// from the HTTP status alone, how long until asking again is worth it, and the
// provider's own words for the log. Nothing here knows one provider from
// another; out of credits, which each provider words its own way, is
// recognised by providerLimits.

import { LimitedProvider } from '@patch/wire';
import { ProviderLimitError, providerLimitFrom } from './providerLimits.js';

export class ProviderRefusal extends Error {
  override readonly name = 'ProviderRefusal';
  constructor(
    readonly provider: string,
    /** A few plain words, without the provider's name: `rate limited`. */
    readonly reason: string,
    /** The provider said when asking again is worth it. */
    readonly retryAfterMs?: number,
    /** The provider's own words, for the log only. */
    readonly said?: string,
    /** The HTTP status; none when the provider was never reached. */
    readonly status?: number,
  ) {
    super(`${provider}: ${reason}`);
  }
}

function reasonOf(status: number): string {
  if (status === 401 || status === 403) return 'the key was refused';
  if (status === 402) return 'out of credit';
  if (status === 408 || status === 504) return 'timed out';
  if (status === 429) return 'rate limited';
  if (status >= 500) return `not answering (HTTP ${status})`;
  return `refused the request (HTTP ${status})`;
}

/** `retry-after` is seconds or an HTTP date. */
function retryAfterMs(header: string | null | undefined): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return ms > 0 ? Math.round(ms) : undefined;
}

/** The message in a provider's JSON error body, or the body itself. */
export function wordsOf(body: string): string {
  try {
    return messageOf(JSON.parse(body) as unknown) ?? body.slice(0, 500);
  } catch {
    return body.slice(0, 500);
  }
}

/** The words in an error body's usual places: a string, a `{message}`, or a list of either. */
function messageOf(j: unknown): string | undefined {
  if (typeof j === 'string') return j;
  if (Array.isArray(j)) {
    const msgs = j.map(messageOf).filter((m): m is string => m !== undefined);
    return msgs.length > 0 ? msgs.join('; ') : undefined;
  }
  if (j === null || typeof j !== 'object') return undefined;
  const o = j as Record<string, unknown>;
  for (const key of ['error', 'detail', 'err_msg', 'reason', 'message', 'msg']) {
    if (o[key] === undefined) continue;
    const found = messageOf(o[key]);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** What a provider's refusal means: out of credits, or a plain refusal. */
export function refusalFrom(
  provider: string,
  status: number,
  body: string,
  retryAfter?: string | null,
): ProviderRefusal | ProviderLimitError {
  const key = provider.toLowerCase();
  if ((LimitedProvider.options as readonly string[]).includes(key)) {
    const limit = providerLimitFrom(key as LimitedProvider, { status, text: body });
    if (limit !== null) return new ProviderLimitError(limit);
  }
  return new ProviderRefusal(
    provider,
    reasonOf(status),
    retryAfterMs(retryAfter),
    wordsOf(body),
    status,
  );
}

/**
 * A request to a provider: its answer when it is a success; otherwise it
 * throws the refusal. A request that never reached the provider is one too;
 * one aborted on purpose (barge-in, hang-up) is passed on as it is.
 */
export async function providerFetch(
  provider: string,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  url: string,
  init: RequestInit,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    const { name, message } = err as Error;
    if (name === 'AbortError') throw err;
    const reason = name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    throw new ProviderRefusal(provider, reason, undefined, message);
  }
  if (res.ok) return res;
  const body = await res.text().catch(() => '');
  throw refusalFrom(provider, res.status, body, res.headers.get('retry-after'));
}
