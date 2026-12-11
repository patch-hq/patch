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

test('no seam in the sidebar chrome pays for two margins', async ({ page }) => {
  await openReportedState(page);
  const seams = await chromeSeams(page);
  // Guard the guard: the sidebar really is a stack of fixed rows around the band.
  expect(seams.length).toBeGreaterThanOrEqual(6);
  const doubled = seams.filter((s) => s.aboveMarginBottom > 0 && s.belowMarginTop > 0);
  expect(
    doubled,
    `these seams stack two margins where the design gives one: ${JSON.stringify(doubled)}`,
  ).toEqual([]);
  // And the gap that is drawn is the single margin, not a sum.
  for (const s of seams) {
    expect(s.gap, `gap at ${s.above} | ${s.below}`).toBe(
      Math.max(s.aboveMarginBottom, s.belowMarginTop),
    );
  }
});

test('the band is taller than the chrome used to leave it', async ({ page }) => {
  await openReportedState(page);
  // Short enough that the two drafts and four chats overflow the band.
  await page.setViewportSize({ width: 1280, height: 560 });
  const band = await page.evaluate(() => {
    const el = document.querySelector('.sb-scroll') as HTMLElement;
    return { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight };
  });
  // The band takes every pixel the chrome gives back (`flex: 1 1000 auto`, and
  // the chrome is nowhere near its content height).
  expect(band.clientHeight).toBeGreaterThanOrEqual(140);
  // The band still carries the overflow — nothing here moved it onto the aside.
  expect(band.scrollHeight).toBeGreaterThan(band.clientHeight);
});

test('the sidebar still reads as separate controls, not one fused stack', async ({ page }) => {
  await openReportedState(page);
  const seams = await chromeSeams(page);
  // Reclaiming the doubling must not run the controls together. Only two
  // seams may draw no gap: the list header meeting the chat list and the chat
  // list meeting the bottom nav. Each is separated by a border, not space (the
  // header ends in a divider, and the list runs to the next one on purpose).
  const fused = seams.filter((s) => s.gap === 0).map((s) => `${s.above} | ${s.below}`);
  expect(fused).toEqual(['sidebar-controls | sb-scroll', 'sb-scroll | sb-bottom']);
});

test('the chat list scrolls all the way to the divider above the nav', async ({ page }) => {
  await openReportedState(page);
  // A margin between the two bands is a strip the list is clipped short of: rows
  // are sliced a gap above the divider and the scrollbar stops short of it.
  const seam = (await chromeSeams(page)).find(
    (s) => s.above.includes('sb-scroll') && s.below.includes('sb-bottom'),
  );
  expect(seam, 'sb-scroll is directly above sb-bottom').toBeDefined();
  expect(seam?.gap).toBe(0);
});
