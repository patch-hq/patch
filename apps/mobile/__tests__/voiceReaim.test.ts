// Patch Voice aims at the account's Voice-only app address whenever it is set
// (spec/07 § Voice-only app → Setting it up), however its code was scanned.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const ws = { connect: vi.fn() };
const resetWs = vi.fn();
vi.mock('../src/api/ws', () => ({ getWs: () => ws, resetWs: () => resetWs() }));
const pointUpdatesAtServer = vi.fn();
vi.mock('../src/lib/updateSource', () => ({ pointUpdatesAtServer: () => pointUpdatesAtServer() }));

const confirm = vi.hoisted(() => vi.fn<(...args: string[]) => Promise<boolean>>());
vi.mock('../src/lib/dialogs', () => ({ confirm }));

import { clearRoute, getRoute, setRoute } from '../src/config';
import { reaimAtVoiceAddress } from '../src/voice/reaim';
import { putSettings } from './testUtils/settingsFixtures';

const withAddress = (voiceAppAddress: string | undefined): void =>
  putSettings({ devices: [], push: { tokenCount: 0 }, preferences: { voiceAppAddress } as never });

describe('reaimAtVoiceAddress', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearRoute();
    confirm.mockResolvedValue(true);
  });

  it('moves a route that came from a scanned code to the account address, and reconnects there', async () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    withAddress('https://voice.example');
    expect(await reaimAtVoiceAddress()).toBe(true);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
    expect(pointUpdatesAtServer).toHaveBeenCalledTimes(1);
    expect(resetWs).toHaveBeenCalledTimes(1);
    expect(ws.connect).toHaveBeenCalledTimes(1);
  });

  it('also takes a relayed route to the address', async () => {
    setRoute({ kind: 'relay', relay: { url: 'wss://r.example', id: 'x' } as never });
    withAddress('https://voice.example/');
    expect(await reaimAtVoiceAddress()).toBe(true);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://voice.example' });
  });

  it('shows the address and stays where it is until the person says yes: the credential goes there', async () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    withAddress('https://voice.example');
    confirm.mockResolvedValue(false);
    expect(await reaimAtVoiceAddress()).toBe(false);
    expect(confirm.mock.calls[0]).toContain('https://voice.example');
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.example' });
    expect(ws.connect).not.toHaveBeenCalled();
  });

  it('leaves a route already at the address alone', async () => {
    setRoute({ kind: 'direct', url: 'https://voice.example' });
    withAddress('https://voice.example/');
    expect(await reaimAtVoiceAddress()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(resetWs).not.toHaveBeenCalled();
    expect(ws.connect).not.toHaveBeenCalled();
  });

  it('leaves the route alone when the account sets no address, or its settings are not in', async () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    expect(await reaimAtVoiceAddress()).toBe(false);
    withAddress('');
    expect(await reaimAtVoiceAddress()).toBe(false);
    withAddress(undefined);
    expect(await reaimAtVoiceAddress()).toBe(false);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.example' });
    expect(ws.connect).not.toHaveBeenCalled();
  });

  it('says so when the address cannot be a route', async () => {
    setRoute({ kind: 'direct', url: 'https://patch.example' });
    withAddress('ftp://nope');
    await expect(reaimAtVoiceAddress()).rejects.toThrow(/http/);
    expect(getRoute()).toEqual({ kind: 'direct', url: 'https://patch.example' });
  });
});
