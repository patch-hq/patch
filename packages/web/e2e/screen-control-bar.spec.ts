import { test, expect, type Page } from '@playwright/test';

// The chat's Screen control bar (design/screen-takeover) in a real browser. It draws the host's
// screen session as `chat.state` carries it: the harness's chat store plays the host, and each
// button's frame is read from the harness's sent frames.

const CHAT = 'chat_screen_first_use';
const HARNESS = `/app/dev-harness.html?chat=${CHAT}`;

type Session = Record<string, unknown> | null;

async function hostSays(page: Page, screen: Session): Promise<void> {
  await page.evaluate(
    ([chatId, session]) => {
      const store = (
        window as unknown as {
          __chatStore: {
            getState(): { chats: Record<string, Record<string, unknown>> };
            setState(s: unknown): void;
          };
        }
      ).__chatStore;
      const st = store.getState();
      store.setState({
        chats: {
          ...st.chats,
          [chatId as string]: { ...st.chats[chatId as string], screen: session },
        },
      });
    },
    [CHAT, screen] as const,
  );
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { __wsSent: unknown[] }).__wsSent);
const drive = (action: string) => ({ type: 'patch.screen_control.drive', chatId: CHAT, action });
const agent = (extra: Record<string, unknown> = {}) => ({
  driver: 'agent',
  since: Date.now() - 62_000,
  ...extra,
});

test('the bar stays between actions, and follows take over, hand back and stop', async ({
  page,
}) => {
  await page.goto(HARNESS);
  const bar = page.getByTestId('screen-control-bar');
  const status = page.getByTestId('screen-control-status');
  await expect(bar).toHaveCount(0);

  await hostSays(page, agent({ action: 'Clicking' }));
  await expect(status).toHaveText('Agent driving · Clicking');
  // The action finishes: the session carries on, so the bar does too.
  await hostSays(page, agent());
  await expect(bar).toBeVisible();
  await expect(status).toHaveText('Agent driving');

  await page.getByTestId('screen-control-take-over').click();
  await expect.poll(() => sent(page)).toContainEqual(drive('take-over'));
  await hostSays(page, { ...agent(), driver: 'user' });
  await expect(status).toHaveText('You have control · Agent paused');
  await expect(page.getByTestId('screen-control-take-over')).toHaveCount(0);

  await page.getByTestId('screen-control-hand-back').click();
  await expect.poll(() => sent(page)).toContainEqual(drive('hand-back'));
  await hostSays(page, agent({ action: 'Typing' }));
  await expect(status).toHaveText('Agent driving · Typing');

  await page.getByTestId('screen-control-stop').click();
  await expect.poll(() => sent(page)).toContainEqual(drive('stop'));
  await hostSays(page, null);
  await expect(bar).toHaveCount(0);
});

test('waiting on a permission shows the steps, Open again and Stop', async ({ page }) => {
  await page.goto(HARNESS);
  await hostSays(
    page,
    agent({
      waitingFor: { permission: 'accessibility', label: 'Accessibility', canOpenSettings: true },
    }),
  );
  await expect(page.getByTestId('screen-control-status')).toContainText(
    'Waiting for you · Turn on Patch Host in Privacy & Security → Accessibility',
  );
  await expect(page.getByTestId('screen-control-open-again')).toBeVisible();
  await expect(page.getByTestId('screen-control-take-over')).toHaveCount(0);
});

test('on a narrow window the time gives way to the state text', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  await page.goto(HARNESS);
  await hostSays(page, agent({ action: 'Clicking' }));
  const bar = page.getByTestId('screen-control-bar');
  await expect(bar.getByTestId('screen-control-status')).toBeVisible();
  await expect(bar.locator('.browser-bar-time')).toBeHidden();
  await expect(bar.getByTestId('screen-control-stop')).toBeVisible();
  const box = await bar.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(420);

  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(bar.locator('.browser-bar-time')).toBeVisible();
  await expect(bar.locator('.browser-bar-time')).toHaveText(/^1:0\d$/);
});
