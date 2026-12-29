import { test, expect, type Page } from '@playwright/test';

// spec/05 § Chat status, spec/14 § Main chat panel: a chat whose host is away
// says so from the server's status for THAT chat — the one status line, no
// banner — and host presence takes no part: the harness host stays "online"
// throughout.

const HARNESS = '/app/dev-harness.html?chat=thread_manager';

const AWAY: Record<string, 'offline' | 'restarting'> = {
  host_offline: 'offline',
  host_restarting: 'restarting',
};
const SINCE = new Date(2026, 10, 30, 16, 41).getTime();

// The status the server sends: an away state carries away, awaySince and hostName together.
function setStatus(page: Page, state: string): Promise<void> {
  const extra = AWAY[state] ? { away: AWAY[state], awaySince: SINCE, hostName: 'Mac' } : {};
  return page.evaluate(
    ([s, more, since]) => {
      const w = window as unknown as {
        __chatStore: {
          getState: () => { chats: Record<string, { chatId: string }> };
          setState: (fn: (st: { chats: Record<string, unknown> }) => unknown) => void;
        };
      };
      w.__chatStore.setState((st) => ({
        chats: {
          ...st.chats,
          thread_manager: {
            ...(st.chats['thread_manager'] as object),
            chatStatus: {
              state: s,
              since,
              ...(more as object),
            },
            lastSeq: 9,
            lastMessageSeq: 9,
            readSeq: 1,
          },
        },
      }));
    },
    [state, extra, SINCE] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(HARNESS);
  await expect(page.getByTestId('chat-main')).toBeVisible();
});

test('host_offline: the one status line names the host and when it was last seen; no banner', async ({
  page,
}) => {
  await setStatus(page, 'host_offline');
  const line = page.getByTestId('offline-line');
  await expect(line).toHaveCount(1);
  await expect(line).toContainText('Mac is offline. Last seen 16:41');
  await expect(page.getByTestId('host-banner')).toHaveCount(0);
  await expect(page.getByTestId('row-status-thread_manager')).toHaveCount(0); // special row keeps its look
});

test('host_restarting: the line names the host that is updating', async ({ page }) => {
  await setStatus(page, 'host_restarting');
  await expect(page.getByTestId('offline-line')).toHaveText('Mac updating…');
  await expect(page.getByTestId('host-banner')).toHaveCount(0);
});

test('the line clears when the server says the chat is idle again', async ({ page }) => {
  await setStatus(page, 'host_offline');
  await expect(page.getByTestId('offline-line')).toBeVisible();
  await setStatus(page, 'idle');
  await expect(page.getByTestId('offline-line')).toHaveCount(0);
});
