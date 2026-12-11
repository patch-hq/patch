import { request as httpRequest } from 'node:http';
import {
  buildPath,
  type RouteDef,
  type RouteInput,
  type RouteResult,
} from '../control/contract/index.js';

interface UdsRequestOptions {
  method: RouteDef['method'];
  path: string;
  body?: unknown;
  /** Bearer presented on the socket. */
  localKey?: string;
}

/** A non-2xx answer from the host; carries the status so retry can tell kinds apart. */
export class HostHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`patch-tools-server: host HTTP ${status}: ${body}`);
    this.name = 'HostHttpError';
  }
}

/** Socket errors that mean the host was not reached or is restarting. */
const TRANSIENT_SOCKET_CODES = new Set(['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'EPIPE']);

export interface RetryPolicy {
  /** Retries for transient errors (network, 5xx). */
  maxRetries: number;
  /** Longest total wait for the host link to come back. */
  linkOfflineBudgetMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_RETRY: RetryPolicy = {
  maxRetries: 3,
  linkOfflineBudgetMs: 10 * 60_000,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

type RetryKind = 'link_offline' | 'transient' | 'none';

function classifyError(err: unknown): RetryKind {
  if (err instanceof HostHttpError) {
    if (err.status === 503) {
      try {
        if ((JSON.parse(err.body) as { error?: unknown }).error === 'link_offline') {
          return 'link_offline';
        }
      } catch {
        // not JSON: an ordinary 503
      }
      return 'transient';
    }
    // 504 is the host's own timeout on a call that may have run; retrying could repeat it.
    if (err.status >= 500 && err.status !== 504) return 'transient';
    return 'none';
  }
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code !== undefined && TRANSIENT_SOCKET_CODES.has(code) ? 'transient' : 'none';
}

/**
 * Link offline: wait for it to return (up to a budget), then retry. Transient
 * network / 5xx: up to `maxRetries` retries with backoff. 4xx and anything
 * else: fail at once. The final error is the real one, never swallowed.
 */
export async function withRetry<T>(
  call: () => Promise<T>,
  policy: Partial<RetryPolicy> = {},
): Promise<T> {
  const p = { ...DEFAULT_RETRY, ...policy };
  let transientRetries = 0;
  let offlineWaitedMs = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      const kind = classifyError(err);
      const delay = Math.min(p.maxDelayMs, p.baseDelayMs * 2 ** attempt);
      if (kind === 'link_offline' && offlineWaitedMs + delay <= p.linkOfflineBudgetMs) {
        offlineWaitedMs += delay;
        await p.sleep(delay);
        continue;
      }
      if (kind === 'transient' && transientRetries < p.maxRetries) {
        transientRetries++;
        await p.sleep(delay);
        continue;
      }
      throw err;
    }
  }
}

/** One call of a control route over the socket: the path is built from `input`, the answer is the route's result. */
export function routeRequest<D extends RouteDef>(
  socketPath: string,
  localKey: string,
  entry: D,
  input: RouteInput<D>,
): Promise<RouteResult<D>> {
  const { body } = input as { body?: unknown };
  return udsRequest(socketPath, {
    method: entry.method,
    path: buildPath(entry, input),
    body,
    localKey,
  });
}

/** Internal: HTTP request via UDS, JSON in / JSON out. NO FALLBACK on errors. */
export function udsRequest<T>(socketPath: string, opts: UdsRequestOptions): Promise<T> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.localKey !== undefined) headers['authorization'] = `Bearer ${opts.localKey}`;
    let bodyBuf: Buffer | undefined;
    if (opts.body !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(opts.body), 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(bodyBuf.length);
    }
    const req = httpRequest(
      // agent:false = a fresh connection per call. The shared keep-alive agent
      // would reuse a socket the host closed when it restarted (EPIPE).
      { socketPath, method: opts.method, path: opts.path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new HostHttpError(res.statusCode ?? 0, text));
            return;
          }
          if (text.length === 0) {
            resolve(undefined as unknown as T);
            return;
          }
          try {
            resolve(JSON.parse(text) as T);
          } catch (err) {
            reject(new Error(`patch-tools-server: bad JSON from host: ${(err as Error).message}`));
          }
        });
      },
    );
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}
