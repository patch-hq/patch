// The display route (spec/16 § Screens → On Android): a screen follows the
// sensor, and the rest of the app goes back to portrait when it is left.

import React from 'react';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { Appearance as RNAppearance } from 'react-native';
import { renderRN, actSync, flush, actAsync } from './testUtils/render';
import ScreenRoute from '../app/screen';
import { setRoute } from '../src/config';
import { clearScreenToken, setScreenToken } from '../src/lib/screenMode';
import { useUiStore } from '../src/stores/uiStore';
import { __calls, __failNext, __resetScreenOrientation } from './stubs/expo-screen-orientation';

beforeEach(() => {
  __resetScreenOrientation();
  clearScreenToken();
  setRoute({ kind: 'direct', url: 'https://patch.example' });
  setScreenToken('tok');
});

describe('screen route orientation', () => {
  it('unlocks the orientation while the device is a screen and locks portrait on leaving', async () => {
    const r = renderRN(<ScreenRoute />);
    await flush();
    expect(__calls).toEqual(['unlock']);
    actSync(() => r.unmount());
    expect(__calls).toEqual(['unlock', 'lock:PORTRAIT_UP']);
  });

  it('says so when the orientation cannot be changed', async () => {
    const before = useUiStore.getState().errors?.length ?? 0;
    __failNext(new Error('no sensor'));
    renderRN(<ScreenRoute />);
    await actAsync(async () => {
      await flush();
    });
    const errors = useUiStore.getState().errors ?? [];
    expect(errors.length).toBeGreaterThan(before);
    expect(JSON.stringify(errors)).toContain('no sensor');
  });
});

describe('screen route day and night', () => {
  const asked = (RNAppearance as unknown as { asked: string[] }).asked;
  beforeEach(() => {
    asked.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('takes the page\u2019s scheme, so the system bars match it, and gives it back on leaving', () => {
    vi.setSystemTime(new Date(2026, 11, 25, 18, 59, 45));
    const r = renderRN(<ScreenRoute />);
    expect(asked).toEqual(['light']);
    actSync(() => vi.advanceTimersByTime(30_000));
    expect(asked.at(-1)).toBe('dark');
    actSync(() => r.unmount());
    expect(asked.at(-1)).toBe('unspecified');
  });
});
