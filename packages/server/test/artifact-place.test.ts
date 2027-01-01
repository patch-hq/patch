// spec/14 § Artifacts — Keeping the user's place: a page that loads again opens as it was left.
// The script under test is served in every artifact, and runs here in a real browser: in a frame,
// as the web app shows a page, and beside a WebView's bridge, as the phone does.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Frame, Page } from 'playwright';
import { liveShim, storageShim } from '../src/http/content-shim.js';
import { PLACE_SHIM } from '../src/http/place-shim.js';

const tall = '<div style="height:4000px;width:3000px">long</div>';
const INNER = `<style>body{margin:0;height:100vh;overflow:hidden}main{height:100vh;overflow:auto;scroll-behavior:smooth}</style><header></header><main>${tall}</main>`;
/** Shown with no doctype, where the body is what scrolls the document. */
const QUIRKS = `<p>quirks</p>${tall}`;
const LIVE =
  storageShim(null) +
  liveShim({
    rev: 0,
    data: null,
    version: 'v',
    base: 'http://artifact.test/a',
    acts: true,
  });
const page = (body: string): string =>
  `${body === QUIRKS ? '' : '<!doctype html>'}<html><head>${LIVE}${PLACE_SHIM}</head><body>${body}</body></html>`;

interface Place {
  scroll: Record<string, [number, number]>;
  presses: { target: { label: string }; change: { is: Record<string, string | null> } }[];
  fields: { value: unknown }[];
}

interface Shown {
  pg: Page;
  /** Loads `body` in place of what is shown, and hands it the last position, as the apps do. */
  load: (body: string) => Promise<Frame>;
  at: () => Promise<Place | undefined>;
  /** What the page has asked to send its agent. */
  sent: () => Promise<string[]>;
}

let browser: Browser;
beforeAll(async () => {
  browser = await (await import('playwright')).chromium.launch();
});
afterAll(() => browser.close());

async function inFrame(): Promise<Shown> {
  const pg = await browser.newPage();
  await pg.setContent(
    `<script>var at,sent=[];addEventListener('message',function(e){if(e.data.type==='patch:artifact-scroll')at=e.data.at;if(e.data.type==='patch:artifact-action')sent.push(e.data.text)});function show(html){return new Promise(function(done){var f=document.querySelector('iframe');f.onload=function(){if(at)f.contentWindow.postMessage({type:'patch:artifact-restore-scroll',at:at},'*');done()};f.srcdoc=html})}</script><iframe sandbox="allow-scripts" style="width:400px;height:400px"></iframe>`,
  );
  return {
    pg,
    load: async (body) => {
      await pg.evaluate(`show(${JSON.stringify(page(body)).replace(/</g, '\\u003c')})`);
      return pg.frames()[1]!;
    },
    at: () => pg.evaluate('at'),
    sent: () => pg.evaluate('sent'),
  };
}

