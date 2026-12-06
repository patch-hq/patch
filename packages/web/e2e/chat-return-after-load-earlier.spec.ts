import { test, expect, type Page } from '@playwright/test';

// A long chat paints only its newest entries and mounts older ones as the
// reader scrolls up. Leaving the chat after that and coming back should put
// the reader back where they were; today it lands near the bottom.

const CHAT = 'chat_long_history';

test.use({ viewport: { width: 1000, height: 700 } });

async function topMessage(page: Page): Promise<number> {
  return page.locator('.chat-stream').evaluate((el) => {
    const box = el.getBoundingClientRect();
    for (const m of el.querySelectorAll<HTMLElement>('[data-testid="msg"][data-seq]')) {
      if (m.getBoundingClientRect().bottom > box.top) return Number(m.dataset['seq']);
    }
    throw new Error('no message in the stream');
  });
}

// KNOWN BUG: flip to test() once returning to a chat restores the position
// reached after "load earlier" (chat screen refactor, scroll step).
test.fail(
  'KNOWN BUG: returning to a chat after loading earlier history restores the scroll position',
  async ({ page }) => {
    await page.goto(`/app/dev-harness.html?chat=${CHAT}`);
    const stream = page.locator('.chat-stream');
    await expect(stream).toBeVisible();
    await expect
      .poll(async () => stream.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop), {
        timeout: 4000,
      })
      .toBeLessThan(5);

    // Read upwards until earlier history has been mounted (about 300 messages in).
    const box = await stream.boundingBox();
    if (box === null) throw new Error('.chat-stream has no box');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 80 && (await topMessage(page)) > 260; i++) {
      await page.mouse.wheel(0, -300);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(300);
    const left = await topMessage(page);
    expect(left).toBeLessThan(300);
    expect(left).toBeGreaterThan(150);

    await page.locator('.sb-scroll [data-testid="chat-row-chat_bus"]').click();
    await expect(page.getByText('history line 5 ')).toHaveCount(0);
    await page.locator(`.sb-scroll [data-testid="chat-row-${CHAT}"]`).click();
    await page.waitForTimeout(500);

    await expect.poll(async () => topMessage(page), { timeout: 4000 }).toBeLessThan(left + 10);
    expect(Math.abs((await topMessage(page)) - left)).toBeLessThan(10);
  },
);
