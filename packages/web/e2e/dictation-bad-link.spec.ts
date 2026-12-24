import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  badLink,
  entryText,
  startRealStack,
  withAccountConnected,
  type RealStack,
} from './support/realStack.js';

// spec/07 § Dictation engines: nothing said is lost on a bad connection. A REAL server and the real web app in
// Chromium, whose microphone is a generated WAV (no sound, no device). The live leg is a stand-in for the host
// and its provider, driven from the page; the recording is read through the real transcribe route. The audio is
// marker audio: a word every 0.4 s, each holding its own level, so what the server was given can be read back.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

const pitch = (word: number): number => 200 + 40 * word;
const WORD_SAMPLES = 6400;
const CYCLE = 100;
const dir = mkdtempSync(join(tmpdir(), 'patch-dictation-'));
const wav = join(dir, 'marker.wav');
{
  // 48 kHz stereo, the format Chromium's fake capture reads.
  const frames = WORD_SAMPLES * 3;
  const pcm = Buffer.alloc(CYCLE * frames * 4);
  for (let i = 0; i < CYCLE * frames; i++) {
    // A tone whose pitch is the word's number: a constant level would be filtered out as DC.
    const word = Math.floor(i / frames) + 1;
    const v = Math.round(12000 * Math.sin((2 * Math.PI * pitch(word) * (i % frames)) / 48000));
    pcm.writeInt16LE(v, i * 4);
    pcm.writeInt16LE(v, i * 4 + 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(2, 22);
  head.writeUInt32LE(48000, 24);
  head.writeUInt32LE(48000 * 4, 28);
  head.writeUInt16LE(4, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(pcm.length, 40);
  writeFileSync(wav, Buffer.concat([head, pcm]));
}
test.use({
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
    ],
  },
});

/** The word numbers a clip holds, read off its WAV: one per 0.4 s window. */
function wordsOf(audio: Buffer): number[] {
  const pcm = new Int16Array(
    audio.buffer.slice(audio.byteOffset + 44, audio.byteOffset + audio.length),
  );
  const out: number[] = [];
  const mid = WORD_SAMPLES / 4;
  for (let i = 0; i + WORD_SAMPLES <= pcm.length; i += WORD_SAMPLES) {
    let crossings = 0;
    for (let j = i + mid + 1; j < i + WORD_SAMPLES - mid; j++)
      if (pcm[j - 1]! < 0 !== pcm[j]! < 0) crossings++;
    const hz = crossings / 2 / ((WORD_SAMPLES - 2 * mid) / 16000);
    out.push(hz < 100 ? 0 : Math.round((hz - 200) / 40));
  }
  return out;
}

let stack: RealStack;
let reads: Array<{ seconds: number; words: number[] }> = [];
let failNextRead = false;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stack = await startRealStack({
    transcribe: async (audio) => {
      const words = wordsOf(audio);
      reads.push({ seconds: words.length * 0.4, words });
      if (failNextRead) {
        failNextRead = false;
        throw new Error('the transcriber is not answering');
      }
      return words.map((w) => `w${w}`).join(' ');
    },
  });
  await stack.seedChat('chat-dictation', 3, 'dictation');
});
test.afterAll(async () => stack?.close());

type Host = { heard: () => number; cut: () => void; mode: 'whole' | 'error' };

async function setUp(page: Page, hostMode: Host['mode']): Promise<Host> {
  const credential = await stack.credential(`dictation-${Date.now()}`);
  await page.context().addInitScript((jwt) => {
    if (location.protocol === 'http:') window.localStorage.setItem('patch.credential.v1', jwt);
  }, credential);
  await withAccountConnected(page);
  // Dictation on Deepgram: the engine is the account's setting.
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const state = (await res.json()) as {
      preferences: { voiceConfig: typeof DEFAULT_SHARED_SETTINGS.voiceConfig };
    };
    state.shared.secrets.claude = [{ id: 'a1', label: 'Default', connected: true }];
    state.shared.secrets.providerKeys = [
      ...state.shared.secrets.providerKeys.filter((k) => k['id'] !== 'deepgram'),
      { id: 'deepgram', set: true },
    ];
    const base = state.preferences.voiceConfig;
    state.preferences.voiceConfig = {
      ...base,
      dictation: { ...base.dictation, computer: 'deepgram' },
    };
    await route.fulfill({ response: res, json: state });
  });
  await page.route('**/api/voice/token*', (route) =>
    route.fulfill({
      json: { token: 't', sessionId: 'sess-1', audioUrl: '/audio/fake-host', expiresAt: 0 },
    }),
  );
  let samples = 0;
  let live: import('@playwright/test').WebSocketRoute | null = null;
  await page.routeWebSocket(/\/audio\/fake-host/, (ws) => {
    live = ws;
    ws.onMessage((m) => {
      if (typeof m !== 'string') {
        samples += (m as Buffer).length / 2;
        return;
      }
      if (m.includes('audio.dictation_finish')) {
        if (hostMode === 'error')
          ws.send(
            JSON.stringify({
              type: 'audio.error',
              code: 'deepgram_unavailable',
              message: 'did not cover everything',
              sessionId: 'sess-1',
            }),
          );
        else
          ws.send(
            JSON.stringify({
              type: 'audio.transcript_final',
              sessionId: 'sess-1',
              text: 'w1 w2 w3',
              addressed: true,
            }),
          );
      }
    });
  });
  return {
    heard: () => samples / 16000,
    cut: () => void live?.close({ code: 1011, reason: 'bad link' }),
    mode: hostMode,
  };
}

