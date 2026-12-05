import { test, expect } from '@playwright/test';

// spec/14 § Running-turn controls — a turn the user stopped, with nothing
// queued behind it, says so and offers Continue (User: "cancelled message
// should show status, and allow retry" — refined so the agent that already
// saw the message gets nudged onward rather than re-sent a duplicate).
//
// jsdom proves the wiring (chat.stopped marks the running turn; Continue sends
// a fresh nudge turn). This proves the affordance with the REAL CSS: the
// status sits under the message it belongs to, reads muted rather than in the
// danger colour a failure gets, and Continue is a real clickable target.
const STOPPED = '/app/dev-harness.html?chat=chat_stopped';
const INTERRUPTED = '/app/dev-harness.html?chat=chat_interrupted';

test.describe('stopped turn status', () => {
  test('the stopped status sits where the reply stopped, after its partial text', async ({
    page,
  }) => {
    await page.goto(STOPPED);
    // Not on the user's message: it follows the reply the turn stopped on.
    await expect(page.getByTestId('msg').first().getByTestId('turn-stopped')).toHaveCount(0);

    const status = page.getByTestId('turn-stopped');
    await expect(status).toContainText('Stopped');
    await expect(status).not.toContainText('cancelled');

    const continueBtn = page.getByTestId('turn-stopped-continue');
    await expect(continueBtn).toHaveText('Continue');
    const box = await continueBtn.boundingBox();
    const reply = await page.getByTestId('msg').nth(1).boundingBox();
    if (!box || !reply) throw new Error('missing stopped-turn boxes');
    // Below the partial reply it cut off, and a real target rather than a sliver.
    expect(box.y).toBeGreaterThan(reply.y + reply.height - 1);
    expect(box.width).toBeGreaterThanOrEqual(60);
    // The divider reads Stopped, a rule, then Continue on the right.
    const rule = await status.locator('.rule').boundingBox();
    if (!rule) throw new Error('missing divider rule');
    expect(rule.x + rule.width).toBeLessThanOrEqual(box.x + 1);
    expect(box.height).toBeGreaterThanOrEqual(16);
  });

  test('reads muted, not in the danger colour a failed turn uses', async ({ page }) => {
    await page.goto(STOPPED);
    const status = page.getByTestId('turn-stopped');
    const colour = await status.locator('.lbl').evaluate((el) => getComputedStyle(el).color);
    const muted = await page
      .getByTestId('msg-content')
      .first()
      .evaluate((el) => getComputedStyle(el).getPropertyValue('--ink-2').trim());
    expect(muted).not.toBe('');
    // The token resolves to an rgb() string on the element; compare channels.
    const toRgb = async (value: string): Promise<string> =>
      page.evaluate((v) => {
        const probe = document.createElement('span');
        probe.style.color = v;
        document.body.appendChild(probe);
        const out = getComputedStyle(probe).color;
        probe.remove();
        return out;
      }, value);
    expect(colour).toBe(await toRgb(muted));
  });

  // The half-streamed reply must settle: a caret still blinking under a
  // stopped turn promises text that is never coming.
  test('the stopped reply keeps its partial text with no streaming caret', async ({ page }) => {
    await page.goto(STOPPED);
    await expect(page.getByTestId('msg').nth(1)).toContainText('Reading the scheduler');
    await expect(page.locator('.stream-caret')).toHaveCount(0);
  });
});

test.describe('interrupted turn status', () => {
  test('an interrupted turn draws no label: the reply stays where it stopped', async ({ page }) => {
    await page.goto(INTERRUPTED);
    await expect(page.getByTestId('msg').first()).toBeVisible();
    await expect(page.getByTestId('turn-interrupted')).toHaveCount(0);
    await expect(page.getByTestId('chat-stream').getByText(/interrupted/i)).toHaveCount(0);
    await expect(page.getByTestId('turn-stopped-continue')).toHaveCount(0);
  });
});
