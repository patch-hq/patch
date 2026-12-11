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

  test('on the desktop shell the bar is 74px, full width, centred on the traffic lights', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(CALL);
    await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
    const bar = (await page.getByTestId('voice-bar').boundingBox())!;
    const row = (await page.locator('.voice-bar .vb-row').first().boundingBox())!;
    const lightsCentre = 37;
    expect(Math.abs(row.y + row.height / 2 - lightsCentre)).toBeLessThanOrEqual(1);
    // As tall as the sidebar's brand row, so its bottom edge meets the header rule.
    expect(bar.height).toBe(74);
    expect(bar.width).toBe(1280);
    // Every control is a 32px target with an 18px glyph.
    const actions = page.locator('.voice-bar .vb-action');
    expect(await actions.count()).toBeGreaterThanOrEqual(3);
    for (const box of await actions.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        const svg = el.querySelector('svg')!.getBoundingClientRect();
        return { w: r.width, h: r.height, glyph: svg.width };
      }),
    )) {
      expect(box).toEqual({ w: 32, h: 32, glyph: 18 });
    }
    await expect(page.locator('.voice-bar .vb-action.end')).toBeVisible();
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
    await page.evaluate(() => document.fonts.ready);
    const line = page.getByTestId('voice-bar-line');
    const before = (await line.boundingBox())!.x;
    const timerBefore = (await page.getByTestId('voice-bar-timer').boundingBox())!.width;
    await page.goto(`${CALL}&voiceCost=12.3456`);
    await page.evaluate(() => document.fonts.ready);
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

// The desktop bar (overlay title bar): fixed slots, so nothing moves.
const SLOT_IDS = ['voice-bar-head', 'voice-bar-status', 'voice-bar-timer', 'voice-bar-line'];

async function desktopBar(page: import('@playwright/test').Page, url: string, width: number) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(url);
  await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
  await expect(page.getByTestId('voice-bar')).toBeVisible();
}

async function slotBoxes(page: import('@playwright/test').Page) {
  // The slots are measured in `ch` of a webfont: wait for it, or two loads measure two fonts.
  await page.evaluate(() => document.fonts.ready);
  const out: Record<string, { x: number; w: number }> = {};
  for (const id of [...SLOT_IDS, 'voice-bar-end']) {
    const b = (await page.getByTestId(id).boundingBox())!;
    out[id] = { x: Math.round(b.x), w: Math.round(b.width) };
  }
  return out;
}

test.describe('desktop call bar: fixed slots', () => {
  test('nothing moves between listening, thinking, speaking and muted', async ({ page }) => {
    await desktopBar(page, `${CALL}&voiceCost=0.0031`, 1280);
    const listening = await slotBoxes(page);
    for (const q of ['voicePhase=thinking', 'voicePhase=speaking', 'voiceMuted=1']) {
      await page.goto(`${CALL}&voiceCost=0.0031&${q}`);
      await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
      await expect(page.getByTestId('voice-bar')).toBeVisible();
      expect(await slotBoxes(page), q).toEqual(listening);
    }
  });

  test('a long timer and cost move nothing to their right', async ({ page }) => {
    await desktopBar(page, `${CALL}&voiceCost=0.0031&voiceElapsed=7`, 1280);
    const short = await slotBoxes(page);
    await page.goto(`${CALL}&voiceCost=1.2345&voiceElapsed=3764`);
    await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
    await expect(page.getByTestId('voice-bar-timer')).toHaveText(/^1:02:\d\d$/);
    expect(await slotBoxes(page)).toEqual(short);
  });

  test('a cost that arrives later moves nothing', async ({ page }) => {
    await desktopBar(page, CALL, 1280);
    const before = await slotBoxes(page);
    await page.goto(`${CALL}&voiceCost=0.0031`);
    await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
    await expect(page.getByTestId('voice-bar-cost')).toBeVisible();
    expect(await slotBoxes(page)).toEqual(before);
  });

  test('the meter fills what is left: dotted flat line when thinking or muted', async ({
    page,
  }) => {
    await desktopBar(page, CALL, 1280);
    const wave = (await page.getByTestId('voice-bar-wave').boundingBox())!;
    expect(wave.width).toBeGreaterThan(300);
    for (const q of ['voicePhase=thinking', 'voiceMuted=1']) {
      await page.goto(`${CALL}&${q}`);
      await page.evaluate(() => document.documentElement.classList.add('overlay-titlebar'));
      const line = page.getByTestId('voice-bar-line');
      await expect(line).toHaveAttribute('data-flat', '');
      expect((await line.boundingBox())!.width).toBeGreaterThan(300);
      const bg = await line.evaluate((el) => getComputedStyle(el).backgroundImage);
      expect(bg).toContain('radial-gradient');
    }
  });

  test('engines show as an info icon, names only in its tooltip; they fold away at 1000px', async ({
    page,
  }) => {
    await desktopBar(page, `${CALL}&voiceDirect=1`, 1280);
    const slot = page.getByTestId('voice-bar-engines');
    await expect(slot).toBeVisible();
    expect(await slot.evaluate((el) => (el as HTMLElement).innerText)).not.toContain('Groq');
    const pop = slot.getByRole('tooltip');
    await expect(pop).toBeHidden();
    await slot.getByRole('button', { name: 'Engines' }).hover();
    await expect(pop).toBeVisible();
    await expect(pop).toContainText('Groq Whisper');
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(slot).toBeHidden();
    await expect(page.getByTestId('voice-bar-head')).toHaveAttribute('title', /Groq Whisper/);
  });

  for (const width of [760, 1000, 1280]) {
    test(`nothing is clipped at ${width}px, with the longest values and a camera on`, async ({
      page,
    }) => {
      await desktopBar(
        page,
        `${CALL}&voiceDirect=1&voiceMuted=1&voiceVideo=camera&voiceCost=12.3456&voiceElapsed=3764`,
        width,
      );
      const over = await page.evaluate(() => {
        const bar = document.querySelector('.voice-bar')!;
        const barBox = bar.getBoundingClientRect();
        const problems: string[] = [];
        for (const el of bar.querySelectorAll<HTMLElement>('.vb-row > *, .vb-action')) {
          if (getComputedStyle(el).display === 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.right > barBox.right - 15 || r.left < 0) problems.push(el.className + ' outside');
          if (el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('vb-line')) {
            problems.push(el.className + ' clipped');
          }
        }
        return problems;
      });
      expect(over).toEqual([]);
      // Every control is still reachable.
      await expect(page.getByTestId('voice-bar-end')).toBeVisible();
    });
  }

  test('no text on the bar is under 14px', async ({ page }) => {
    await desktopBar(page, `${CALL}&voiceDirect=1&voiceCost=0.0031`, 1280);
    const sizes = await page
      .locator('.voice-bar .vb-row > *')
      .evaluateAll((els) => els.map((el) => parseFloat(getComputedStyle(el).fontSize)));
    for (const px of sizes) expect(px).toBeGreaterThanOrEqual(14);
  });
});
