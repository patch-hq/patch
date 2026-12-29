// screen/liveUpdate.ts — a screen reloads itself for a newer bundle, but never over a call.

import { it, expect, beforeEach, vi } from 'vitest';
import { reloadForCurrentBundle } from '../lib/clientTooOld.js';
import { reloadIfStale } from '../screen/liveUpdate.js';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useWebUpdateStore } from '../stores/webUpdateStore.js';
import { clearCalls, seedCall } from './helpers/calls.js';

vi.mock('../lib/clientTooOld.js', () => ({ reloadForCurrentBundle: vi.fn() }));

beforeEach(() => {
  vi.mocked(reloadForCurrentBundle).mockClear();
  useVoiceStore.setState({ call: null, session: null });
  useWebUpdateStore.getState().clear();
});

it('a reload for a newer bundle waits for the call to end', () => {
  seedCall('c1');
  useWebUpdateStore.getState().setAvailable('assets/index-new.js');
  reloadIfStale(false);
  expect(reloadForCurrentBundle).not.toHaveBeenCalled();
  clearCalls();
  reloadIfStale(false);
  expect(reloadForCurrentBundle).toHaveBeenCalledTimes(1);
});
