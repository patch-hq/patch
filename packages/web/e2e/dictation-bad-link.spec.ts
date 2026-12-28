import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { badLink, startRealStack, type RealStack } from './support/realStack.js';
import {
  expectOneRun,
  input,
  markerMic,
  mic,
  open,
  setUp,
  wordsOf,
} from './support/markerDictation.js';

// spec/07 § Dictation engines: nothing said is lost on a bad connection. A REAL server and the real web app in
// Chromium, whose microphone is a generated WAV (no sound, no device). The live leg is a stand-in for the host
// and its provider, driven from the page; the recording is read through the real transcribe route. The audio is
// marker audio: a word every 0.4 s, each holding its own level, so what the server was given can be read back.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

test.use(markerMic);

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
  await stack.seedChat('chat-dictation-offline', 3, 'dictation offline');
});
test.afterAll(async () => stack?.close());

test('the link drops mid-dictation: it can be stopped offline, and every word lands once, in order', async ({
  page,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(stack, page, 'whole');
  const link = await badLink(page);
  await open(stack, page);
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

test('dictation starts with no connection, stops with none, and every word lands once when the link is back', async ({
  page,
}) => {
  test.setTimeout(120_000);
  reads = [];
  await setUp(stack, page, 'whole');
  const link = await badLink(page);
  await open(stack, page, 'chat-dictation-offline');
  link.down();
  await link.rest.down();
  // The mic is not greyed out: with no link it records to the device, and there are no live words.
  await expect(mic(page)).toBeEnabled();
  await mic(page).click();
  await page.waitForTimeout(8000);
  await mic(page).click();
  expect(reads).toHaveLength(0);
  link.heal();
  link.rest.heal();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const nums = expectOneRun(await input(page).inputValue(), 8);
  expect(reads).toHaveLength(1);
  expect(reads[0]!.words.length).toBe(nums.length);
});

test('a read that fails keeps the recording; Retry lands every word once', async ({ page }) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(stack, page, 'whole');
  const link = await badLink(page);
  await open(stack, page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(4);
  // With the link up the live words would carry on in a new session; down, the recording is read at the stop.
  link.down();
  host.cut();
  await page.waitForTimeout(4000);
  failNextRead = true;
  await mic(page).click();
  // A read that failed is kept as an unread recording, with Retry and Discard (spec/07 § Nothing said is lost).
  const kept = page.getByTestId('unread-recording');
  await expect(kept).toHaveAttribute('data-state', 'refused', { timeout: 60_000 });
  await expect(kept).toContainText('is kept');
  await page.screenshot({
    path: join(process.env['PATCH_SHOTS'] ?? test.info().outputDir, 'recording-kept.png'),
  });
  await kept.getByRole('button', { name: 'Retry' }).click();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expectOneRun(await input(page).inputValue(), 8);
  expect(reads.length).toBe(2);
});

test('Send pressed while the link is down sends the whole recording once', async ({ page }) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(stack, page, 'whole');
  const link = await badLink(page);
  await open(stack, page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);
  link.down();
  host.cut();
  await page.waitForTimeout(3000);
  await page.getByTestId('send-btn').click();
  link.heal();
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
  const host = await setUp(stack, page, 'error');
  await open(stack, page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);
  await mic(page).click();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expectOneRun(await input(page).inputValue(), 12);
  expect(reads).toHaveLength(1);
});

test('a drop with the link up: a new session carries on from the settled words, and nothing is read', async ({
  page,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const host = await setUp(stack, page, 'settling');
  await open(stack, page);
  await mic(page).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(6);
  host.cut();
  await expect.poll(() => host.sessions(), { timeout: 20_000 }).toBe(2);
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(12);
  await expect(page.getByTestId('dictation-notice')).toBeHidden();
  await mic(page).click();
  await expect
    .poll(async () => (await input(page).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  expectOneRun(await input(page).inputValue(), 12);
  expect(reads).toHaveLength(0);
});
