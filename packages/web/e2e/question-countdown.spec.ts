import { test, expect, type Page, type Locator } from '@playwright/test';

// spec/14 § Main chat panel — Question prompts: the countdown ring.
//
// App Updates: "patch should show a 1 minute timer on a question, slowly
// going down, a circle pie chart thing. so the user knows when it expires."
//
// Proved in a real browser because the thing asked for is a DRAWN shape: jsdom has
// no stylesheet cascade and no layout, so "the ring is drawn in the card's corner"
// cannot be claimed there. The arithmetic behind it is pinned in
// src/__tests__/QuestionCard.countdown.test.tsx.
//
// `chat_question_timer` seeds two pending questions: one with a minute on it
// and one with three seconds.
const TIMER = '/app/dev-harness.html?chat=chat_question_timer';

/** The ring on the card whose question reads `text`. */
function ringFor(page: Page, text: string): Locator {
  return page
    .locator('[data-testid="question-card"]')
    .filter({ hasText: text })
    .getByTestId('question-countdown');
}

test.describe('the question countdown ring', () => {
  test('is drawn as a real ring in the card corner, not a collapsed nothing', async ({ page }) => {
    await page.goto(TIMER);
    const ring = ringFor(page, 'Which date library');
    await expect(ring).toBeVisible();

    const card = page
      .locator('[data-testid="question-card"]')
      .filter({ hasText: 'Which date library' });
    const geometry = await ring.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const svg = el.querySelector('svg');
      const arc = el.querySelector('.question-countdown-fill');
      if (!svg || !arc) throw new Error('the ring has no svg');
      const arcBox = (arc as SVGGraphicsElement).getBoundingClientRect();
      const cs = getComputedStyle(arc);
      return {
        width: box.width,
        height: box.height,
        right: box.right,
        top: box.top,
        arcWidth: arcBox.width,
        arcHeight: arcBox.height,
        stroke: cs.stroke,
      };
    });
    // A box with actual size — the invisible-control failure mode.
    expect(geometry.width).toBeGreaterThanOrEqual(16);
    expect(geometry.height).toBeGreaterThanOrEqual(16);
    // Round, not a line: the arc's own box is as tall as it is wide.
    expect(Math.abs(geometry.arcWidth - geometry.arcHeight)).toBeLessThanOrEqual(2);
    // …and painted in something, not transparent.
    expect(geometry.stroke).not.toBe('none');
    expect(geometry.stroke).not.toBe('rgba(0, 0, 0, 0)');

    // In the card's top corner, inside it.
    const cardBox = await card.boundingBox();
    if (!cardBox) throw new Error('the question card has no box');
    expect(geometry.right).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    expect(geometry.right).toBeGreaterThan(cardBox.x + cardBox.width - 60);
    expect(geometry.top).toBeGreaterThanOrEqual(cardBox.y);
    expect(geometry.top).toBeLessThan(cardBox.y + 60);
  });
});
