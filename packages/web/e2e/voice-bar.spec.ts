import { test, expect, type Page } from '@playwright/test';

// Real-browser e2e (dev harness, real CSS, no backend) for spec/07 § Session
// modes: a sustained session is the call bar, a row IN FLOW at the top of the
// shell. jsdom can assert the markup; only a real browser can show that the bar
// sits above the columns and tints, clears the traffic lights and shows its card.
const CALL = '/app/dev-harness.html?chat=thread_manager&voice=call';

type Store = { getState(): Record<string, (...args: unknown[]) => void> };

async function act(page: Page, store: '__voiceStore' | '__store', fn: string, ...args: unknown[]) {
  await page.evaluate(
    ([s, f, a]) => {
      const handle = (window as unknown as Record<string, Store>)[s as string]!;
      handle.getState()[f as string]!(...(a as unknown[]));
    },
    [store, fn, args] as const,
  );
}

// Nothing is open, so the call's own chat is not the one on screen.
const elsewhere = (page: Page) =>
  page.evaluate(() => {
    const layout = (window as unknown as Record<string, Store>)['__layoutStore']!;
    (layout as unknown as { setState(s: unknown, replace: boolean): void }).setState(
      (layout as unknown as { getInitialState(): unknown }).getInitialState(),
      true,
    );
  });
const status = (page: Page, name: string) =>
  page.getByTestId('voice-bar-status').and(page.getByRole('img', { name, exact: true }));
const SLOTS = [
  'voice-bar-head',
  'voice-bar-status',
  'voice-bar-timer',
  'voice-bar-cost',
  'voice-bar-line',
] as const;
const desktop = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));

