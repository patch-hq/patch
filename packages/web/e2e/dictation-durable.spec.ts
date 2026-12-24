import { test, expect, type Page } from '@playwright/test';
import { startRealStack, type RealStack } from './support/realStack.js';
import {
  expectOneRun,
  input,
  markerMic,
  mic,
  open,
  setUp,
  wordsOf,
} from './support/markerDictation.js';

// spec/07 § Nothing said is lost: a recording is kept on the device as it is made. A REAL server and the real web
// app in Chromium, whose microphone is a generated marker WAV (no sound, no device); the recording is read through
// the real transcribe route. One page is killed mid-dictation, and a second tab is opened beside a live one.

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });
test.use(markerMic);

let stack: RealStack;
let reads: Array<{ seconds: number; words: number[] }> = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  stack = await startRealStack({
    transcribe: async (audio) => {
      const words = wordsOf(audio);
      reads.push({ seconds: words.length * 0.4, words });
      return words.map((w) => `w${w}`).join(' ');
    },
  });
  await stack.seedChat('chat-dictation', 3, 'dictation');
  await stack.seedChat('chat-dictation-two', 3, 'dictation two');
});
test.afterAll(async () => stack?.close());

/** How many recordings this browser is keeping, read from the page's own storage. */
const kept = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('patch-recordings');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const count = req.result.transaction('meta').objectStore('meta').count();
          count.onsuccess = () => resolve(count.result);
        };
      }),
  );

test('the page is killed mid-dictation: every word up to the last second lands once, in order', async ({
  context,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const first = await context.newPage();
  const host = await setUp(stack, first, 'whole');
  await open(stack, first);
  await mic(first).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(9);
  await expect.poll(() => kept(first)).toBe(1);
  const said = host.heard();
  await first.close({ runBeforeUnload: false });

  const second = await context.newPage();
  await setUp(stack, second, 'whole');
  await open(stack, second);
  await expect
    .poll(async () => (await input(second).inputValue()).length, { timeout: 60_000 })
    .toBeGreaterThan(0);
  // A kill loses at most the last second, and the 0.4 s word it was inside.
  const nums = expectOneRun(await input(second).inputValue(), Math.floor((said - 1.5) / 0.4));
  expect(reads).toHaveLength(1);
  expect(reads[0]!.words.length).toBe(nums.length);
  await expect.poll(() => kept(second)).toBe(0);
  // Opening it a third time finds nothing to read: the words never land twice.
  await second.reload();
  await open(stack, second);
  await second.waitForTimeout(2000);
  expect(reads).toHaveLength(1);
});

test('a second tab opened mid-dictation leaves the recording to the page making it', async ({
  context,
}) => {
  test.setTimeout(120_000);
  reads = [];
  const first = await context.newPage();
  const host = await setUp(stack, first, 'whole');
  await open(stack, first, 'chat-dictation-two');
  await mic(first).click();
  await expect.poll(() => host.heard(), { timeout: 20_000 }).toBeGreaterThan(5);

  const second = await context.newPage();
  await setUp(stack, second, 'whole');
  await open(stack, second, 'chat-dictation-two');
  await second.waitForTimeout(4000);
  // The first tab is still recording: the second did not read half of it, land it, or remove it.
  expect(reads).toHaveLength(0);
  expect(await kept(second)).toBe(1);
  expect(await input(second).inputValue()).toBe('');
  await expect(first.getByTestId('dictation-popup').or(mic(first))).toBeVisible();

  await mic(first).click();
  await expect.poll(async () => input(first).inputValue(), { timeout: 60_000 }).toContain('w1');
  await expect.poll(() => kept(second)).toBe(0);
  expect(reads).toHaveLength(0);
  expect(await input(second).inputValue()).toBe('');
});
