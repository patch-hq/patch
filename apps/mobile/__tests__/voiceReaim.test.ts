// Patch Voice aims at the account's Voice-only app address whenever it is set
// (spec/07 § Voice-only app → Setting it up), however its code was scanned.

import { usePreferencesStore } from '@patch/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ws = { connect: vi.fn() };
const resetWs = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ws, resetWs: () => resetWs() }));
const pointUpdatesAtServer = vi.fn();
vi.mock('../src/lib/updateSource', () => ({ pointUpdatesAtServer: () => pointUpdatesAtServer() }));

import { clearRoute, getRoute, setRoute } from '../src/config';
import { reaimAtVoiceAddress } from '../src/voice/reaim';
import { putSettings } from './testUtils/settingsFixtures';

const withAddress = (voiceAppAddress: string | undefined): void =>
  putSettings({ devices: [], push: { tokenCount: 0 }, preferences: { voiceAppAddress } as never });

describe('reaimAtVoiceAddress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRoute();
    usePreferencesStore.getState()._reset();
  });

  it('moves a route that came from a scanned code to the account address, and reconnects there', () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    withAddress('https://voice.example');
    expect(reaimAtVoiceAddress()).toBe(true);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
    expect(pointUpdatesAtServer).toHaveBeenCalledTimes(1);
    expect(resetWs).toHaveBeenCalledTimes(1);
    expect(ws.connect).toHaveBeenCalledTimes(1);
  });

  it('also takes a relayed route to the address', () => {
    setRoute({ kind: 'relay', relay: { url: 'wss://r.example', id: 'x' } as never });
    withAddress('https://voice.example/');
    expect(reaimAtVoiceAddress()).toBe(true);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
  });

  it('leaves a route already at the address alone', () => {
    setRoute({ kind: 'direct', url: 'https://voice.example' });
    withAddress('https://voice.example/');
    expect(reaimAtVoiceAddress()).toBe(false);
    expect(resetWs).not.toHaveBeenCalled();
    expect(ws.connect).not.toHaveBeenCalled();
  });

  it('leaves the route alone when the account sets no address, or its settings are not in', () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    expect(reaimAtVoiceAddress()).toBe(false);
    withAddress('');
    expect(reaimAtVoiceAddress()).toBe(false);
    withAddress(undefined);
    expect(reaimAtVoiceAddress()).toBe(false);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.example' });
    expect(ws.connect).not.toHaveBeenCalled();
  });

  it('says so when the address cannot be a route', () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    withAddress('ftp://nope');
    expect(() => reaimAtVoiceAddress()).toThrow(/http/);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.example' });
  });
});
