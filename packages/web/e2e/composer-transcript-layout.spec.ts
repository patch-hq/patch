import { test, expect } from '@playwright/test';

// Real-browser layout checks for the composer + the markdown transcript. jsdom
// can't measure layout, so these assert COMPUTED styles / element heights against
// the dev harness (real components, real CSS). `?chat=chat_bus` is a regular chat
// — full composer + a seeded markdown assistant reply (see dev-harness.tsx).
const HARNESS = '/app/dev-harness.html?chat=chat_bus';

test.describe('composer + transcript layout', () => {
  test('the message textarea auto-grows as content wraps to multiple lines', async ({ page }) => {
    await page.goto(HARNESS);
    const input = page.locator('.composer-input');
    await input.click();
    const before = await input.evaluate((el) => el.getBoundingClientRect().height);
    await input.fill('one\ntwo\nthree\nfour\nfive');
    await page.waitForTimeout(50); // let the resize effect run a frame
    const after = await input.evaluate((el) => el.getBoundingClientRect().height);
    // Five lines must be visibly taller than the single-row start (~40px).
    expect(after).toBeGreaterThan(before + 30);
  });

  test('the input caps its height and only then allows an internal scrollbar', async ({ page }) => {
    await page.goto(HARNESS);
    const input = page.locator('.composer-input');
    await input.click();

    // Far more lines than fit in the cap: the field must stop growing at
    // the cap and scroll internally (never push the chat off-screen).
    const many = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    await input.fill(many);
    await page.waitForTimeout(50);
    const over = await input.evaluate((el) => {
      const t = el as HTMLTextAreaElement;
      return {
        overflowY: getComputedStyle(t).overflowY,
        height: t.getBoundingClientRect().height,
        scrollHeight: t.scrollHeight,
      };
    });
    // Height is clamped at the cap: 25% of the window (allow a small delta).
    const cap = await page.evaluate(() => window.innerHeight * 0.25);
    expect(over.height).toBeLessThanOrEqual(cap + 2);
    // Past the cap the content genuinely overflows, so a scrollbar is allowed.
    expect(over.overflowY).toBe('auto');
    expect(over.scrollHeight).toBeGreaterThan(over.height);
  });
});

test.describe('composer action buttons — Stop or Send, never both', () => {
  // chat_bus is seeded with activity:'running' (dev-harness.tsx). An empty
  // composer shows Stop alone on the right edge; typing swaps it for Send.
  test('Stop alone when empty, Send alone once there is text', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');

    const stop = page.getByTestId('stop-btn');
    const send = page.getByTestId('send-btn');
    await expect(stop).toBeVisible();
    await expect(send).toHaveCount(0);

    await page.getByTestId('composer-input').fill('next');
    await expect(send).toBeVisible();
    await expect(stop).toHaveCount(0);

    await page.getByTestId('composer-input').fill('');
    await expect(stop).toBeVisible();
    await expect(send).toHaveCount(0);
  });

  type Harness = {
    __store: {
      setState(fn: (s: { chats: Record<string, object> }) => object): void;
    };
  };
  const setStatus = (page: import('@playwright/test').Page, state: string) =>
    page.evaluate((a) => {
      (window as unknown as Harness).__store.setState((s) => ({
        chats: {
          ...s.chats,
          chat_bus: {
            ...s.chats['chat_bus'],
            chatStatus: { state: a, since: 0 },
            pendingPermissions:
              a === 'waiting_for_user'
                ? [{ requestId: 'r1', tool: 'Bash', description: undefined, args: {} }]
                : [],
          },
        },
      }));
    }, state);

  test('Stop stays while the turn waits on a permission', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await setStatus(page, 'waiting_for_user');
    await expect(page.getByTestId('stop-btn')).toBeVisible();
  });

  test('Stop appears right after Send, before the host confirms running', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await setStatus(page, 'idle');
    await expect(page.getByTestId('stop-btn')).toHaveCount(0);
    await page.getByTestId('composer-input').fill('hello');
    await page.getByTestId('composer-input').press('Enter');
    await expect(page.getByTestId('stop-btn')).toBeVisible();
  });
});
