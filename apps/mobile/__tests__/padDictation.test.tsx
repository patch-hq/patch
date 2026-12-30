// Dictating into a Pad's editor on the phone (spec/14 § Pads): the editor asks, the app's one
// dictation session records, and the words (or that there are none) always reach the editor.

import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as dictationModule from '../src/lib/dictation';
import type { DictationOutcome } from '../src/lib/dictation';
import { flush, renderRN } from './testUtils/render';
import { usePreferencesStore } from '@patch/client';
import { __clearAllMmkv } from './stubs/mmkv';

let finish: (o: DictationOutcome) => void;
vi.mock('../src/lib/dictation', async (orig) => ({
  ...(await orig<typeof dictationModule>()),
  startDictation: () => ({
    finish: () => new Promise<DictationOutcome>((resolve) => (finish = resolve)),
  }),
}));

import { dictationSession, useDictationSessionStore } from '../src/lib/dictationSession';
import { dictationTargetRoute } from '../src/lib/dictationTarget';
import { usePadDictation } from '../src/lib/usePadDictation';

const session = () => useDictationSessionStore.getState().session;

function mount() {
  const posted: object[] = [];
  let pad!: ReturnType<typeof usePadDictation>;
  function Probe(): null {
    pad = usePadDictation('p1', { chatId: 'c1', name: 'Care' }, (m) => posted.push(m));
    return null;
  }
  const r = renderRN(<Probe />);
  const hear = async (m: object): Promise<void> => {
    act(() => pad.hear(m));
    await flush();
  };
  return { posted, hear, unmount: () => act(() => r.unmount()) };
}
const done = (text: string) => ({ type: 'pad:dictation', status: 'done', text });
const settle = async (o: DictationOutcome): Promise<void> => {
  await act(async () => finish(o));
  await flush();
};

beforeEach(() => {
  __clearAllMmkv();
  usePreferencesStore.setState({ details: { devices: [] } as never });
});
afterEach(() => dictationSession.cancel());

describe('dictating into a Pad on the phone', () => {
  it('records for the Pad and gives its editor the words', async () => {
    const v = mount();
    await v.hear({ type: 'pad:state' });
    await v.hear({ type: 'pad:dictate', action: 'start' });
    expect(session()?.target).toMatchObject({ key: 'pad:p1', padId: 'p1', label: 'Care' });
    expect(dictationTargetRoute(session()!.target)).toBe('/pads/p1');
    await v.hear({ type: 'pad:dictate', action: 'stop' });
    await settle({ kind: 'text', text: 'Bolder heading' });
    await vi.waitFor(() => expect(v.posted).toEqual([done('Bolder heading')]));
    v.unmount();
  });

  it('tells the editor when no words come, so its mic is let go', async () => {
    const v = mount();
    await v.hear({ type: 'pad:state' });
    await v.hear({ type: 'pad:dictate', action: 'start' });
    await v.hear({ type: 'pad:dictate', action: 'stop' });
    await settle({ kind: 'no-speech' });
    await vi.waitFor(() => expect(v.posted).toEqual([done('')]));
    v.unmount();
  });

  it('keeps words that land after the Pad was left, for when it is opened again', async () => {
    const left = mount();
    await left.hear({ type: 'pad:state' });
    await left.hear({ type: 'pad:dictate', action: 'start' });
    left.unmount();
    act(() => void dictationSession.stop());
    await settle({ kind: 'text', text: 'Move the logo' });
    await vi.waitFor(() => expect(session()).toBeNull());
    expect(left.posted).toEqual([]);
    const back = mount();
    await back.hear({ type: 'pad:state' });
    await vi.waitFor(() => expect(back.posted).toEqual([done('Move the logo')]));
    back.unmount();
    const again = mount();
    await again.hear({ type: 'pad:state' });
    expect(again.posted).toEqual([]);
    again.unmount();
  });

  it('shows the pill only while the box being dictated into is out of sight', async () => {
    const v = mount();
    const shown = () => useDictationSessionStore.getState().shown['pad:p1'] ?? 0;
    await v.hear({ type: 'pad:state' });
    expect(shown()).toBe(1);
    await v.hear({ type: 'pad:dictate-visible', visible: false });
    expect(shown()).toBe(0);
    v.unmount();
  });

  it('leaves another input’s dictation alone', async () => {
    const v = mount();
    await v.hear({ type: 'pad:state' });
    dictationSession.start({
      target: { key: 'c9', draft: false, label: 'Other' },
      chatId: 'c9',
      engine: 'phone',
      tidy: false,
      editor: false,
    });
    await v.hear({ type: 'pad:dictate', action: 'cancel' });
    expect(session()?.target.key).toBe('c9');
    v.unmount();
  });
});
