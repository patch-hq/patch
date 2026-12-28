// Notification sounds (spec/09 § Notification sounds): one sound per rung, the
// same on every surface.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startAlarm } from '../lib/alarmSound.js';
import { soundFor } from '../lib/browserNotifications.js';
import {
  NOTIFICATION_RENDER_GAIN,
  NOTIFICATION_SOUND_NAMES,
  TIMER_RING_S,
  renderNotificationSound,
} from '../lib/notificationSoundSynth.js';
import { fakeAudio } from './fakeAudio.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('notification sounds', () => {
  it('renders a file at file loudness, the timer ringing as many times as asked', async () => {
    const a = fakeAudio();
    const one = await renderNotificationSound('timer', 1000, 1, a.FakeOffline as never);
    const six = await renderNotificationSound('timer', 1000, 6, a.FakeOffline as never);
    expect(one.length).toBe(Math.ceil(TIMER_RING_S * 1000));
    expect(six.length).toBe(Math.ceil(TIMER_RING_S * 6 * 1000));
    expect(one.getChannelData(0)[0]).toBeCloseTo(0.1 * NOTIFICATION_RENDER_GAIN, 6);
  });
});

describe('which sound a browser notification plays', () => {
  it.each([
    [{ priority: 'silent' as const }, undefined],
    [{ priority: 'silent' as const, kind: 'ask' }, undefined],
    [{ priority: 'urgent' as const, kind: 'ask' }, 'urgent'],
    [{ kind: 'ask' }, 'question'],
    [{ priority: 'normal' as const }, 'normal'],
    [{}, 'normal'],
  ])('%o → %s', (rung, sound) => {
    expect(soundFor({ body: 'b', chatId: 'c', ...rung })).toBe(sound);
  });
});

describe('a ringing timer in the page', () => {
  it('rings the timer sound again every ring until stopped', async () => {
    vi.useFakeTimers();
    const a = fakeAudio();
    vi.stubGlobal('AudioContext', a.FakeCtx);
    const stop = startAlarm();
    await vi.advanceTimersByTimeAsync(0);
    const perRing = a.notes.length;
    expect(perRing).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(TIMER_RING_S * 1000 * 2);
    expect(a.notes.length).toBe(perRing * 3);
    stop();
    await vi.advanceTimersByTimeAsync(TIMER_RING_S * 1000 * 2);
    expect(a.notes.length).toBe(perRing * 3);
  });
});

// The files are rendered from this module (scripts/render-call-sounds.mjs) and
// committed: the phone and the desktop shell must play the same ones.
describe('the rendered files', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
  it.each(NOTIFICATION_SOUND_NAMES.filter((n) => n !== 'timer'))(
    '%s is the same file on the phone and the desktop',
    (name) => {
      expect(readFileSync(join(root, `apps/mobile/assets/sounds/patch_${name}.wav`))).toEqual(
        readFileSync(join(root, `packages/desktop/build/sounds/${name}.wav`)),
      );
    },
  );
});
