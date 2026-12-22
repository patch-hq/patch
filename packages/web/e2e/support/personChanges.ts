import type { Page, Route } from '@playwright/test';

// The dev harness has no server. A person's archive, hide, pin or snooze is shown by the server's broadcast, not
// by the surface that asked, so this answers the request and applies the row change the broadcast would carry.
// Register it after any catch-all `/api/chats/**` stub: the newest route wins.
const FIELD = {
  archive: (b: { archived: boolean }) => ({ status: b.archived ? 'archived' : 'active' }),
  hide: (b: { hidden: boolean }) => ({ hidden: b.hidden }),
  pin: (b: { pinned: boolean }) => ({ pinned: b.pinned }),
  snooze: (b: { snoozedUntil: number | null }) => ({ snoozedUntil: b.snoozedUntil }),
} as const;

type Action = keyof typeof FIELD;

// Resolves once every request answered so far has been applied. A test that has seen its effect on screen can end
// while later requests of the same action (archiving a folder sends one per chat) are still being applied, which
// Playwright reports as an error in the route callback; await this before the test ends.
export async function serverAppliesPersonChanges(
  page: Page,
): Promise<{ settled(): Promise<void> }> {
  const inFlight = new Set<Promise<void>>();
  await page.route(/\/api\/chats\/[^/]+\/(archive|hide|pin|snooze)$/, async (route) => {
    const done = apply(route);
    inFlight.add(done);
    try {
      await done;
    } finally {
      inFlight.delete(done);
    }
  });
  return {
    async settled() {
      // Requests arrive in a burst: let the last of them reach the route before counting what is left.
      await page.waitForTimeout(250);
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    },
  };

  async function apply(route: Route): Promise<void> {
    const [, rawId, action] = /\/api\/chats\/([^/]+)\/(\w+)$/.exec(
      new URL(route.request().url()).pathname,
    )!;
    const patch = FIELD[action as Action](route.request().postDataJSON() as never);
    await page.evaluate(
      ([chatId, p]) =>
        (
          window as unknown as {
            __store: { getState(): { patchRow(id: string, p: object): void } };
          }
        ).__store
          .getState()
          .patchRow(chatId, p),
      [decodeURIComponent(rawId!), patch] as const,
    );
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
  }
}
