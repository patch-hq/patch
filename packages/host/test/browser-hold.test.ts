// What a call held to one site may run on and give back (spec/02 § Browser — Restricted runs).

import { describe, expect, it } from 'vitest';
import type { Frame, Page } from 'playwright';
import { placeOf, requestPlace, scriptPlace, TabHold, type HeldTab } from '../src/browserHold.js';

const A = 'https://a.example';
const BANK = 'https://bank.example';

const frame = (url: string, parent: Frame | null = null, embeds = 0): Frame => {
  const children: Frame[] = [];
  const f = {
    url: () => url,
    parentFrame: () => parent,
    childFrames: () => children,
    locator: () => ({ count: async () => embeds }),
  } as unknown as Frame;
  if (parent) parent.childFrames().push(f);
  return f;
};
const pageOf = (...frames: Frame[]) => ({ frames: () => frames }) as unknown as Page;
const tabAt = (place: string): HeldTab => ({ tabId: 't', page: pageOf(), place, moves: 0 });
const goTo = (tab: HeldTab, place: string) => {
  tab.place = place;
  tab.moves++;
};

describe('where a page is', () => {
  it('is its site, its address where it has none, and nothing for a blank page', () => {
    expect(placeOf(`${A}/x?y#z`)).toBe(A);
    expect(placeOf('about:blank')).toBe('');
    expect(placeOf('file:///etc/hosts')).toBe('file:///etc/hosts');
    expect(placeOf(`view-source:${BANK}/`)).toBe(`view-source:${BANK}/`);
  });
});

describe('a held call', () => {
  it('runs on its site and gives its answer', async () => {
    expect(await new TabHold().run(tabAt(A), A, () => 'read')).toBe('read');
  });

  it('does not run when the tab is elsewhere', async () => {
    let ran = false;
    const call = () => void (ran = true);
    await expect(new TabHold().run(tabAt(BANK), A, call)).rejects.toThrow(/bank.*Nothing ran/);
    expect(ran).toBe(false);
  });

  it.each([
    ['left', [BANK]],
    ['left and came back', [BANK, A]],
  ])('gives nothing when the tab %s meanwhile, whether it answered or failed', async (_w, path) => {
    for (const fails of [false, true]) {
      const tab = tabAt(A);
      const call = async () => {
        for (const place of path) goTo(tab, place);
        if (fails) throw new Error('the balance is 12');
        return 'the balance is 12';
      };
      await expect(new TabHold().run(tab, A, call)).rejects.toMatchObject({
        code: 'tab_moved',
        message: expect.not.stringContaining('balance'),
      });
    }
  });
});

describe('what a held call sees', () => {
  const main = frame(`${A}/`, null, 2);
  const bank = frame(`${BANK}/`, main);
  const own = frame(`${A}/part`, main);
  const inBank = frame('about:srcdoc', bank);
  const inOwn = frame('about:srcdoc', own);
  const page = pageOf(main, bank, own, inBank, inOwn);

  it('is the frames of its site, and those they wrote themselves', async () => {
    const hold = new TabHold();
    expect(await hold.run(tabAt(A), A, () => hold.frames(page))).toEqual([main, own, inOwn]);
    expect(hold.frames(page)).toHaveLength(5);
  });

  it('is the records of its site, and none that two sites had a part in', async () => {
    const hold = new TabHold();
    const records = [{ place: A }, { place: BANK }, { place: undefined }];
    expect(await hold.run(tabAt(A), A, () => hold.own(records))).toEqual([{ place: A }]);
    expect(hold.own(records)).toEqual(records);
  });

  it('is a screenshot with every embedded page blanked, or none', async () => {
    const hold = new TabHold();
    const shot = (p: Page) => hold.run(tabAt(A), A, () => hold.mask(p));
    const plain = frame(`${A}/`, null, 1);
    frame(`${BANK}/`, plain);
    expect((await shot(pageOf(plain))).mask).toHaveLength(1);
    const hidden = frame(`${A}/`, null, 0);
    frame(`${BANK}/`, hidden);
    await expect(shot(pageOf(hidden))).rejects.toThrow(/cannot be blanked/);
    expect(await hold.mask(page)).toEqual({});
  });

  it('is not reached by a selector that goes into a frame', async () => {
    const hold = new TabHold();
    const into = 'iframe >> internal:control=enter-frame >> body';
    await expect(hold.run(tabAt(A), A, () => hold.selector(into))).rejects.toThrow(/plain/);
    expect(await hold.run(tabAt(A), A, () => hold.selector('#x'))).toBe('#x');
  });
});

describe('where a record comes from', () => {
  const request = (url: string, from: Frame, isNavigationRequest = false) =>
    requestPlace({
      url: () => url,
      frame: () => from,
      isNavigationRequest: () => isNavigationRequest,
    });

  it("is a site when that site's own page asked it for something", () => {
    const main = frame(`${A}/`);
    expect(request(`${A}/data`, main)).toBe(A);
    expect(request(`${BANK}/`, main, true)).toBe(BANK);
    expect(request(`${BANK}/account.json`, main)).toBeUndefined();
    expect(request(`${A}/data`, frame(`${BANK}/`, main))).toBeUndefined();
    expect(scriptPlace(`${A}/`, `${A}/app.js`)).toBe(A);
    expect(scriptPlace(`${A}/`, undefined)).toBe(A);
    expect(scriptPlace(`${A}/`, `${BANK}/app.js`)).toBeUndefined();
  });
});
