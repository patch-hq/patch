// A call on a tab held to the one site a person was asked about (spec/02 § Browser — Restricted runs): it
// runs only while the tab is there, and gives back nothing that any other site holds.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Frame, Locator, Page } from 'playwright';
import { siteOf } from './browserSites.js';

/** Where a page is, as a person is asked about it: its site, or its address where that has none. Empty for a blank page. */
export function placeOf(address: string): string {
  if (address === '' || /^about:blank([?#]|$)/.test(address)) return '';
  return siteOf(address) ?? address.slice(0, 200);
}

/** A frame with no address of its own holds what the frame around it wrote there. */
function framePlace(frame: Frame): string {
  const around = frame.parentFrame();
  const url = frame.url();
  return around !== null && (url === '' || url.startsWith('about:'))
    ? framePlace(around)
    : placeOf(url);
}

/** Where what a page loaded came from, when the frame that asked for it is on the same site. */
export function requestPlace(req: {
  url(): string;
  isNavigationRequest(): boolean;
  frame(): Frame;
}): string | undefined {
  const place = placeOf(req.url());
  if (req.isNavigationRequest()) return place;
  try {
    return framePlace(req.frame()) === place ? place : undefined;
  } catch {
    // A service worker's request belongs to no frame.
    return undefined;
  }
}

/** Where a console message was written, when the page and the script are on the same site. */
export const scriptPlace = (page: string, script: string | undefined): string | undefined => {
  const place = placeOf(page);
  return !script || placeOf(script) === place ? place : undefined;
};

export class TabMovedError extends Error {
  readonly code = 'tab_moved';
  constructor(tabId: string, place: string, ran: boolean) {
    super(
      `tab ${tabId} is now on ${place || 'a blank page'}, another site than this call was for. ` +
        (ran
          ? 'The call ran, so do not repeat it, but nothing it returned is given.'
          : 'Nothing ran.') +
        ' Another call on the tab asks a person about the site it is on.',
    );
    this.name = 'TabMovedError';
  }
}

/** What the hold needs to know of a tab. */
export interface HeldTab {
  tabId: string;
  page: Page;
  place: string;
  /** Counts each time the tab went from one place to another. */
  moves: number;
}

const EMBEDS = 'iframe, frame, object, embed';

export class TabHold {
  private readonly held = new AsyncLocalStorage<{ place: string }>();

  /** Runs `call` on a tab at `place`. It is refused when the tab is elsewhere, and its answer when the tab left, even to come back. */
  async run<T>(tab: HeldTab, place: string, call: () => Promise<T> | T): Promise<T> {
    if (tab.place !== place) throw new TabMovedError(tab.tabId, tab.place, false);
    const { moves } = tab;
    const stayed = (): void => {
      if (tab.moves !== moves) throw new TabMovedError(tab.tabId, tab.place, true);
    };
    try {
      const result = await this.held.run({ place }, async () => call());
      stayed();
      return result;
    } catch (err) {
      stayed();
      throw err;
    }
  }

  /** The records a call may give back: all of them, or those of the site it is held to. */
  own<T extends { place?: string | undefined }>(records: readonly T[]): T[] {
    const held = this.held.getStore();
    return records.filter((r) => held === undefined || r.place === held.place);
  }

  /** Whether a call may read this frame. */
  mayRead(frame: Frame): boolean {
    const held = this.held.getStore();
    return held === undefined || framePlace(frame) === held.place;
  }

  frames(page: Page): Frame[] {
    return page.frames().filter((f) => this.mayRead(f));
  }

  /** A selector that reaches into a frame would pass by `frames`. */
  selector(selector: string): string {
    if (this.held.getStore() !== undefined && /internal:|_react|_vue/.test(selector)) {
      throw new Error('use a plain selector here');
    }
    return selector;
  }

  /** What a screenshot blanks out: everything embedded in the page. Refused when some of it cannot be reached to be. */
  async mask(page: Page): Promise<{ mask?: Locator[] }> {
    if (this.held.getStore() === undefined) return {};
    const frames = this.frames(page);
    const mask = frames.map((f) => f.locator(EMBEDS));
    for (const [i, frame] of frames.entries()) {
      if (frame.childFrames().length > (await mask[i]!.count())) {
        throw new Error(
          'the page embeds another page where it cannot be blanked out of a screenshot',
        );
      }
    }
    return { mask };
  }
}
