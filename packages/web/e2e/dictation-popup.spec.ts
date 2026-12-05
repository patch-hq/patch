import { test, expect, type Page } from '@playwright/test';

// spec/07 § Dictation into the composer — When the input is off screen: a
// dictation whose input is not showing is shown in a floating pill (Natter's
// HUD) with its live words, and the pill goes when the input is back. Real
// browser, dev harness, real CSS.
test.use({ viewport: { width: 1280, height: 800 } });

type Store = {
  getState(): {
    begin(t: unknown, c: unknown): number;
    setPartial(token: number, text: string): void;
    setVisible(token: number, v: boolean): void;
    setPhase(token: number, p: string, e?: string): void;
    end(token: number): void;
  };
};

async function begin(page: Page, calls: string[]): Promise<number> {
  return page.evaluate((log) => {
    const st = (window as unknown as { __dictationStore: Store }).__dictationStore.getState();
    return st.begin(
      { kind: 'composer', id: 'c1', label: 'Puppy Care Logging' },
      {
        stop: () => (log as string[]).push('stop'),
        cancel: () => (log as string[]).push('cancel'),
      },
    );
  }, calls);
}
const call = (page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(
    ([f, a]) => {
      const st = (window as unknown as { __dictationStore: Store }).__dictationStore.getState();
      (st as unknown as Record<string, (...x: unknown[]) => void>)[f as string]!(
        ...(a as unknown[]),
      );
    },
    [fn, args] as const,
  );

test('the pop-up shows live words while the input is off screen, and goes when it is back', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=thread_manager');
  const pill = page.getByTestId('dictation-popup');
  await expect(pill).toHaveCount(0);

  const token = await begin(page, []);
  // The input is on screen: its own preview shows the words, no pop-up.
  await expect(pill).toHaveCount(0);

  await call(page, 'setVisible', token, false);
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('Listening…');
  await expect(pill).toContainText('Into Puppy Care Logging');

  await call(
    page,
    'setPartial',
    token,
    'make the heading a bit bigger and then move the dog photo above the feeding schedule so it is the first thing you see when you open the screen',
  );
  await expect(page.getByTestId('dictation-popup-text')).toContainText('make the heading');

  // Natter's placement: bottom centre, floating over the app, glass pill.
  const box = (await pill.boundingBox())!;
  expect(Math.abs(box.x + box.width / 2 - 640)).toBeLessThan(4);
  expect(box.y).toBeGreaterThan(800 - 260);
  expect(box.y + box.height).toBeLessThan(800 - 8);
  expect(await pill.evaluate((el) => getComputedStyle(el).borderRadius)).toBe('22px');

  await page.screenshot({
    path: process.env['DICTATION_SHOT'] ?? 'test-results/dictation-popup.png',
  });
  await call(page, 'setPhase', token, 'transcribing');
  await expect(page.getByTestId('dictation-popup-text')).toContainText('make the heading');

  await call(page, 'setVisible', token, true);
  await expect(pill).toHaveCount(0);
});

test('its buttons keep or discard, and it can be dragged where it is out of the way', async ({
  page,
}) => {
  await page.goto('/app/dev-harness.html?chat=thread_manager');
  const calls: string[] = [];
  await page.exposeFunction('__log', (s: string) => calls.push(s));
  const token = await page.evaluate(() => {
    const st = (window as unknown as { __dictationStore: Store }).__dictationStore.getState();
    return st.begin(
      { kind: 'pad', id: 'care', label: 'Care screens' },
      {
        stop: () => void (window as unknown as { __log(s: string): void }).__log('stop'),
        cancel: () => void (window as unknown as { __log(s: string): void }).__log('cancel'),
      },
    );
  });
  await call(page, 'setVisible', token, false);
  const pill = page.getByTestId('dictation-popup');
  await expect(pill).toBeVisible();
  const before = (await pill.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + 8);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 - 300, before.y - 200, { steps: 6 });
  await page.mouse.up();
  const after = (await pill.boundingBox())!;
  expect(after.x).toBeLessThan(before.x - 250);
  expect(after.y).toBeLessThan(before.y - 150);
  // Remembered across a reload.
  await page.reload();
  const t2 = await page.evaluate(() => {
    const st = (window as unknown as { __dictationStore: Store }).__dictationStore.getState();
    const id = st.begin(
      { kind: 'pad', id: 'care', label: 'Care screens' },
      { stop() {}, cancel() {} },
    );
    st.setVisible(id, false);
    return id;
  });
  expect(t2).toBeGreaterThan(0);
  const again = (await page.getByTestId('dictation-popup').boundingBox())!;
  expect(Math.abs(again.x - after.x)).toBeLessThan(4);

  await page.evaluate(() => {
    (window as unknown as { __dictationStore: { getState(): { _reset(): void } } }).__dictationStore
      .getState()
      ._reset();
  });
  await page.goto('/app/dev-harness.html?chat=thread_manager');
  const token3 = await page.evaluate(() => {
    const st = (window as unknown as { __dictationStore: Store }).__dictationStore.getState();
    const id = st.begin(
      { kind: 'pad', id: 'care', label: 'Care screens' },
      {
        stop: () => void (window as unknown as { __log(s: string): void }).__log('stop'),
        cancel: () => void (window as unknown as { __log(s: string): void }).__log('cancel'),
      },
    );
    st.setVisible(id, false);
    return id;
  });
  expect(token3).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Keep what was said' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => calls).toEqual(['stop', 'cancel']);
});