async function inWebView(): Promise<Shown> {
  const pg = await browser.newPage({ viewport: { width: 400, height: 400 } });
  let at: Place | undefined;
  const sent: string[] = [];
  await pg.exposeFunction('said', (data: string) => {
    const m = JSON.parse(data) as { type: string; at: typeof at; text: string };
    if (m.type === 'patch:artifact-scroll') at = m.at;
    if (m.type === 'patch:artifact-action') sent.push(m.text);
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
        await pg.evaluate(
          `window.postMessage(${JSON.stringify({ type: 'patch:artifact-restore-scroll', at })},'*')`,
        );
      return pg.mainFrame();
    },
    at: async () => at,
    sent: async () => sent,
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
      await expect
        .poll(async () => Object.values((await at())?.scroll ?? {}))
        .toEqual([[120, 900]]);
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
      await expect.poll(async () => Object.values((await at())?.scroll ?? {})).toEqual([[0, 900]]);
      const again = await load(
        INNER.replace(tall, '<div id="late" style="height:600px">short</div>'),
      );
      await expect.poll(() => top(again, MAIN)).toBeGreaterThan(0);
      await pg.waitForTimeout(250);
      expect(Object.values((await at())!.scroll)).toEqual([[0, 900]]);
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
      await expect.poll(async () => Object.values((await at())?.scroll ?? {})).toEqual([[0, 900]]);
      const again = await load(
        INNER.replace(tall, '<div id="late" style="height:600px">short</div>'),
      );
      await expect.poll(() => top(again, MAIN)).toBeGreaterThan(0);
      await again.locator('main').click();
      await again.evaluate(
        `${MAIN}.scrollTo({top:50,behavior:'instant'});document.getElementById('late').style.height='4000px'`,
      );
      await expect.poll(async () => Object.values((await at())!.scroll)).toEqual([[0, 50]]);
      expect(await top(again, MAIN)).toBe(50);
    } finally {
      await pg.close();
    }
  });

  describe('keeps what was opened', () => {
    /** Tabs marked only by a class, drawn again whole at each press, as many pages do it. */
    const tabs = (names: string[], extra = ''): string => `<div id="app"></div>${extra}<script>
      var on=${JSON.stringify(names[0])};
      function draw(){document.getElementById('app').innerHTML='<nav>'+${JSON.stringify(names)}.map(function(n){return '<button class="tab'+(n===on?' active':'')+'"><span>'+n+'</span></button>'}).join('')+'</nav><main style="height:200px;overflow:auto"><h1>'+on+'</h1>${tall.replace(/"/g, '\\"')}</main>';
      document.querySelectorAll('.tab').forEach(function(b){b.onclick=function(){on=b.textContent;draw()}})}
      draw();</script>`;
    const heading = (f: Frame): Promise<string> => f.locator('h1').innerText();

    it('the tab, and how far it was scrolled, though the new version has another tab first', async () => {
      const { pg, load, at } = await show();
      try {
        const first = await load(tabs(['Dish', 'Shopping', 'Steps']));
        await first.locator('text=Steps').click();
        await first.evaluate(`${MAIN}.scrollTo({top:700,behavior:'instant'})`);
        await expect
          .poll(async () => Object.values((await at())?.scroll ?? {}))
          .toEqual([[0, 700]]);
        for (let i = 0; i < 2; i++) {
          const again = await load(tabs(['Notes', 'Dish', 'Shopping', 'Steps']));
          await expect.poll(() => heading(again)).toBe('Steps');
          await expect.poll(() => top(again, MAIN)).toBe(700);
        }
      } finally {
        await pg.close();
      }
    });

    it('the last tab pressed, when several were', async () => {
      const { pg, load, at } = await show();
      try {
        const first = await load(tabs(['Dish', 'Shopping', 'Steps']));
        await first.locator('text=Steps').click();
        await first.locator('text=Shopping').click();
        await expect
          .poll(async () => (await at())?.presses.map((p) => p.target.label))
          .toEqual(['Shopping']);
        expect(await heading(await load(tabs(['Dish', 'Shopping', 'Steps'])))).toBe('Shopping');
      } finally {
        await pg.close();
      }
    });

    const SECTIONS = `<details><summary>Method</summary>Stir</details>
      <h3 onclick="this.nextElementSibling.hidden=!this.nextElementSibling.hidden">Notes</h3><p hidden>Salt</p>
      <h3 onclick="this.nextElementSibling.hidden=!this.nextElementSibling.hidden">Extra</h3><p hidden>Lime</p>`;
    const open = (f: Frame): Promise<boolean[]> =>
      f.evaluate(
        "[document.querySelector('details').open].concat(Array.from(document.querySelectorAll('p'),function(p){return !p.hidden}))",
      );

    it('the sections, and never shuts one the new version opens by itself', async () => {
      const { pg, load, at } = await show();
      try {
        const first = await load(SECTIONS);
        await first.locator('text=Method').click();
        await first.locator('text=Notes').click();
        await first.locator('text=Extra').click();
        await first.locator('text=Extra').click();
        await expect
          .poll(async () => (await at())?.presses.map((p) => p.change.is))
          .toEqual([{ open: '' }, { hidden: null }, { hidden: '' }]);
        expect(await open(await load(SECTIONS))).toEqual([true, true, false]);
        const opened = SECTIONS.replace('<details>', '<details open>').replace(
          '<p hidden>Salt',
          '<p>Salt',
        );
        expect(await open(await load(opened))).toEqual([true, true, false]);
      } finally {
        await pg.close();
      }
    });
  });

  it('keeps what is half typed, ticked and chosen, tells the page of it, and never holds a password', async () => {
    const { pg, load, at } = await show();
    try {
      const form = `<textarea name="note"></textarea><input type="checkbox" name="done">
        <select name="size"><option>S</option><option>L</option></select><input type="password" name="pw">
        <output></output><script>document.querySelector('textarea').oninput=function(e){document.querySelector('output').textContent=e.target.value.length}</script>`;
      const first = await load(form);
      await first.locator('textarea').pressSequentially('two\nlines');
      await first.locator('[name=done]').click();
      await first.locator('select').press('L');
      await first.locator('[name=pw]').pressSequentially('hunter2');
      await expect.poll(async () => (await at())?.fields.length).toBe(3);
      expect(JSON.stringify(await at())).not.toContain('hunter2');
      const again = await load(`<p>New first line</p>${form}`);
      await expect.poll(() => again.locator('textarea').inputValue()).toBe('two\nlines');
      expect(await again.locator('[name=done]').isChecked()).toBe(true);
      expect(await again.locator('select').inputValue()).toBe('L');
      expect(await again.locator('output').innerText()).toBe('9');
    } finally {
      await pg.close();
    }
  });

  it('never sends the agent anything by being put back', async () => {
    const { pg, load, at, sent } = await show();
    try {
      const choice = (acts: boolean): string =>
        `<script type="application/json" id="patch-actions">{"Chose":{"wake":true}}</script><button class="off" onclick="this.className='on';${acts ? "patch.act('Chose')" : ''}">Pick</button>`;
      const first = await load(choice(true));
      await first.locator('button').click();
      await expect.poll(sent).toEqual(['Chose']);
      await expect.poll(async () => (await at())?.presses).toEqual([]);
      // Pressed on a version that sent nothing, and put back on one that would.
      const quiet = await load(choice(false));
      await quiet.locator('button').click();
      await expect.poll(async () => (await at())?.presses.length).toBe(1);
      const again = await load(choice(true));
      await expect.poll(() => again.locator('button').getAttribute('class')).toBe('on');
      await pg.waitForTimeout(200);
      expect(await sent()).toEqual(['Chose']);
    } finally {
      await pg.close();
    }
  });
});
