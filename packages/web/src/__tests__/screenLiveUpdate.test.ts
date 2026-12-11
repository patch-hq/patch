// screen/liveUpdate.ts — a screen reloads itself for a newer bundle, but never over a call.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { reloadWhenStale } from '../screen/liveUpdate.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';
import { clearCalls, seedCall } from './helpers/calls.js';

let stop: () => void = () => {};
beforeEach(() => {
  useVoiceStore.setState({ call: null, session: null });
  useWebUpdateStore.getState().clear();
});
afterEach(() => stop());

describe('a screen that outlives a deploy', () => {
  it('reloads when a newer bundle is reported and no call is open', () => {
    const reload = vi.fn();
    stop = reloadWhenStale(reload);
    expect(reload).not.toHaveBeenCalled();
    useWebUpdateStore.getState().setAvailable('assets/index-new.js');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits for a call to end', () => {
    const reload = vi.fn();
    seedCall('c1');
    stop = reloadWhenStale(reload);
    useWebUpdateStore.getState().setAvailable('assets/index-new.js');
    expect(reload).not.toHaveBeenCalled();
    clearCalls();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads at once when the page starts already behind', () => {
    useWebUpdateStore.getState().setAvailable('assets/index-new.js');
    const reload = vi.fn();
    stop = reloadWhenStale(reload);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
