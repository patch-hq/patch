// A picture of every change, for the chat that receives the batch.
//
// Text can name an element but not show what it sits among, so each change is
// drawn on its own screen: the Pad is opened at that screen, at the size the user
// was looking at it, with his other pending edits on that screen applied; the
// page is scrolled to the element and the change is marked on it and numbered
// to match the message. A move shows where the element came from, a deletion
// shows what went, a note sits where he pinned it, a drawing as he drew it.
//
// The design is agent-written, so the browser that draws it is fenced in: pages
// load over HTTP from the Pad's own file route (sandboxed, as anywhere else) and
// every request that is not under that route is aborted.
//
// NO FALLBACK: if a picture cannot be drawn the Send fails and stays pending.
// A change whose element is no longer on its screen still gets a picture of
// the screen, captioned as such, rather than being skipped.

import { mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Change } from './store.js';
import type { Browser, BrowserContext } from 'playwright';
import { chromiumSandboxRefusal } from '@patch/wire/user-namespaces';
import type { Screen } from './screens.js';

const DEFAULT_VIEWPORT = { w: 1280, h: 800 };
const here = dirname(fileURLToPath(import.meta.url));
// Runs inside the design page, so it is plain JS shipped as text.
const ANNOTATE_SRC = (): string => readFileSync(join(here, 'public', 'annotate.js'), 'utf8');

export interface Picture {
  n: number;
  file: string | null;
  found?: boolean;
  problem?: string;
}

/**
 * playwright is heavy and only Send and thumbnails need it: load it on demand.
 * It turns Chromium's own sandbox off unless asked for it.
 */
async function launch(): Promise<Browser> {
  const { chromium } = await import('playwright');
  try {
    return await chromium.launch({ chromiumSandbox: true });
  } catch (err) {
    const refusal = chromiumSandboxRefusal(err, chromium.executablePath());
    if (refusal !== undefined) throw new Error(refusal, { cause: err });
    throw err;
  }
}

/** A browser context that can reach the addresses `reaches` allows and nothing else. */
async function fencedContext(
  browser: Browser,
  reaches: (url: string) => boolean,
  size: { width: number; height: number; deviceScaleFactor: number },
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.deviceScaleFactor,
    serviceWorkers: 'block',
  });
  await ctx.route('**/*', (route) =>
    reaches(route.request().url()) ? route.continue() : route.abort(),
  );
  await ctx.routeWebSocket('**', (ws) => ws.close());
  return ctx;
}

/** One Pad's files; `filesUrl` ends in `/`. */
const filesUnder =
  (filesUrl: string) =>
  (url: string): boolean =>
    url.startsWith(filesUrl);

function screenUrl(filesUrl: string, path: string, query = ''): string {
  const [file, hash] = path.split('#') as [string, string | undefined];
  return `${filesUrl}${file}${query}${hash !== undefined ? `#${hash}` : ''}`;
}

export async function renderChangePictures(opts: {
  changes: Change[];
  screens: Screen[];
  /** Where the pad's files are served, ending in `/`. */
  filesUrl: string;
  outDir: string;
  prefix: string;
}): Promise<Picture[]> {
  const { changes, screens, filesUrl, outDir, prefix } = opts;
  if (!changes.length) return [];
  mkdirSync(outDir, { recursive: true });
  const src = ANNOTATE_SRC();
  const browser = await launch();
  const contexts = new Map<string, BrowserContext>();
  try {
    const out: Picture[] = [];
    for (const [i, c] of changes.entries()) {
      const n = i + 1;
      const screen = screens.find((s) => s.id === c.screen);
      if (!screen) {
        out.push({ n, file: null, problem: `screen "${c.screen}" is no longer in the pad` });
        continue;
      }
      const vp = c.viewport ?? DEFAULT_VIEWPORT;
      const vkey = `${vp.w}x${vp.h}`;
      if (!contexts.has(vkey)) {
        contexts.set(
          vkey,
          await fencedContext(browser, filesUnder(filesUrl), {
            width: vp.w,
            height: vp.h,
            deviceScaleFactor: 2,
          }),
        );
      }
      const page = await contexts.get(vkey)!.newPage();
      try {
        await page.goto(screenUrl(filesUrl, screen.path, `?pad-picture=${n}`), {
          waitUntil: 'load',
          timeout: 20_000,
        });
        await page.waitForTimeout(250);
        const sameScreen = changes.filter((x) => x.screen === c.screen);
        const run = (): Promise<{ found: boolean; needHeight: number }> =>
          page.evaluate(
            `(${src})(${JSON.stringify({ others: sameScreen, cur: c, n })})`,
          ) as Promise<{
            found: boolean;
            needHeight: number;
          }>;
        let { found, needHeight } = await run();
        // A drawing or note taller than the screen gets a taller picture, so
        // none of it is cut off.
        if (needHeight > vp.h) {
          await page.setViewportSize({ width: vp.w, height: Math.min(needHeight, 3000) });
          await page.reload({ waitUntil: 'load' });
          await page.waitForTimeout(250);
          ({ found } = await run());
        }
        const path = join(outDir, `${prefix}-${n}.png`);
        await page.screenshot({ path });
        out.push({ n, file: path, found });
      } finally {
        await page.close();
      }
    }
    return out;
  } finally {
    await browser.close();
  }
}

