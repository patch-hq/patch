import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { __resetAudioHold, holdAudio } from './audioHold.js';
import { useReadAloud } from './readAloud.js';

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const clip = (): HTMLAudioElement | null => document.querySelector('audio');

let play: ReturnType<typeof vi.fn>;
let revoked: string[];

beforeEach(() => {
  revoked = [];
  let n = 0;
  vi.stubGlobal('URL', {
    createObjectURL: () => `blob:clip-${++n}`,
    revokeObjectURL: (u: string) => void revoked.push(u),
  });
  play = vi.fn(async () => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { value: false, configurable: true });
    return play();
  });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
    this: HTMLMediaElement,
  ) {
    Object.defineProperty(this, 'paused', { value: true, configurable: true });
  });
  vi.spyOn(api, 'ttsClip').mockResolvedValue(new ArrayBuffer(2));
  useUiStore.setState({ errors: [] });
  useReadAloud.setState({ speaking: null, loading: false });
});
afterEach(() => {
  useReadAloud.getState().stop();
  __resetAudioHold();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the web clip player', () => {
  it('plays a clip in the page and releases it when it ends', async () => {
    useReadAloud.getState().speak('c1:2', 'Hello there.');
    await settle();
    expect(clip()).not.toBeNull();
    expect(useReadAloud.getState()).toMatchObject({ speaking: 'c1:2', loading: false });
    act(() => void clip()!.dispatchEvent(new Event('ended')));
    await settle();
    expect(clip()).toBeNull();
    expect(revoked).toEqual(['blob:clip-1']);
    expect(useReadAloud.getState().speaking).toBeNull();
  });

  it('stop releases the clip', async () => {
    useReadAloud.getState().speak('c1:2', 'Hello there.');
    await settle();
    useReadAloud.getState().stop();
    expect(clip()).toBeNull();
    expect(revoked).toEqual(['blob:clip-1']);
  });

  it('a browser that refuses to start sound is an error, not silence', async () => {
    play.mockRejectedValue(new DOMException('blocked', 'NotAllowedError'));
    useReadAloud.getState().speak('c1:2', 'Hello there.');
    await settle();
    expect(clip()).toBeNull();
    expect(useUiStore.getState().errors).toHaveLength(1);
    expect(useUiStore.getState().errors[0]?.detail).toContain('blocked');
  });

  it('a clip the browser cannot decode is an error', async () => {
    useReadAloud.getState().speak('c1:2', 'Hello there.');
    await settle();
    act(() => void clip()!.dispatchEvent(new Event('error')));
    await settle();
    expect(useUiStore.getState().errors[0]?.detail).toContain('could not play');
  });

  it('is paused while something else holds the audio, and resumes after', async () => {
    useReadAloud.getState().speak('c1:2', 'Hello there.');
    await settle();
    const release = holdAudio();
    expect(clip()!.paused).toBe(true);
    release();
    expect(play).toHaveBeenCalledTimes(2);
  });
});
