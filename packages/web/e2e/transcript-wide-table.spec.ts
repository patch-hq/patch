import { test, expect, type Locator } from '@playwright/test';

// Real-browser e2e for spec/14 § Wide tables. A ten-column table inside the
// 780px reading measure was crushed into it: the message body's
// `overflow-wrap: anywhere` was inherited into the cells, which let them break
// mid-WORD, which drove the table's min-content width down to a couple of
// characters per column — so it always "fitted", the `overflow-x: auto` scroll
// never engaged, and headers rendered as `Deli/vere/d`. `chat_table` is seeded
// with a wide table, a prose paragraph and a small table in one reply.
const TABLE = '/app/dev-harness.html?chat=chat_table';

const MEASURE = 780;
const WIDE = { width: 1800, height: 900 };
const NARROW = { width: 700, height: 900 };

const wideTable = '.msg-assistant .content table >> nth=0';
const smallTable = '.msg-assistant .content table >> nth=1';
const prose = '.msg-assistant .content p >> nth=0';

/** How many line boxes the element's text actually occupies. */
async function lineCount(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
}

test.describe('wide transcript tables', () => {
  test('a wide table grows past the reading measure', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.goto(TABLE);
    const table = page.locator(wideTable);
    await expect(table).toBeVisible();
    const width = await table.evaluate((el) => el.getBoundingClientRect().width);
    // The whole point: it is no longer confined to the prose column.
    expect(width).toBeGreaterThan(MEASURE);
  });

  test('no header cell breaks mid-word', async ({ page }) => {
    await page.setViewportSize(WIDE);
    await page.goto(TABLE);
    await expect(page.locator(wideTable)).toBeVisible();
    const headers = page.locator(`${wideTable} >> th`);
    const count = await headers.count();
    expect(count).toBe(10);
    for (let i = 0; i < count; i += 1) {
      const th = headers.nth(i);
      const text = (await th.innerText()).trim();
      // Every header here is a single word or a short phrase; each must sit on
      // one line rather than being sliced into `Si`/`ze`.
      expect({ text, lines: await lineCount(th) }).toEqual({ text, lines: 1 });
    }
  });

  test('a table too wide even for the panel scrolls rather than squashing', async ({ page }) => {
    await page.setViewportSize(NARROW);
    await page.goto(TABLE);
    const table = page.locator(wideTable);
    await expect(table).toBeVisible();
    const { scrollWidth, clientWidth, overflowX } = await table.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: getComputedStyle(el).overflowX,
    }));
    expect(overflowX).toBe('auto');
    // Ten columns cannot fit a 700px window, so the last resort is in play —
    // and it is the TABLE that scrolls, which is what the next test checks.
    expect(scrollWidth).toBeGreaterThan(clientWidth);
  });
});

// A phone-width window: the table is `display: table` there, so the wrapper has
// to be the thing that scrolls if a cell ever refuses to wrap. Long cells wrap.
test.describe('wide tables on a phone', () => {
  const PHONE = { width: 390, height: 800 };

  test('a table with long cells scrolls inside its wrapper, not the page', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.goto('/app/dev-harness.html?chat=chat_longcell');
    const wrap = page.locator('.msg-assistant .md-table-wrap');
    await expect(wrap).toBeVisible();
    const { scrollWidth, clientWidth } = await wrap.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(scrollWidth).toBeGreaterThan(clientWidth);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });

  test('on a phone a wide table scrolls sideways instead of squashing', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(TABLE);
    const table = page.locator(wideTable);
    await expect(table).toBeVisible();
    const m = await table.evaluate((el) => {
      const wrap = el.parentElement!;
      const th = el.querySelector('th')!;
      return {
        wrapScroll: wrap.scrollWidth,
        wrapClient: wrap.clientWidth,
        overflowX: getComputedStyle(wrap).overflowX,
        thWidth: th.getBoundingClientRect().width,
      };
    });
    expect(m.overflowX).toBe('auto');
    expect(m.wrapScroll).toBeGreaterThan(m.wrapClient);
    expect(m.thWidth).toBeGreaterThanOrEqual(100);
  });
});

// Real-browser layout check: a message containing a long unbroken string (a
// URL with no spaces) must wrap inside the message bubble, not overflow its
// right edge (todo item: "long text in a message flows over the edge of the
// message box"). `chat_long_text` seeds one such message on each of the user
// and assistant bubbles (see dev-harness.tsx).
const LONG_TEXT = '/app/dev-harness.html?chat=chat_long_text';

test.describe('long unbroken text stays inside the message bubble', () => {
  test('a long URL in a user message does not overflow its bubble', async ({ page }) => {
    await page.goto(LONG_TEXT);
    const bubble = page.locator('.msg-user .content').first();
    await expect(bubble).toBeVisible();

    const overflow = await bubble.evaluate((el) => el.scrollWidth - el.clientWidth);
    // scrollWidth > clientWidth means content is wider than the box — i.e. it
    // spilled past the bubble edge instead of wrapping.
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('a long URL in an assistant message does not overflow its bubble', async ({ page }) => {
    await page.goto(LONG_TEXT);
    const bubble = page.locator('.msg-assistant .content').first();
    await expect(bubble).toBeVisible();

    const overflow = await bubble.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('the long-URL message never renders wider than the chat stream', async ({ page }) => {
    await page.goto(LONG_TEXT);
    const stream = page.locator('.chat-stream');
    await expect(stream).toBeVisible();
    const streamBox = (await stream.boundingBox())!;

    const bubbles = page.locator('.msg .content');
    const count = await bubbles.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const box = (await bubbles.nth(i).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(streamBox.x + streamBox.width + 1);
    }
  });
});
