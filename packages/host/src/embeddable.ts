// Whether a web app can be shown inside a screen's page (spec/16 § Screens). A site
// that forbids it is drawn as an empty box, with nothing the page can catch, so it
// is asked before it is shown.

const WAIT_MS = 10_000;

/** Why these headers keep the site out of another site's page, or null when they do not. */
export function framingRefusal(headers: Headers): string | null {
  const ancestors = (headers.get('content-security-policy') ?? '')
    .split(/[;,]/)
    .map((d) => d.trim().split(/\s+/))
    .filter(([name]) => name?.toLowerCase() === 'frame-ancestors')
    .map(([, ...sources]) => sources);
  // `frame-ancestors` is the rule when there is one; browsers then ignore X-Frame-Options.
  if (ancestors.length > 0) {
    const open = ancestors.every((s) => s.some((v) => v === '*' || v.toLowerCase() === 'https:'));
    return open ? null : 'frame-ancestors';
  }
  return headers.has('x-frame-options') ? 'X-Frame-Options' : null;
}

/** Throws, in words for the agent, when `url` could not be shown in a screen's page. */
export async function assertEmbeddable(url: string, get: typeof fetch = fetch): Promise<void> {
  if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
    throw new Error('The address must be a full https:// one.');
  }
  let res: Response;
  try {
    res = await get(url, {
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(WAIT_MS),
    });
  } catch (e) {
    throw new Error(`${url} could not be reached: ${(e as Error).message}`, { cause: e });
  }
  await res.body?.cancel();
  if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
  const why = framingRefusal(res.headers);
  if (why !== null) {
    throw new Error(
      `${new URL(url).host} does not let itself be shown inside another page (${why}).`,
    );
  }
}
