import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// Real-browser e2e (dev harness, real Composer + real CSS, no backend) for the
// thinking-effort control in the composer's action row, beside the model
// control (spec/04 § Effort, spec/14 § Composer — Effort control). Unlike the
// model picker there is no catalogue to mock: the five levels are fixed.

test.describe('composer effort', () => {
  test('renders no effort control for a chat with no known model', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_md');
    await expect(page.getByTestId('chat-effort')).toHaveCount(0);
  });

  test('choosing a level sends chat.effort_request and shows the choice as pending', async ({
    page,
  }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await page.getByTestId('chat-effort').click();
    await page.getByTestId('effort-option-high').click();

    await expect(page.getByTestId('effort-popup')).toHaveCount(0);
    const sent = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    expect(
      sent.filter(
        (e) => (e as { type: string }).type === 'chat.effort_request',
      ) as unknown as Array<{ chatId: string; effort: string | null }>,
    ).toEqual([{ type: 'chat.effort_request', chatId: 'chat_bus', effort: 'high' }]);

    // The harness has no host to answer, so the pill stays visibly unsettled —
    // it reads the choice, marked pending, never as an accomplished switch.
    const pill = page.getByTestId('chat-effort');
    await expect(pill).toContainText('High');
    await expect(pill).toHaveClass(/is-pending/);
  });

  test('choosing Default after a level sends effort: null', async ({ page }) => {
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await page.getByTestId('chat-effort').click();
    await page.getByTestId('effort-option-max').click();
    await page.getByTestId('chat-effort').click();
    await page.getByTestId('effort-option-default').click();

    const sent = await page.evaluate(
      () => (window as unknown as { __wsSent: WireEvent[] }).__wsSent,
    );
    const effortRequests = sent.filter(
      (e) => (e as { type: string }).type === 'chat.effort_request',
    ) as unknown as Array<{ chatId: string; effort: string | null }>;
    expect(effortRequests.at(-1)).toEqual({
      type: 'chat.effort_request',
      chatId: 'chat_bus',
      effort: null,
    });
  });
});
