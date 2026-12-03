import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLUR_PASSWORD_FOCUS_SCRIPT, blurPasswordFocus } from './secure-input-guard';

type Frame = { executeJavaScript: (s: string) => Promise<unknown> };
const wcWith = (frames: Frame[], destroyed = false) =>
  ({ isDestroyed: () => destroyed, mainFrame: { framesInSubtree: frames } }) as never;

test('runs the blur script in every frame', async () => {
  const seen: string[] = [];
  const f: Frame = { executeJavaScript: async (s) => (seen.push(s), true) };
  await blurPasswordFocus(wcWith([f, f]));
  assert.deepEqual(seen, [BLUR_PASSWORD_FOCUS_SCRIPT, BLUR_PASSWORD_FOCUS_SCRIPT]);
});

test('a failing frame is logged and the rest are still checked', async () => {
  const logged: unknown[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  let ran = false;
  try {
    await blurPasswordFocus(
      wcWith([
        { executeJavaScript: () => Promise.reject(new Error('gone')) },
        { executeJavaScript: async () => ((ran = true), false) },
      ]),
    );
  } finally {
    console.error = orig;
  }
  assert.equal(logged.length, 1);
  assert.ok(ran);
});

test('a destroyed page is left alone', async () => {
  let ran = false;
  await blurPasswordFocus(wcWith([{ executeJavaScript: async () => ((ran = true), false) }], true));
  assert.equal(ran, false);
});

test('the script only blurs password inputs', () => {
  assert.match(BLUR_PASSWORD_FOCUS_SCRIPT, /type === 'password'/);
});
