// spec/14 § Artifacts — a page that loads again opens where it was, whatever in it scrolls.
// The script under test is served in every artifact, and runs here in a real browser: in a frame,
// as the web app shows a page, and beside a WebView's bridge, as the phone does.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Frame, Page } from 'playwright';
import { SCROLL_SHIM } from '../src/http/scroll-shim.js';

const tall = '<div style="height:4000px;width:3000px">long</div>';
const INNER = `<style>body{margin:0;height:100vh;overflow:hidden}main{height:100vh;overflow:auto;scroll-behavior:smooth}</style><header></header><main>${tall}</main>`;
/** Shown with no doctype, where the body is what scrolls the document. */
const QUIRKS = `<p>quirks</p>${tall}`;
const page = (body: string): string =>
  `${body === QUIRKS ? '' : '<!doctype html>'}<html><head>${SCROLL_SHIM}</head><body>${body}</body></html>`;

interface Shown {
  pg: Page;
  /** Loads `body` in place of what is shown, and hands it the last position, as the apps do. */
  load: (body: string) => Promise<Frame>;
  at: () => Promise<Record<string, [number, number]> | undefined>;
}

let browser: Browser;
beforeAll(async () => {
  browser = await (await import('playwright')).chromium.launch();
});
afterAll(() => browser.close());

async function inFrame(): Promise<Shown> {
  const pg = await browser.newPage();
  await pg.setContent(
    `<script>var at;addEventListener('message',function(e){if(e.data.type==='patch:artifact-scroll')at=e.data.at})</script><iframe sandbox="allow-scripts" style="width:400px;height:400px"></iframe>`,
  );
  return {
    pg,
    load: async (body) => {
      await pg.evaluate(
        (html) =>
          new Promise<void>((done) => {
            const w = window as unknown as { at: unknown };
            const f = document.querySelector('iframe')!;
            f.onload = () => {
              if (w.at)
                f.contentWindow!.postMessage(
                  { type: 'patch:artifact-restore-scroll', at: w.at },
                  '*',
                );
              done();
            };
            f.srcdoc = html;
          }),
        page(body),
      );
      return pg.frames()[1]!;
    },
    at: () => pg.evaluate('at'),
  };
}

async function inWebView(): Promise<Shown> {
  const pg = await browser.newPage({ viewport: { width: 400, height: 400 } });
  let at: Record<string, [number, number]> | undefined;
  await pg.exposeFunction('said', (data: string) => {
    const m = JSON.parse(data) as { type: string; at: typeof at };
    if (m.type === 'patch:artifact-scroll') at = m.at;
  });
  await pg.addInitScript('window.ReactNativeWebView={postMessage:function(m){said(m)}}');
  let body = '';
  await pg.route('http://artifact.test/', (r) =>
    r.fulfill({ contentType: 'text/html', body: page(body) }),
  );
  return {
    pg,
    load: async (next) => {
      body = next;
      await pg.goto('http://artifact.test/');
      if (at)
        await pg.evaluate((m) => window.postMessage(m, '*'), {
          type: 'patch:artifact-restore-scroll',
          at,
        });
      return pg.mainFrame();
    },
    at: async () => at,
  };
}

const top = (f: Frame, el: string): Promise<number> => f.evaluate(`${el}.scrollTop`);
const MAIN = "document.querySelector('main')";
const DOC = 'document.scrollingElement';

describe.each([
  ['a frame', inFrame],
  ['a WebView', inWebView],
])('a page in %s that loads again', (_name, show) => {
  it.each([
    ['the document', tall, DOC],
    ['the document of a page with no doctype', QUIRKS, DOC],
    ['an element inside it', INNER, MAIN],
  ])('is where it was when what scrolls is %s', async (_what, body, el) => {
    const { pg, load, at } = await show();
    try {
      const first = await load(body);
      await first.evaluate(`${el}.scrollTo({left:120,top:900,behavior:'instant'})`);
      await expect.poll(async () => Object.values((await at()) ?? {})).toEqual([[120, 900]]);
      const again = await load(body);
      await expect.poll(() => top(again, el)).toBe(900);
      expect(await again.evaluate(`${el}.scrollLeft`)).toBe(120);
    } finally {
      await pg.close();
    }
  });

  it('is placed once content that comes after the load is there, and keeps its position till then', async () => {
    const { pg, load, at } = await show();
    try {
      const first = await load(INNER);
      await first.evaluate(`${MAIN}.scrollTo({top:900,behavior:'instant'})`);
      await expect.poll(async () => Object.values((await at()) ?? {})).toEqual([[0, 900]]);
      const again = await load(
        INNER.replace(tall, '<div id="late" style="height:600px">short</div>'),
      );
      await expect.poll(() => top(again, MAIN)).toBeGreaterThan(0);
      await pg.waitForTimeout(250);
      expect(Object.values((await at())!)).toEqual([[0, 900]]);
      await again.evaluate("document.getElementById('late').style.height='4000px'");
      await expect.poll(() => top(again, MAIN)).toBe(900);
    } finally {
      await pg.close();
    }
  });

  it('is left alone from the first touch', async () => {
    const { pg, load, at } = await show();
    try {
      const first = await load(INNER);
      await first.evaluate(`${MAIN}.scrollTo({top:900,behavior:'instant'})`);
      await expect.poll(async () => Object.values((await at()) ?? {})).toEqual([[0, 900]]);
      const again = await load(
        INNER.replace(tall, '<div id="late" style="height:600px">short</div>'),
      );
      await expect.poll(() => top(again, MAIN)).toBeGreaterThan(0);
      await again.locator('main').click();
      await again.evaluate(
        `${MAIN}.scrollTo({top:50,behavior:'instant'});document.getElementById('late').style.height='4000px'`,
      );
      await expect.poll(async () => Object.values((await at())!)).toEqual([[0, 50]]);
      expect(await top(again, MAIN)).toBe(50);
    } finally {
      await pg.close();
    }
  });
});
