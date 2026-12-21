import type { Page } from '@playwright/test';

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

export async function serverAppliesPersonChanges(page: Page): Promise<void> {
  await page.route(/\/api\/chats\/[^/]+\/(archive|hide|pin|snooze)$/, async (route) => {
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
  });
}
