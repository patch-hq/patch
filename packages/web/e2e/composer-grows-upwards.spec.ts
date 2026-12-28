import { test, expect, type Locator, type Page } from '@playwright/test';
import { fakeMicScript } from './support/fakeMic.js';

// spec/14 § Composer — the input grows UPWARD (Todoist 6hWM34ph8Ph4vwcc:
// "patch need to be able to expand text box upwards if its long").
//
// `composer-transcript-layout.spec.ts` already proves the field auto-grows and
// caps. What it does NOT prove is the DIRECTION: that the extra height is taken
// from the transcript above rather than pushing the composer down off the
// window. That is what these measure — the composer's own bottom edge must not
// move as the field grows, and the transcript must give up the space.

const HARNESS = '/app/dev-harness.html?chat=chat_bus';

/** A paste comfortably past the cap. */
const LONG = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of a long message`).join('\n');

async function box(
  page: import('@playwright/test').Page,
  selector: string,
): Promise<{ top: number; bottom: number; height: number }> {
  return page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, height: r.height };
  });
}

test.describe('composer grows upwards', () => {
  test('the composer bottom edge does not move as the input grows', async ({ page }) => {
    await page.goto(HARNESS);
    const input = page.locator('.composer-input');
    await input.click();

    const oneLine = await box(page, '.composer');
    await input.fill('one\ntwo\nthree\nfour\nfive');
    await page.waitForTimeout(80);
    const several = await box(page, '.composer');
    await input.fill(LONG);
    await page.waitForTimeout(80);
    const capped = await box(page, '.composer');

    // Grew.
    expect(several.height).toBeGreaterThan(oneLine.height + 30);
    expect(capped.height).toBeGreaterThan(several.height);
    // Upwards: the bottom stayed where it was (sub-pixel tolerance only)...
    expect(Math.abs(several.bottom - oneLine.bottom)).toBeLessThan(2);
    expect(Math.abs(capped.bottom - oneLine.bottom)).toBeLessThan(2);
    // ...and the top rose by the whole of the growth.
    expect(oneLine.top - capped.top).toBeGreaterThan(30);
  });

  test('the transcript yields the space rather than being pushed off-screen', async ({ page }) => {
    await page.goto(HARNESS);
    const input = page.locator('.composer-input');
    await input.click();
    const streamBefore = await box(page, '.chat-stream');
    const composerBefore = await box(page, '.composer');

    await input.fill(LONG);
    await page.waitForTimeout(80);
    const streamAfter = await box(page, '.chat-stream');
    const composerAfter = await box(page, '.composer');

    // The transcript shrank by what the composer gained; nothing overflowed the
    // window, which is what "pushed off-screen" would look like.
    expect(streamAfter.height).toBeLessThan(streamBefore.height);
    const gained = composerAfter.height - composerBefore.height;
    const lost = streamBefore.height - streamAfter.height;
    expect(Math.abs(gained - lost)).toBeLessThan(2);
    const viewport = page.viewportSize();
    expect(composerAfter.bottom).toBeLessThanOrEqual((viewport?.height ?? 800) + 1);
  });
});

// The chip mirror and the dictation preview are painted over a transparent
// textarea, so a long message must keep each in step with it: scrolling, wrapping
// and height. Todoist 6hpMXjw684whFPW6 and 6hwpWHvH64WpwFXc ("cursor sometimes in
// wrong place") are the chip mirror's.

const SKILL_CHAT = '/app/dev-harness.html?chat=chat_skill';

async function stubSkills(page: Page): Promise<void> {
  await page.route('**/api/skills**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skills: ['plant'],
        paths: { plant: '/x/plant/SKILL.md' },
        descriptions: { plant: 'Sow.' },
        frontmatter: { plant: { name: 'plant', description: 'Sow.', 'user-invocable': 'true' } },
      }),
    }),
  );
}

test('chip mirror scrolls and wraps with the textarea on a long message', async ({ page }) => {
  await stubSkills(page);
  await page.goto(SKILL_CHAT);
  const input = page.getByTestId('composer-input');
  const long = Array.from(
    { length: 60 },
    (_, i) => `line ${i + 1} https://example.com/${'x'.repeat(60)}`,
  ).join('\n');
  await input.fill(`/plant ${long}`);
  const mirror = page.getByTestId('composer-chip-mirror');
  await expect(mirror).toBeVisible();
  await input.evaluate((el: HTMLTextAreaElement) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  const m = await page.evaluate(() => {
    const t = document.querySelector<HTMLTextAreaElement>('[data-testid=composer-input]')!;
    const c = document.querySelector<HTMLElement>('[data-testid=composer-chip-mirror]')!;
    return {
      ta: t.scrollTop,
      th: t.scrollHeight,
      mh: c.scrollHeight,
      tc: t.clientHeight,
      mc: c.clientHeight,
      mirror: c.scrollTop,
      taWidth: t.clientWidth,
      mirrorTextWidth:
        c.clientWidth -
        parseFloat(getComputedStyle(c).paddingLeft) -
        parseFloat(getComputedStyle(c).paddingRight),
      taTextWidth:
        t.clientWidth -
        parseFloat(getComputedStyle(t).paddingLeft) -
        parseFloat(getComputedStyle(t).paddingRight),
    };
  });
  expect(m.ta).toBeGreaterThan(0);
  expect(Math.abs(m.mirror - m.ta)).toBeLessThan(2);
  expect(Math.abs(m.mirrorTextWidth - m.taTextWidth)).toBeLessThan(1.5);
});

