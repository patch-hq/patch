import { test, expect } from '@playwright/test';

// Real-browser e2e (dev harness, real CSS, no backend) for spec/07 § Session
// modes: a sustained session is a BAR IN FLOW at the top of the shell, not a
// floating capsule over the app. jsdom can assert the text; only a real browser
// can show that the bar sits above the columns and does not cover them — which
// is the whole reason it stopped being a capsule.
const HANDS_FREE = '/app/dev-harness.html?chat=thread_manager&voice=hands-free';
const CALL = '/app/dev-harness.html?chat=thread_manager&voice=call';

test.describe('voice bar', () => {
  test('sits above the columns and takes its own height — nothing is covered', async ({ page }) => {
    await page.goto(HANDS_FREE);
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toBeVisible();
    const barBox = await bar.boundingBox();
    const cols = await page.locator('.three-col').boundingBox();
    expect(barBox).not.toBeNull();
    expect(cols).not.toBeNull();
    // In flow: the bar starts at the top, and the columns start BELOW it.
    expect(barBox!.y).toBeLessThan(4);
    expect(cols!.y).toBeGreaterThanOrEqual(barBox!.y + barBox!.height - 1);
    // A strip, not a takeover.
    expect(barBox!.height).toBeLessThan(90);
    // And it spans the window, so it reads as a mode that is switched on.
    expect(barBox!.width).toBeGreaterThan(1000);
  });

  test('on the desktop shell the bar is compact: one row centred on the traffic lights', async ({
    page,
  }) => {
    await page.goto(CALL);
    await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
    const bar = (await page.getByTestId('voice-bar').boundingBox())!;
    const row = (await page.locator('.voice-bar .vb-row').first().boundingBox())!;
    const lightsCentre = 37;
    expect(Math.abs(row.y + row.height / 2 - lightsCentre)).toBeLessThanOrEqual(1);
    // Tall enough for the lights (bottom edge 43px) and no more than a few px past them.
    expect(bar.height).toBeGreaterThanOrEqual(46);
    expect(bar.height).toBeLessThanOrEqual(52);
    // Every control is still there.
    await expect(page.locator('.voice-bar .vb-action.end')).toBeVisible();
    expect(await page.locator('.voice-bar .vb-action').count()).toBeGreaterThanOrEqual(3);
  });

  test('the running cost sits beside the timer, and is marked when it is an estimate', async ({
    page,
  }) => {
    await page.goto(`${CALL}&voiceCost=0.0234`);
    const cost = page.getByTestId('voice-bar-cost');
    await expect(cost).toHaveText('$0.023');
    const timer = await page.getByTestId('voice-bar-timer').boundingBox();
    const box = await cost.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(timer!.x + timer!.width - 1);
    expect(Math.abs(box!.y - timer!.y)).toBeLessThan(6);
    await page.goto(`${CALL}&voiceCost=0.12~`);
    await expect(page.getByTestId('voice-bar-cost')).toHaveText('≈ $0.12');
    await page.goto(CALL);
    await expect(page.getByTestId('voice-bar-cost')).toHaveCount(0);
  });

  test('the timer and cost have fixed slots, so a growing cost moves nothing to their right', async ({
    page,
  }) => {
    await page.goto(`${CALL}&voiceCost=0.0048`);
    const line = page.getByTestId('voice-bar-line');
    const before = (await line.boundingBox())!.x;
    const timerBefore = (await page.getByTestId('voice-bar-timer').boundingBox())!.width;
    await page.goto(`${CALL}&voiceCost=12.3456`);
    expect((await line.boundingBox())!.x).toBe(before);
    expect((await page.getByTestId('voice-bar-timer').boundingBox())!.width).toBe(timerBefore);
    const nums = await page
      .getByTestId('voice-bar-cost')
      .evaluate((el) => getComputedStyle(el).fontVariantNumeric);
    expect(nums).toContain('tabular-nums');
  });

  test('hands-free says the word that wakes it', async ({ page }) => {
    await page.goto(HANDS_FREE);
    await expect(page.getByTestId('voice-bar-head')).toContainText('Hands-free');
    await expect(page.getByTestId('voice-bar-note')).toContainText('Start with');
    await expect(page.getByTestId('voice-bar-note')).toContainText('patch');
  });

  test('a dropped utterance is shown, greyed, as heard-but-not-sent', async ({ page }) => {
    await page.goto(`${HANDS_FREE}&voiceLine=${encodeURIComponent('hello, how is it going')}`);
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-state', 'heard');
    await expect(page.getByTestId('voice-bar-note')).toContainText('not addressed, so not sent');
    const opacity = await page
      .getByTestId('voice-bar-note')
      .evaluate((el) => getComputedStyle(el).opacity);
    expect(Number(opacity)).toBeLessThan(1);
  });

  test('a call gets the same bar, and never asks for an address word', async ({ page }) => {
    await page.goto(CALL);
    await expect(page.getByTestId('voice-bar-head')).toContainText('On call');
    await expect(page.getByTestId('voice-bar-wave')).toBeVisible();
    await expect(page.getByTestId('voice-bar-line')).not.toContainText('Listening');
    // Controls are reachable — the capsule's one advantage was that it was
    // clickable, and the bar must not lose it.
    await expect(page.getByTestId('voice-bar-mute')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mode')).toBeVisible();
    await expect(page.getByTestId('voice-bar-pause')).toBeVisible();
    await expect(page.getByTestId('voice-bar-end')).toBeVisible();
  });

  test('pause keeps the call on the bar, reading Paused with Resume and End', async ({ page }) => {
    await page.goto(CALL);
    await page.getByTestId('voice-bar-pause').click();
    const bar = page.getByTestId('voice-bar');
    await expect(bar).toHaveAttribute('data-state', 'paused');
    await expect(page.getByTestId('voice-bar-line')).toHaveText('Paused');
    await expect(page.getByTestId('voice-bar-head')).toContainText('On call');
    await expect(page.getByTestId('voice-bar-resume')).toBeVisible();
    await expect(page.getByTestId('voice-bar-end')).toBeVisible();
    await expect(page.getByTestId('voice-bar-mute')).toHaveCount(0);
    // Still a strip in flow, not removed.
    const box = await bar.boundingBox();
    expect(box!.y).toBeLessThan(4);
  });

  test('on a phone a long transcript wraps and the bar grows instead of overflowing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const long = 'this is a long thing that was said out loud and it keeps going '.repeat(4);
    await page.goto(`${HANDS_FREE}&voiceLine=${encodeURIComponent(long)}`);
    const text = page.getByTestId('voice-bar-note');
    await expect(text).toBeVisible();
    const m = await text.evaluate((el) => ({
      clipped: el.scrollWidth > el.clientWidth + 1,
      height: el.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(el).lineHeight) || 16,
    }));
    expect(m.clipped).toBe(false);
    expect(m.height).toBeGreaterThan(m.line * 2);
    const bar = await page.getByTestId('voice-bar').evaluate((el) => ({
      over: el.scrollWidth > el.clientWidth + 1,
    }));
    expect(bar.over).toBe(false);
    await expect(page.getByTestId('voice-bar-end')).toBeVisible();
  });
});