/** Drawing done one piece at a time, with one browser for as long as there is more. */
export class DrawingQueue {
  private browser: Promise<Browser> | null = null;
  private last: Promise<void> = Promise.resolve();
  private waiting = 0;

  /** `draw` is called when its turn comes, and opens the browser when it is ready for it. */
  add(draw: (open: () => Promise<Browser>) => Promise<void>): Promise<void> {
    this.waiting++;
    const next = this.last
      .catch(() => undefined)
      .then(() => draw(() => (this.browser ??= launch())))
      .finally(async () => {
        if (--this.waiting === 0) await this.close();
      });
    this.last = next;
    return next;
  }

  async close(): Promise<void> {
    const b = this.browser;
    this.browser = null;
    // One that did not open has told whoever was drawing.
    await b?.then(
      (open) => open.close(),
      () => undefined,
    );
  }
}

/** Card thumbnails: each screen at the pad's device size. */
export async function renderThumbnails(opts: {
  open: () => Promise<Browser>;
  /** Where the pad's files are served, ending in `/`. */
  filesUrl: string;
  /** Each screen's `path` in the pad, and the file its picture goes to. */
  items: { path: string; out: string }[];
  device: 'desktop' | 'phone';
}): Promise<void> {
  if (!opts.items.length) return;
  const vp = opts.device === 'phone' ? { width: 390, height: 844 } : { width: 1280, height: 800 };
  const ctx = await fencedContext(await opts.open(), filesUnder(opts.filesUrl), {
    ...vp,
    deviceScaleFactor: 1,
  });
  try {
    for (const item of opts.items) {
      mkdirSync(dirname(item.out), { recursive: true });
      const page = await ctx.newPage();
      try {
        await page.goto(screenUrl(opts.filesUrl, item.path), {
          waitUntil: 'load',
          timeout: 20_000,
        });
        await page.waitForTimeout(300);
        await page.screenshot({ path: item.out });
      } finally {
        await page.close();
      }
    }
  } finally {
    await ctx.close();
  }
}

/** A page that keeps changing, or cannot be drawn, is not drawn again each time its picture is asked for. */
export const KEEP_THUMB_MS = 5 * 60_000;

/** Small pictures of single pages. */
export class ThumbDrawer {
  readonly queue = new DrawingQueue();
  /** By where the picture goes: what is being drawn, and what could not be. */
  private readonly tries = new Map<string, { done: Promise<void>; failedAt?: number }>();

  /** Whoever asks for a picture that is being drawn waits for that one. `address` is read when its turn comes. */
  draw(address: () => string, out: string): Promise<void> {
    const held = this.tries.get(out);
    if (held && Date.now() - (held.failedAt ?? Infinity) < KEEP_THUMB_MS) return held.done;
    const tried: { done: Promise<void>; failedAt?: number } = {
      done: this.queue
        .add(async (open) => picture(open, address(), out))
        .then(
          () => void this.tries.delete(out),
          (err: unknown) => {
            tried.failedAt = Date.now();
            throw err;
          },
        ),
    };
    this.tries.set(out, tried);
    return tried.done;
  }
}

/** The page is one document with its data inside, so it reaches that and nothing else. */
async function picture(open: () => Promise<Browser>, url: string, out: string): Promise<void> {
  const ctx = await fencedContext(await open(), (asked) => asked === url, {
    width: 1280,
    height: 800,
    deviceScaleFactor: 0.5,
  });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'load', timeout: 20_000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}.tmp.jpg`, type: 'jpeg', quality: 80 });
    renameSync(`${out}.tmp.jpg`, out);
  } finally {
    await ctx.close();
  }
}