test.describe('call bar', () => {
  test('sits above the columns and takes its own height — nothing is covered', async ({ page }) => {
    await page.goto(CALL);
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toBeVisible();
    const barBox = (await bar.boundingBox())!;
    const cols = (await page.locator('.three-col').boundingBox())!;
    expect(barBox.y).toBeLessThan(4);
    expect(cols.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 1);
    expect(barBox.height).toBeLessThan(60);
    expect(barBox.width).toBeGreaterThan(1000);
  });

  test('on the desktop shell it is the window’s top row: clears the lights and drags the window', async ({
    page,
  }) => {
    await page.goto(CALL);
    await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
    const bar = page.getByTestId('voice-bar');
    const box = (await bar.boundingBox())!;
    expect(box.height).toBe(74);
    const lead = (await page.getByTestId('voice-bar-head').boundingBox())!;
    expect(lead.x).toBeGreaterThanOrEqual(96);
    expect(Math.abs(lead.y + lead.height / 2 - 37)).toBeLessThanOrEqual(1);
    expect(
      await bar.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
    ).toBe('drag');
    expect(
      await page
        .getByTestId('voice-bar-end')
        .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
    ).toBe('no-drag');
  });

  test('listening in another chat: the waveform, the chat name as a link, the controls', async ({
    page,
  }) => {
    await page.goto(CALL);
    await elsewhere(page);
    await expect(status(page, 'Listening')).toBeVisible();
    await expect(page.getByTestId('voice-bar-chat')).toHaveJSProperty('tagName', 'BUTTON');
    for (const id of ['mute', 'pause', 'end']) {
      await expect(page.getByTestId(`voice-bar-${id}`)).toBeVisible();
    }
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-state', 'live');
  });

  test('thinking says so in the status slot, on the call’s own chat and elsewhere', async ({
    page,
  }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallPhase', 'thinking');
    await expect(status(page, 'Thinking…')).toBeVisible();
    await expect(page.getByTestId('voice-bar-chat')).toHaveJSProperty('tagName', 'SPAN');
    await elsewhere(page);
    await expect(status(page, 'Thinking…')).toBeVisible();
  });

  test('speaking keeps its icon on the call’s own chat', async ({ page }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallPhase', 'speaking');
    await expect(status(page, 'Speaking')).toBeVisible();
  });

  test('paused is grey with Resume and End', async ({ page }) => {
    await page.goto(CALL);
    await page.getByTestId('voice-bar-pause').click();
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-state', 'paused');
    await expect(status(page, 'Paused')).toBeVisible();
    await expect(page.getByTestId('voice-bar-resume')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mute')).toHaveCount(0);
    expect((await bar.boundingBox())!.y).toBeLessThan(4);
  });

  test('a dropped line is amber and says Reconnecting…; only End is left', async ({ page }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallReconnecting', true);
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-state', 'reconnecting');
    await expect(page.getByTestId('voice-bar-status')).toHaveText('Reconnecting…');
    await expect(page.getByTestId('voice-bar-end')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mute')).toHaveCount(0);
  });

  test('a muted line says Muted, draws a flat meter and lights the mute button', async ({
    page,
  }) => {
    await page.goto(CALL);
    await page.getByTestId('voice-bar-mute').click();
    await expect(page.getByTestId('voice-bar-mute')).toHaveAttribute('aria-label', 'Unmute');
    await expect(status(page, 'Muted')).toBeVisible();
    await expect(page.getByTestId('voice-bar-line')).toHaveAttribute('data-flat', '');
  });

  test('the card on the timer shows on hover with the mode and the cost', async ({ page }) => {
    await page.goto(`${CALL}&voiceCost=0.0234`);
    const detail = page.getByTestId('voice-bar-detail');
    await expect(detail).toBeHidden();
    await page.getByTestId('voice-bar-timer').hover();
    await expect(detail).toBeVisible();
    await expect(detail).toContainText('Call');
    await expect(detail).toContainText('$0.023');
  });

  test('the meter has real width and is live while listening, flat while thinking', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(CALL);
    await desktop(page);
    const line = page.getByTestId('voice-bar-line');
    const meter = page.getByTestId('voice-bar-meter');
    expect((await line.boundingBox())!.width).toBeGreaterThan(250);
    await act(page, '__voiceStore', 'setCallLevel', 0.8);
    await expect(meter.locator('i').last()).toBeVisible();
    expect((await meter.locator('i').count()) > 20).toBe(true);
    await act(page, '__voiceStore', 'setCallPhase', 'thinking');
    await expect(line).toHaveAttribute('data-flat', '');
    await expect(meter.locator('i')).toHaveCount(0);
    expect((await line.boundingBox())!.width).toBeGreaterThan(250);
  });

  for (const width of [760, 1000, 1280]) {
    test(`at ${width}px the slots stay put between states and nothing is cut off`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${CALL}&voiceCost=0.0234`);
      await desktop(page);
      await elsewhere(page);
      const bar = page.getByTestId('voice-bar');
      const slotX = async () =>
        Promise.all(
          SLOTS.map(async (id) => {
            const box = (await page.getByTestId(id).boundingBox())!;
            // The meter takes what the controls leave, and a dropped line offers only End.
            return [
              id,
              Math.round(box.x),
              id === 'voice-bar-line' ? 0 : Math.round(box.width),
            ] as const;
          }),
        );
      const states: [string, () => Promise<void>][] = [
        ['Listening', async () => undefined],
        ['Thinking…', () => act(page, '__voiceStore', 'setCallPhase', 'thinking')],
        ['Speaking', () => act(page, '__voiceStore', 'setCallPhase', 'speaking')],
        [
          'Muted',
          async () => {
            await act(page, '__voiceStore', 'setCallPhase', 'listening');
            await act(page, '__voiceStore', 'setCallMuted', true);
          },
        ],
        [
          'Reconnecting…',
          async () => {
            await act(page, '__voiceStore', 'setCallMuted', false);
            await act(page, '__voiceStore', 'setCallReconnecting', true);
          },
        ],
      ];
      let first: Awaited<ReturnType<typeof slotX>> | null = null;
      for (const [word, enter] of states) {
        await enter();
        await expect(page.getByTestId('voice-bar-status')).toHaveText(word);
        const here = await slotX();
        first ??= here;
        // The slots left of the meter never move; the meter itself keeps its place.
        expect(here, word).toEqual(first);
        // Nothing is cut off: the bar does not scroll sideways, every slot's text fits, and
        // every control is inside the window.
        expect(
          await bar.evaluate((el) => el.scrollWidth <= el.clientWidth),
          `${word} bar fits`,
        ).toBe(true);
        for (const id of [
          'voice-bar-head',
          'voice-bar-status',
          'voice-bar-timer',
          'voice-bar-cost',
        ]) {
          const clipped = await page
            .getByTestId(id)
            .evaluate((el) =>
              [...el.querySelectorAll('*'), el].some((n) => n.scrollWidth > n.clientWidth + 1),
            );
          expect(clipped, `${word} ${id} text fits`).toBe(false);
        }
        const meter = (await page.getByTestId('voice-bar-line').boundingBox())!;
        expect(meter.width, `${word} meter width`).toBeGreaterThanOrEqual(40);
        for (const btn of await bar.locator('.cb-acts .cb-btn').all()) {
          const box = (await btn.boundingBox())!;
          expect(box.x + box.width, `${word} control inside window`).toBeLessThanOrEqual(width);
          expect(box.width).toBe(32);
          expect(box.height).toBe(32);
        }
      }
      // The chat name has its own slot, truncated, where there is room for it.
      if (width > 1100) {
        const chat = page.getByTestId('voice-bar-chat');
        await expect(chat).toBeVisible();
        expect(await chat.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
      }
    });
  }

  test('text is at least 14px', async ({ page }) => {
    await page.goto(`${CALL}&voiceCost=0.0234`);
    await desktop(page);
    for (const id of ['voice-bar-head', 'voice-bar-status', 'voice-bar-timer', 'voice-bar-cost']) {
      const size = await page
        .getByTestId(id)
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      expect(size, id).toBeGreaterThanOrEqual(14);
    }
  });
});
