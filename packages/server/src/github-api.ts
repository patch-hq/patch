// How this server talks to api.github.com: one token from the deployment's
// configuration, and one way of saying that GitHub refused a request.
//
// Unauthenticated, GitHub allows 60 requests an hour to a whole address, which
// the release mirror alone spends in half an hour. With a token the allowance is
// 5000 an hour and belongs to the token. The token is read-only public-repo
// access at most: a classic token with no scopes or a fine-grained one with
// "Public repositories (read-only)" is enough.

export const GITHUB_TOKEN_ENV = 'PATCH_GITHUB_TOKEN';

/** Headers for an api.github.com request, with the token when one is configured. */
export function githubHeaders(
  extra: Record<string, string> = {},
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': 'patch-server',
    ...extra,
  };
  const token = env[GITHUB_TOKEN_ENV]?.trim();
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

/** What to tell the operator at startup when no token is configured, or null when one is. */
export function githubTokenProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  return env[GITHUB_TOKEN_ENV]?.trim()
    ? null
    : `${GITHUB_TOKEN_ENV} is not set: GitHub requests are unauthenticated and limited to 60 an hour per address, so release checks will be refused. Set it to a GitHub token with read access to public repositories.`;
}

/** GitHub's quota is used up; nothing is answered until `resetAt`. */
export class RateLimitedError extends Error {
  constructor(
    status: number,
    readonly resetAt: Date | null,
    authenticated: boolean,
  ) {
    super(
      `GitHub answered ${status} (rate limited${resetAt ? ` until ${resetAt.toISOString()}` : ''}; ${
        authenticated ? 'authenticated' : `unauthenticated, set ${GITHUB_TOKEN_ENV}`
      })`,
    );
  }
}

/**
 * Throws for a refused request: a RateLimitedError when GitHub says the quota is
 * spent (403/429 with no requests remaining, or a Retry-After), else a plain
 * error that names the status and GitHub's own reason.
 */
export async function throwIfRefused(
  res: Response,
  what: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (res.ok) return;
  const authenticated = Boolean(env[GITHUB_TOKEN_ENV]?.trim());
  const reset = res.headers.get('x-ratelimit-reset');
  const retryAfter = res.headers.get('retry-after');
  if (
    (res.status === 403 || res.status === 429) &&
    (res.headers.get('x-ratelimit-remaining') === '0' || retryAfter)
  ) {
    const resetAt = reset
      ? new Date(Number(reset) * 1000)
      : retryAfter
        ? new Date(Date.now() + Number(retryAfter) * 1000)
        : null;
    throw new RateLimitedError(res.status, resetAt, authenticated);
  }
  let reason = '';
  try {
    reason = ((await res.json()) as { message?: string }).message ?? '';
  } catch {
    // no body worth reading
  }
  throw new Error(`${what} answered ${res.status}${reason ? `: ${reason}` : ''}`);
}

/**
 * Says a repeating problem once: the same message again is swallowed until a
 * success (`clear`) or a different message. Keeps a poller from writing a line
 * every few minutes for as long as GitHub is unhappy.
 */
export class ProblemReporter {
  private last: string | null = null;
  constructor(private readonly emit: (msg: string) => void) {}
  report(msg: string): void {
    if (msg === this.last) return;
    this.last = msg;
    this.emit(msg);
  }
  /** Forgets the problem; true when there was one (so the caller can say it is over). */
  clear(): boolean {
    const had = this.last !== null;
    this.last = null;
    return had;
  }
}
