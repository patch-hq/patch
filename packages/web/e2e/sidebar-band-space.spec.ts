import { test, expect } from '@playwright/test';
import { openReportedState } from './sidebarBand.js';

// spec/14 § Sidebar → Scroll regions: a fixed band claims only the height it
// needs, because every pixel it claims comes out of the chat list.
//
// `.sb` is a flex column, and flex margins NEVER collapse. The sidebar's fixed
// chrome was written in the collapsing idiom anyway — each control carrying
// both a top and a bottom margin — so every adjacent pair was separated by the
// SUM of the two rather than by the one gap the design gives that pair. With
// two drafts and four chats in an 800px window that stacked 10px of gap the
// chrome does not use, straight out of the band that was already 118px short of
// its content.
//
// Only a real browser can answer this: it is measured layout, and jsdom has no
// layout.

/** Every adjacent pair of `.sb` children, with the margins each contributes. */
async function chromeSeams(page: import('@playwright/test').Page): Promise<
  {
    above: string;
    below: string;
    aboveMarginBottom: number;
    belowMarginTop: number;
    gap: number;
  }[]
> {
  return await page.evaluate(() => {
    const sb = document.querySelector('.sb');
    if (sb === null) throw new Error('no .sb');
    const kids = Array.from(sb.children) as HTMLElement[];
    const seams = [];
    for (let i = 0; i < kids.length - 1; i++) {
      const above = kids[i] as HTMLElement;
      const below = kids[i + 1] as HTMLElement;
      seams.push({
        above: above.className.trim(),
        below: below.className.trim(),
        aboveMarginBottom: parseFloat(getComputedStyle(above).marginBottom),
        belowMarginTop: parseFloat(getComputedStyle(below).marginTop),
        gap:
          Math.round(
            (below.getBoundingClientRect().top - above.getBoundingClientRect().bottom) * 2,
          ) / 2,
      });
    }
    return seams;
  });
}

test('the chat list scrolls all the way to the divider above the lifecycle bar', async ({
  page,
}) => {
  await openReportedState(page);
  // A margin between the two bands is a strip the list is clipped short of: rows
  // are sliced a gap above the divider and the scrollbar stops short of it.
  const seam = (await chromeSeams(page)).find(
    (s) => s.above.includes('sb-scroll') && s.below.includes('sb-lifecycle'),
  );
  expect(seam, 'sb-scroll is directly above sb-lifecycle').toBeDefined();
  expect(seam?.gap).toBe(0);
});
