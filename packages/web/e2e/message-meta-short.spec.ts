import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Messages — the wide-panel meta strip stacks in the gutter beside the
// turn. A one-line message is shorter than the strip, and the turn clips its
// paint to its own box (content-visibility), so the lower rows, the time among
// them, were cut off.
const CREATED_AT = new Date('2024-03-01T14:32:00Z').getTime();

for (const role of ['user', 'assistant'] as const) {
  test(`wide panel: a short ${role} message shows its whole meta strip`, async ({ page }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto('/app/dev-harness.html?chat=chat_bus');
    await page.clock.setFixedTime(CREATED_AT);
    await page.evaluate(
      (e) =>
        (
          window as unknown as {
            __store: { getState: () => { applyEvent: (ev: Record<string, unknown>) => void } };
          }
        ).__store
          .getState()
          .applyEvent(e),
      {
        type: 'chat.message',
        chatId: 'chat_bus',
        role,
        content: 'ok',
        seq: 9200,
        createdAt: CREATED_AT,
      } as unknown as WireEvent,
    );

    const msg = page
      .getByTestId('msg')
      .filter({ has: page.locator('.content', { hasText: /^ok$/ }) });
    await msg.locator('.content').hover();
    const box = await msg.boundingBox();
    const meta = await msg.getByTestId('msg-meta').boundingBox();
    if (!box || !meta) throw new Error('missing boxes');
    expect(meta.y + meta.height).toBeLessThanOrEqual(box.y + box.height + 0.5);
  });
}