async function open(page: Page): Promise<void> {
  await page.goto(`${stack.appUrl}/app/chats/chat-dictation`);
  await expect(page.getByText(entryText(2))).toBeVisible({ timeout: 60_000 });
}

const input = (page: Page) => page.getByTestId('composer-input');
const mic = (page: Page) => page.getByTestId('voice-note-btn');

/** The word numbers in the composer, which must be one unbroken run: nothing missing, nothing twice. */
function expectOneRun(text: string, minWords: number): number[] {
  const all = text
    .trim()
    .split(/\s+/)
    .map((w) => Number(w.slice(1)));
  // The browser's microphone starts and ends in silence (word 0): that is not a word.
  const nums = all.filter(
    (n, i) =>
      n !== 0 || (i > all.findIndex((x) => x !== 0) && i < all.findLastIndex((x) => x !== 0)),
  );
  expect(nums.length, text).toBeGreaterThanOrEqual(minWords);
  for (let i = 1; i < nums.length; i++)
    expect(nums[i], text).toBe(nums[i - 1]! >= CYCLE ? 1 : nums[i - 1]! + 1);
  return nums;
}

test('the link drops mid-dictation: it can be stopped offline, and every word lands once, in order', async ({
  page,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(page, 'whole');
  const link = await badLink(page);
  await open(page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);
  link.down();
  host.cut();
  await expect(page.getByTestId('dictation-notice')).toBeVisible();
  await page.screenshot({
    path: join(process.env['PATCH_SHOTS'] ?? test.info().outputDir, 'live-words-stopped.png'),
  });
  await page.waitForTimeout(8000);
  await mic(page).click();
  await expect(page.getByTestId('dictation-notice')).toBeHidden();
  expect(reads).toHaveLength(0);
  link.heal();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const nums = expectOneRun(await input(page).inputValue(), 15);
  expect(reads).toHaveLength(1);
  expect(reads[0]!.words.length).toBe(nums.length);
});

test('a read that fails keeps the recording; Retry lands every word once', async ({ page }) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(page, 'whole');
  await open(page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(4);
  host.cut();
  await page.waitForTimeout(4000);
  failNextRead = true;
  await mic(page).click();
  const popup = page.getByTestId('dictation-popup');
  await expect(popup).toContainText('Not read: the transcriber is not answering', {
    timeout: 60_000,
  });
  await page.screenshot({
    path: join(process.env['PATCH_SHOTS'] ?? test.info().outputDir, 'recording-kept.png'),
  });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expectOneRun(await input(page).inputValue(), 8);
  expect(reads.length).toBe(2);
});

test('Send pressed while the link is down sends the whole recording once', async ({ page }) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(page, 'whole');
  await open(page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);
  host.cut();
  await page.waitForTimeout(3000);
  await page.getByTestId('send-btn').click();
  await expect
    .poll(() => stack.harness.inputsReceived.length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  await page.waitForTimeout(2000);
  const sent = stack.harness.inputsReceived.filter((i) => /^w\d+/.test(i.message));
  expect(sent).toHaveLength(1);
  expectOneRun(sent[0]!.message, 12);
});

test('a slow provider with no drop: the host says it did not cover everything and the recording is read', async ({
  page,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(page, 'error');
  await open(page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);
  await mic(page).click();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expectOneRun(await input(page).inputValue(), 12);
  expect(reads).toHaveLength(1);
});
