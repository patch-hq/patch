// The target host's calls to the server it is taking over: the existing host
// link's HTTP side, with the host's own key. A network error or a server that is
// restarting is waited out up to a budget; a refusal is the answer.

export class MoveEnded extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MoveEnded';
  }
}

export interface ServerCall {
  /**
   * The call's response once it is not a transient failure; a refusal that ends the move throws `MoveEnded`.
   * `once` makes one attempt and returns whatever it got: for the call whose answer may die with the server that gives it.
   */
  (
    path: string,
    init?: { method?: 'GET' | 'POST'; body?: unknown; once?: boolean },
  ): Promise<Response>;
}

export interface CallOptions {
  /** The server's HTTP address as this host reaches it now. */
  base: () => string;
  /** What shows a call is from this host, made for each one. */
  authHeaders: () => Record<string, string>;
  fetchImpl?: typeof fetch;
  /** How long a call may keep trying through a restart or a dropped link. */
  budgetMs?: number;
  /** The wait before the first retry; it doubles up to `maxWaitMs`. */
  retryMs?: number;
  maxWaitMs?: number;
}

const TRANSIENT = new Set([502, 503, 504]);
/** What the server says when the move is no longer one it will serve. */
const ENDED = new Set(['unknown_move', 'no_move', 'not_cancellable']);

export function createServerCall(o: CallOptions): ServerCall {
  const fetchImpl = o.fetchImpl ?? fetch;
  const budgetMs = o.budgetMs ?? 5 * 60_000;
  return async (path, init = {}) => {
    const deadline = Date.now() + budgetMs;
    let wait = o.retryMs ?? 500;
    for (;;) {
      let res: Response | undefined;
      let failure = '';
      try {
        res = await fetchImpl(`${o.base().replace(/\/+$/, '')}${path}`, {
          method: init.method ?? 'GET',
          headers: {
            ...o.authHeaders(),
            ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        });
      } catch (err) {
        failure = (err as Error).message;
      }
      if (res && (init.once || !TRANSIENT.has(res.status))) {
        if (res.status === 404 || res.status === 409) {
          const body = (await res
            .clone()
            .json()
            .catch(() => ({}))) as { error?: string; message?: string };
          if (body.error && ENDED.has(body.error)) {
            throw new MoveEnded(body.error, body.message ?? 'the move is over');
          }
        }
        return res;
      }
      if (init.once) throw new Error(failure);
      if (res) failure = `HTTP ${res.status}`;
      if (Date.now() + wait > deadline) {
        throw new Error(
          `the server did not answer ${path} within ${Math.round(budgetMs / 1000)}s (${failure})`,
        );
      }
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, o.maxWaitMs ?? 5_000);
    }
  };
}
