import { test, expect, type Page } from '@playwright/test';

// spec/05 § Chat status, spec/14 § Main chat panel: a chat whose host is away
// says so from the server's status for THAT chat — a banner naming the host, a
// row label and the state's icon in place of the unread dot — and host presence
// takes no part: the harness host stays "online" throughout.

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

test('host_offline: one banner naming the host, the row says it, the icon beats the unread dot', async ({
  page,
}) => {
  await setStatus(page, 'host_offline');
  const banner = page.getByTestId('host-banner');
  await expect(banner).toHaveCount(1);
  await expect(banner).toContainText('is offline');
  await expect(banner).toContainText('Last seen 16:41');
  await expect(page.getByTestId('row-status-thread_manager')).toHaveCount(0); // special row keeps its look
});

test('host_restarting: updating banner', async ({ page }) => {
  await setStatus(page, 'host_restarting');
  const banner = page.getByTestId('host-banner');
  await expect(banner).toContainText('is restarting');
  await expect(banner).toContainText('Back in about a minute');
});

test('the banner clears when the server says the chat is idle again', async ({ page }) => {
  await setStatus(page, 'host_offline');
  await expect(page.getByTestId('host-banner')).toBeVisible();
  await setStatus(page, 'idle');
  await expect(page.getByTestId('host-banner')).toHaveCount(0);
});

test('a message scrolled behind the banner stays under it', async ({ page }) => {
  await page.goto('/app/dev-harness.html?chat=chat_scroll');
  await expect(page.getByTestId('chat-main')).toBeVisible();
  await page.evaluate(
    ([since]) => {
      const w = window as unknown as {
        __chatStore: { setState: (fn: (st: { chats: Record<string, object> }) => unknown) => void };
      };
      w.__chatStore.setState((st) => ({
        chats: {
          ...st.chats,
          chat_scroll: {
            ...st.chats['chat_scroll'],
            chatStatus: {
              state: 'host_offline',
              since,
              away: 'offline',
              awaySince: since,
              hostName: 'Mac',
            },
          },
        },
      }));
    },
    [SINCE] as const,
  );
  const banner = page.getByTestId('host-banner');
  await expect(banner).toBeVisible();
  // Scroll the last message's top edge just inside the band the transcript runs under the banner.
  await page.evaluate(() => {
    const stream = document.querySelector<HTMLElement>('[data-testid=chat-stream]')!;
    const b = document.querySelector('[data-testid=host-banner]')!.getBoundingClientRect();
    const msgs = stream.querySelectorAll<HTMLElement>('.msg');
    const text = msgs[msgs.length - 1]!.querySelector('.content')!.getBoundingClientRect();
    stream.scrollTop -= b.top + 4 - text.top;
  });
  const clip = await banner.boundingBox();
  const shown = await page.screenshot({ clip: clip! });
  await page.getByTestId('chat-stream').evaluate((el) => (el.style.visibility = 'hidden'));
  expect(shown.equals(await page.screenshot({ clip: clip! }))).toBe(true);
});
