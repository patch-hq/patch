import { expect, type Locator } from '@playwright/test';

/** Nothing covers it. An approving answer waits, disabled, until its request has been read to the end. */
export const inReach = (answer: Locator): Promise<void> =>
  expect
    .poll(() =>
      answer.evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        el.style.pointerEvents = 'auto';
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        el.style.pointerEvents = '';
        return hit !== null && el.contains(hit);
      }),
    )
    .toBe(true);
