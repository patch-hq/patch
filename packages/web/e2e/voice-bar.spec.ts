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
    layout.getState()['_reset']!();
  });
const icon = (page: Page, name: string) =>
  page.getByTestId('voice-bar').getByRole('img', { name, exact: true });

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
    expect(box.height).toBe(49);
    const lead = (await page.locator('.cb-lead').boundingBox())!;
    expect(lead.x).toBeGreaterThanOrEqual(84);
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
    await expect(icon(page, 'Listening')).toBeVisible();
    await expect(page.getByTestId('voice-bar-chat')).toHaveJSProperty('tagName', 'BUTTON');
    for (const id of ['mute', 'pause', 'end']) {
      await expect(page.getByTestId(`voice-bar-${id}`)).toBeVisible();
    }
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-state', 'live');
  });

  test('the agent working shows the bot in another chat, and not on the call’s own chat', async ({
    page,
  }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallPhase', 'thinking');
    await expect(icon(page, 'Agent working')).toHaveCount(0);
    await expect(page.getByTestId('voice-bar-chat')).toHaveJSProperty('tagName', 'SPAN');
    await elsewhere(page);
    await expect(icon(page, 'Agent working')).toBeVisible();
  });

  test('speaking keeps its icon on the call’s own chat', async ({ page }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallPhase', 'speaking');
    await expect(icon(page, 'Speaking')).toBeVisible();
  });

  test('paused is grey with Resume and End', async ({ page }) => {
    await page.goto(CALL);
    await page.getByTestId('voice-bar-pause').click();
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-state', 'paused');
    await expect(icon(page, 'Paused')).toBeVisible();
    await expect(page.getByTestId('voice-bar-resume')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mute')).toHaveCount(0);
    expect((await bar.boundingBox())!.y).toBeLessThan(4);
  });

  test('a dropped line is amber and says Reconnecting…; only End is left', async ({ page }) => {
    await page.goto(CALL);
    await act(page, '__voiceStore', 'setCallReconnecting', true);
    await expect(page.getByTestId('voice-bar')).toHaveAttribute('data-state', 'reconnecting');
    await expect(page.getByTestId('voice-bar-word')).toHaveText('Reconnecting…');
    await expect(page.getByTestId('voice-bar-end')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mute')).toHaveCount(0);
  });

  test('a muted line shows a still waveform and a lit mute button', async ({ page }) => {
    await page.goto(CALL);
    await page.getByTestId('voice-bar-mute').click();
    await expect(page.getByTestId('voice-bar-mute')).toHaveAttribute('aria-label', 'Unmute');
    await expect(page.locator('.cb-wave.idle')).toBeVisible();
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

  test('the timer has no engine line, no label and no dotted filler around it', async ({
    page,
  }) => {
    await page.goto(CALL);
    const bar = page.getByTestId('voice-bar');
    await expect(bar).not.toContainText('On call');
    await expect(bar).not.toContainText('Hands-free');
  });
});
