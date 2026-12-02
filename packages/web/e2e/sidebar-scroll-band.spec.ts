import { test, expect } from '@playwright/test';
import { insideBand, openReportedState } from './sidebarBand.js';

// spec/14 § Sidebar → Scroll regions. The band that carries the sidebar's
// overflow used to clip it silently: with two drafts and one chat in an 800px
// window the band measured 211px against 329px of content, and nothing said so.
// A freshly saved draft vanished the same way whenever the band had been
// scrolled off its top.
//
// Only a real browser can prove this: it is measured geometry — what actually
// sits inside the band's box — and jsdom has no layout. (The other half of the
// fix, the painted scrollbar, is in sidebar-scroll-cue.spec.ts.)

test.describe('sidebar scroll band', () => {
  test('two drafts and one chat already overflow the band', async ({ page }) => {
    await openReportedState(page);
    const band = await page.evaluate(() => {
      const el = document.querySelector('.sb-scroll') as HTMLElement;
      return {
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        overflowY: getComputedStyle(el).overflowY,
      };
    });
    // This is not a "hundreds of chats" edge case — the smallest realistic
    // sidebar already hides content, which is why the cue matters.
    expect(band.scrollHeight).toBeGreaterThan(band.clientHeight);
    expect(band.overflowY).toBe('auto');
  });

  test('a draft saved while the band is scrolled away is brought into view', async ({ page }) => {
    await openReportedState(page);
    // Scroll the band off its top, so the Drafts section is above the fold.
    await page.evaluate(() => {
      const el = document.querySelector('.sb-scroll') as HTMLElement;
      el.scrollTop = el.scrollHeight;
    });
    expect(
      await page.evaluate(() => (document.querySelector('.sb-scroll') as HTMLElement).scrollTop),
    ).toBeGreaterThan(0);

    // Save a third draft, exactly as the composer does.
    const newId = await page.evaluate(() => {
      const store = (
        window as unknown as {
          __draftStore: {
            getState: () => {
              create: (folder?: string) => string;
              update: (id: string, patch: { text: string }) => void;
            };
          };
        }
      ).__draftStore;
      const id = store.getState().create('/home/tom/projects/portfolio');
      store.getState().update(id, { text: 'third draft' });
      return id;
    });
    await expect(page.getByTestId(`draft-row-${newId}`)).toBeVisible();

    // Three drafts are taller than the band, so what must be in view is the
    // row that just appeared and the header that says what it is — not the
    // whole section.
    const row = await insideBand(page, `[data-testid="draft-row-${newId}"]`);
    expect(
      row.inside,
      `the new draft row ${JSON.stringify(row.el)} must sit inside the band ${JSON.stringify(row.band)}`,
    ).toBe(true);
    // The new draft leads the list (draftStore.create prepends), so the header
    // that says what it is comes with it.
    const head = await insideBand(page, '[data-testid="drafts-section"] .folder-head');
    expect(
      head.inside,
      `the Drafts header ${JSON.stringify(head.el)} must sit inside the band ${JSON.stringify(head.band)}`,
    ).toBe(true);
  });
});
