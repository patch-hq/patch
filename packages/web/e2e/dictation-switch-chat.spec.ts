import { test, expect, type Locator, type Page } from '@playwright/test';

// Real-browser e2e for the live dictation preview (spec/07 § Dictation into the
// composer): while the mic runs, the host's interim transcript is painted
// GREYED behind the composer input, and the input stays editable throughout.
//
// This is the half jsdom cannot answer. The unit tests already assert which
// text goes where; what needs a real browser is that the mirror LINES UP with
// the textarea, that the preview ink is the placeholder grey rather than the
// body ink, and that the textarea's own glyphs go transparent without taking
// the caret with them.
//
// Everything below the component is stubbed at its boundary and nothing above
// it is: the real Composer, the real recorder, the real audioSession decoder
// and the real CSS all run.
//
//   - The mic, because this host has no audio device (Chromium cannot
//     enumerate even its own fake one), so `getUserMedia` returns a real but
//     silent Web Audio MediaStream.
//   - The WebSocket, because there is no host behind the dev harness. The
//     fake speaks the real wire frames: it accepts `audio.session_start` and
//     answers with `audio.transcript_partial`, which is exactly what a host
//     doing prefix re-transcription sends.
//   - `/api/auth/me` and `/api/voice/token`, the two calls that precede the
//     socket, plus the stored surface credential they are read alongside.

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
  navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext();
    return ctx.createMediaStreamDestination().stream; // real stream, real silence
  };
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
      say('remind me to', 30);
      say('remind me to water the', 120);
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close'));
    }
  };
  window.__RealWS = RealWS;
`;

const CHAT = '/app/dev-harness.html?chat=thread_manager';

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

/**
 * Tap a chord as a person does: down, then up 50 ms later BY THE EVENTS' OWN
 * CLOCK. `keyboard.press` sends the keyup only once the page has handled the
 * keydown, so on a loaded runner the two were seconds apart and the tap read
 * as a hold (which commits on release). The app times a hold by the events'
 * `timeStamp`, and this sets them.
 */
async function tapChord(
  page: Page,
  code: 'KeyD' | 'KeyM',
  mods: { meta?: boolean; shift?: boolean; alt?: boolean },
): Promise<void> {
  // The chord reaches the composer's mic, which ignores it while disabled.
  await expect(page.getByTestId('voice-note-btn')).toBeEnabled();
  const cdp = await page.context().newCDPSession(page);
  const modifiers = (mods.alt ? 1 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
  const letter = code.slice(3);
  const key = mods.shift ? letter : letter.toLowerCase();
  const base = { modifiers, key, code, windowsVirtualKeyCode: letter.charCodeAt(0) };
  const at = Date.now() / 1000;
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, timestamp: at });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, timestamp: at + 0.05 });
  await cdp.detach();
}

// "You must never lose my dictation": dictate into chat A's composer, switch to
// chat B in the sidebar. The pop-up shows, and the words land in chat A.
test('dictating in chat A then switching to chat B in the sidebar loses nothing', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.addInitScript(BOOT);
  await stubVoiceRoutes(page);
  await page.route('**/api/voice/transcribe*', (r) =>
    r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ transcript: 'water the ferns' }),
    }),
  );
  await page.goto(`${CHAT}&ws=fake`);
  const a = 'thread_manager';
  const input = page.getByTestId('composer-input');
  await input.click();
  await tapChord(page, 'KeyD', { meta: true, shift: true });
  await expect(input).toHaveValue('remind me to water the');

  // Switch to another chat by clicking its row.
  const rows = page.locator('[data-testid^="chat-row-"]');
  const other = (
    await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice(9)))
  ).find((id) => id !== a)!;
  await page.getByTestId(`chat-row-${other}`).click();
  await expect(page.locator(`[data-testid="composer"][data-chat-id="${other}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid="composer"][data-chat-id="${a}"]`)).toHaveCount(0);

  // The dictation carried on, and the pop-up stands in for the input.
  const pill = page.getByTestId('dictation-popup');
  await expect(pill).toBeVisible();
  await expect(pill).toContainText('remind me to water the');

  // Keep: the words are in chat A's draft, not chat B's.
  await pill.getByRole('button', { name: 'Keep what was said' }).click();
  await expect(pill).toHaveCount(0);
  await expect(page.getByTestId('composer-input')).toHaveValue('');
  await page.getByTestId(`chat-row-${a}`).click();
  await expect(page.getByTestId('composer-input')).toHaveValue('water the ferns');
});

async function boot(page: Page, transcribeDelayMs: number): Promise<{ a: string; b: string }> {
  await page.addInitScript(BOOT);
  await stubVoiceRoutes(page);
  await page.route('**/api/voice/transcribe*', async (r) => {
    await new Promise((res) => setTimeout(res, transcribeDelayMs));
    await r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ transcript: 'water the ferns' }),
    });
  });
  await page.goto(`${CHAT}&ws=fake`);
  const a = 'thread_manager';
  const ids = await page
    .locator('[data-testid^="chat-row-"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.slice(9)));
  return { a, b: ids.find((id) => id !== a)! };
}

test('ending the dictation with the chord and switching chats while it is read loses nothing', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { a, b } = await boot(page, 2500);
  const input = page.getByTestId('composer-input');
  await input.click();
  await input.fill('Shopping:');
  await tapChord(page, 'KeyD', { meta: true, shift: true });
  await expect(page.getByTestId('voice-note-btn')).toHaveAttribute('aria-pressed', 'true');
  await tapChord(page, 'KeyD', { meta: true, shift: true }); // end: now being read
  await page.getByTestId(`chat-row-${b}`).click();
  await expect(page.locator(`[data-testid="composer"][data-chat-id="${a}"]`)).toHaveCount(0);
  await expect(page.getByTestId('dictation-popup')).toBeVisible();
  await expect(page.getByTestId('dictation-popup')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('composer-input')).toHaveValue('');
  await page.getByTestId(`chat-row-${a}`).click();
  await expect(page.getByTestId('composer-input')).toHaveValue('Shopping: water the ferns');
});

test('the chord pressed in chat B ends chat A’s dictation, and its words land in chat A', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const { a, b } = await boot(page, 100);
  await page.getByTestId('composer-input').click();
  await tapChord(page, 'KeyD', { meta: true, shift: true });
  await expect(page.getByTestId('voice-note-btn')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId(`chat-row-${b}`).click();
  await expect(page.getByTestId('dictation-popup')).toBeVisible();
  await tapChord(page, 'KeyD', { meta: true, shift: true });
  await expect(page.getByTestId('dictation-popup')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('composer-input')).toHaveValue('');
  await page.getByTestId(`chat-row-${a}`).click();
  await expect(page.getByTestId('composer-input')).toHaveValue('water the ferns');
});