test('chip mirror is as tall as the textarea when the text ends in a newline', async ({ page }) => {
  await stubSkills(page);
  await page.goto(SKILL_CHAT);
  const input = page.getByTestId('composer-input');
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1} words words words`);
  await input.fill(`/plant ${lines.join('\n')}\n`);
  await expect(page.getByTestId('composer-chip-mirror')).toBeVisible();
  await input.evaluate((el: HTMLTextAreaElement) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
  });
  const m = await page.evaluate(() => {
    const t = document.querySelector<HTMLTextAreaElement>('[data-testid=composer-input]')!;
    const c = document.querySelector<HTMLElement>('[data-testid=composer-chip-mirror]')!;
    return { ta: t.scrollTop, th: t.scrollHeight, mirror: c.scrollTop, mh: c.scrollHeight };
  });
  expect(m.ta).toBeGreaterThan(0);
  expect(Math.abs(m.mh - m.th)).toBeLessThan(2);
  expect(Math.abs(m.mirror - m.ta)).toBeLessThan(2);
});

// Live dictation (spec/07 § Dictation into the composer): the host's interim
// transcript is drawn in the input itself, with the mic and WebSocket stubbed
// at their boundary.

/** A surface credential JWT — shape only; nothing here verifies a signature. */
const CREDENTIAL = (() => {
  const b64 = (o: unknown): string =>
    Buffer.from(JSON.stringify(o))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${b64({ alg: 'EdDSA', typ: 'JWT' })}.${b64({
    surface_id: 'surface_e2e',
    surface_kind: 'web',
  })}.sig`;
})();

const BOOT = `
  window.localStorage.setItem('patch.credential.v1', ${JSON.stringify(CREDENTIAL)});
  ${fakeMicScript()}
  // A host that re-transcribes the growing prefix: two passes, the second
  // rewriting the first, which is the jitter the preview styling exists for.
  const RealWS = window.WebSocket;
  window.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    binaryType = 'arraybuffer';
    constructor(url) {
      super();
      this.url = url;
      setTimeout(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event('open'));
      }, 0);
    }
    send(data) {
      if (typeof data !== 'string') return; // mic PCM frames
      const frame = JSON.parse(data);
      if (frame.type !== 'audio.session_start') return;
      const say = (text, delay) =>
        setTimeout(() => {
          this.dispatchEvent(
            new MessageEvent('message', {
              data: JSON.stringify({
                type: 'audio.transcript_partial',
                sessionId: frame.sessionId,
                text,
              }),
            }),
          );
        }, delay);
      const long = Array.from({length: 40}, (_, i) => 'word' + i).join(' ');
      say(long, 30);
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close'));
    }
  };
  window.__RealWS = RealWS;
`;

async function stubVoiceRoutes(page: import('@playwright/test').Page): Promise<void> {
  await page.route('**/api/auth/me', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        account: { accountId: 'acct_e2e', userPublicKey: 'pk', createdAt: 0 },
      }),
    }),
  );
  await page.route('**/api/voice/token', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        token: 't',
        sessionId: 'sess_e2e',
        audioUrl: '/audio/sess_e2e',
        expiresAt: Date.now() + 60_000,
      }),
    }),
  );
}

/**
 * Tap the mic: down and up in one page-side call, so the press is unambiguously
 * a tap. Waits for the button first — a disabled one (the composer before its
 * host reports in) gets no mousedown at all, and a tap dispatched straight after
 * load on a slow runner did nothing.
 */
async function tapMic(mic: Locator): Promise<void> {
  await expect(mic).toBeEnabled();
  await mic.evaluate((el) => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

const DICTATION_CHAT = '/app/dev-harness.html?chat=thread_manager';

// A long dictation is drawn in the input itself. The box must grow with it (up
// to its cap, then scroll inside itself) so the text never spills past it onto
// the toolbar.
test('composer grows with a long live dictation', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 360, height: 640 });
  await page.addInitScript(BOOT);
  await stubVoiceRoutes(page);
  await page.goto(`${DICTATION_CHAT}&ws=fake`);
  const input = page.getByTestId('composer-input');
  await input.click();
  await tapMic(page.getByTestId('voice-note-btn'));
  await expect(input).toHaveValue(/word39/);
  const measure = () =>
    page.evaluate(() => {
      const i = document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"]')!;
      const row = i.closest('.composer-row')!;
      const toolbar = row.querySelector(
        '.composer-actions, .composer-toolbar',
      ) as HTMLElement | null;
      return {
        inputH: i.offsetHeight,
        cap: Math.round(window.innerHeight * 0.25),
        scroll: i.scrollHeight,
        client: i.clientHeight,
        inputBottom: i.getBoundingClientRect().bottom,
        toolbarTop: toolbar ? toolbar.getBoundingClientRect().top : null,
      };
    });
  // Fits entirely, or is at the cap and scrolls inside itself. Poll: the box
  // grows in a layout effect that can land late on a loaded runner.
  await expect
    .poll(async () => {
      const r = await measure();
      return r.inputH >= r.cap - 1 || r.scroll <= r.client;
    })
    .toBe(true);
  const m = await measure();
  expect(m.inputH).toBeGreaterThan(60);
  if (m.toolbarTop !== null) expect(m.inputBottom).toBeLessThanOrEqual(m.toolbarTop + 1);
});
