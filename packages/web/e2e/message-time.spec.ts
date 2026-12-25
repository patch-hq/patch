import { test, expect } from '@playwright/test';
import type { WireEvent } from '@patch/wire';

// spec/14 § Messages — Message meta strip. `chat.message.createdAt` is the
// real time a turn was written (Claude Code's own transcript timestamp on
// replay, or the host's clock on a live turn) — never the store's own `at`,
// which is stamped `Date.now()` the instant a frame ARRIVES and is therefore
// "now" for every message on a replay. Hovering a message reveals the meta
// message; the real time sits on its RIGHT, level with the message's top, when
// the host sent one, and is absent entirely when it didn't (no time beats an
// invented one).
const HARNESS = '/app/dev-harness.html?chat=chat_bus';
const CHAT_ID = 'chat_bus';

function applyEvent(page: import('@playwright/test').Page, event: WireEvent) {
  return page.evaluate(
    (e) => {
      const store = (
        window as unknown as {
          __store: { getState: () => { applyEvent: (ev: Record<string, unknown>) => void } };
        }
      ).__store;
      store.getState().applyEvent(e);
    },
    event as unknown as WireEvent,
  );
}

// A fixed, known instant so the rendered clock time is asserted exactly
// rather than fuzzily matched against "whatever `now` happens to be".
const CREATED_AT = new Date('2024-03-01T14:32:00Z').getTime();

function assistantMessage(seq: number, createdAt?: number): WireEvent {
  return {
    type: 'chat.message',
    chatId: CHAT_ID,
    role: 'assistant',
    content: 'here is the answer',
    seq,
    ...(createdAt !== undefined ? { createdAt } : {}),
  } as unknown as WireEvent;
}

test.describe('hovering a message shows the real time it arrived', () => {
  test('the time shows a clock time inside the meta strip', async ({ page }) => {
    await page.goto(HARNESS);
    // "Now" is pinned to the same moment the message arrived, so this turn
    // reads as today regardless of the day this test actually runs.
    await page.clock.setFixedTime(CREATED_AT);
    await applyEvent(page, assistantMessage(2, CREATED_AT));

    const time = page.getByTestId('msg-time');
    await expect(time).toHaveCount(1);

    const expected = new Date(CREATED_AT).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    await expect(time).toHaveText(expected);

    // Part of the hover meta strip, not a bubble of its own.
    await expect(page.getByTestId('msg-meta').getByTestId('msg-time')).toHaveCount(1);
  });

  test('the date is prepended when the turn was not from today', async ({ page }) => {
    await page.goto(HARNESS);
    // "Now" is three days after the turn arrived, so it reads as a past day.
    const now = CREATED_AT + 3 * 86_400_000;
    await page.clock.setFixedTime(now);
    await applyEvent(page, assistantMessage(2, CREATED_AT));

    const time = page.getByTestId('msg-time');
    await expect(time).toHaveCount(1);

    const expectedTime = new Date(CREATED_AT).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const expectedDay = new Date(CREATED_AT).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
    });
    await expect(time).toHaveText(`${expectedDay} ${expectedTime}`);
  });

  test('no createdAt means no time shown — never an invented one', async ({ page }) => {
    await page.goto(HARNESS);
    await applyEvent(page, assistantMessage(2));
    await expect(page.getByTestId('msg-time')).toHaveCount(0);
    // The strip still holds the message's tools; it just carries no time.
    await expect(page.getByTestId('msg-meta').last()).not.toContainText(/\d:\d\d/);
  });
});

// The meta strip's layout: on a wide panel it stacks in the gutter beside the
// turn, on a narrow one it sits under it, and the side-thread / copy / retry
// tools share it.
test.describe('the meta strip sits beside or under the message', () => {
  async function show(
    page: import('@playwright/test').Page,
    width: number,
    content: string,
    extra: Record<string, unknown> = {},
  ) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(HARNESS);
    await page.clock.setFixedTime(CREATED_AT);
    await applyEvent(page, {
      type: 'chat.message',
      chatId: CHAT_ID,
      content,
      seq: 9100,
      createdAt: CREATED_AT,
      role: 'assistant',
      ...extra,
    } as unknown as WireEvent);
  }

  for (const [label, width, inGutter] of [
    ['wide', 1600, true],
    ['narrow', 900, false],
  ] as const) {
    test(`${label} panel: meta strip ${inGutter ? 'beside' : 'under'} the message, tools inside it`, async ({
      page,
    }) => {
      await show(page, width, 'here is the answer', { branchable: true });
      const msg = page.getByTestId('msg').filter({ hasText: 'here is the answer' });
      const meta = msg.getByTestId('msg-meta');
      await expect(meta).toHaveCSS('opacity', '0');
      await msg.locator('.content').hover();
      await expect(meta).toHaveCSS('opacity', '1');
      const m = await meta.boundingBox();
      const content = await msg.locator('.content').boundingBox();
      if (!m || !content) throw new Error('missing boxes');

      if (inGutter) {
        expect(m.x).toBeGreaterThanOrEqual(content.x + content.width);
        expect(m.y).toBeLessThan(content.y + 40);
        const host = await meta.getByTestId('msg-meta-host').boundingBox();
        const model = await meta.getByTestId('msg-meta-model').boundingBox();
        if (!host || !model) throw new Error('missing host/model');
        expect(model.y).toBeGreaterThanOrEqual(host.y + host.height - 1);
        expect(model.x + model.width).toBeLessThanOrEqual(m.x + m.width + 1);
        expect(m.x + m.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      } else {
        expect(m.y).toBeGreaterThanOrEqual(content.y + content.height - 1);
      }

      for (const id of ['msg-side-thread-trigger', 'msg-copy-trigger']) {
        const b = await meta.getByTestId(id).boundingBox();
        if (!b) throw new Error(`${id} is not inside the meta strip`);
        expect(b.x).toBeGreaterThanOrEqual(m.x - 1);
        expect(b.x + b.width).toBeLessThanOrEqual(m.x + m.width + 1);
      }
      const copy = await meta.getByTestId('msg-copy-trigger').boundingBox();
      const time = await meta.getByTestId('msg-time').boundingBox();
      if (!copy || !time) throw new Error('missing boxes');
      if (inGutter) {
        expect(time.y).toBeGreaterThanOrEqual(copy.y + copy.height - 1);
      } else {
        expect(Math.abs(copy.y + copy.height / 2 - (time.y + time.height / 2))).toBeLessThan(6);
      }
    });
  }

  for (const role of ['user', 'assistant'] as const) {
    test(`wide panel: a short ${role} message shows its whole meta strip`, async ({ page }) => {
      await show(page, 1600, 'ok', { role, seq: 9200 });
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
});
