// The server's half of spec/01 § Links, for tests that show a server file: each
// path asked for gets `?link=read`, an artifact page `?link=write`. Links are
// held for the whole process, so they are forgotten after each test.

import { afterEach, vi } from 'vitest';
import { clearMediaLinks } from '@patch/client';

const realFetch = globalThis.fetch;

afterEach(() => {
  clearMediaLinks();
  globalThis.fetch = realFetch;
});

/** Answer link requests; every other request goes to `other`. */
export function serveLinks(
  other: (input: string, init?: RequestInit) => Promise<unknown> = async (input) => {
    throw new Error(`unexpected request: ${input}`);
  },
): void {
  globalThis.fetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.endsWith('/api/media/links')) {
      const { paths } = JSON.parse(init!.body as string) as { paths: string[] };
      return Response.json({
        links: Object.fromEntries(paths.map((p) => [p, `${p}?link=read`])),
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      });
    }
    const view = /(\/api\/chats\/[^/]+\/artifact\/[^/]+)\/view$/.exec(input);
    if (view) return Response.json({ url: `${view[1]}?link=write` });
    return other(input, init);
  }) as never;
}
