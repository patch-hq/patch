// lib/androidChecker.ts — the phone's DeviceChecker for the shared flow, over the native key (mocked here).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckChallenge } from '@patch/wire';
import { usePresenceStore } from '@patch/client';
import { androidChecker, INVALIDATED_WORDS } from '../src/lib/androidChecker';
import { NativeModules, Platform } from 'react-native';
import { type KeyState } from '../src/lib/nativeDeviceCheck';

const mod = { status: vi.fn(), makeKey: vi.fn(), sign: vi.fn() };

const challenge = {
  id: 'c1',
  message: 'patch-check 1\nx',
  expiresAt: 1,
  webauthn: {},
} as never as CheckChallenge;
const status = (state: KeyState) => mod.status.mockResolvedValue({ state });
const refusal = (code: string, message = 'native words') =>
  Object.assign(new Error(message), { code });

beforeEach(() => {
  Platform.OS = 'android';
  NativeModules['PatchDeviceCheck'] = mod;
  for (const fn of Object.values(mod)) fn.mockReset();
  usePresenceStore.getState().setIdentity('acct', 'srf');
});

describe('status', () => {
  it.each([
    ['none', 'ready'],
    ['ready', 'ready'],
    ['no_lock', 'no-policy'],
    ['unsupported', 'unsupported'],
  ] as const)('%s is %s', async (state, expected) => {
    status(state);
    expect(await androidChecker.status()).toBe(expected);
    expect(mod.status).toHaveBeenCalledWith('srf');
  });

  it('says out loud that Android removed the key, and does not replace it', async () => {
    status('invalidated');
    await expect(androidChecker.status()).rejects.toThrow(INVALIDATED_WORDS);
    expect(mod.makeKey).not.toHaveBeenCalled();
  });

  it('is an error before the server has named this device', async () => {
    usePresenceStore.getState().setIdentity('acct', null);
    await expect(androidChecker.status()).rejects.toThrow('has not named this device');
  });
});

describe('prove', () => {
  beforeEach(() => {
    mod.sign.mockResolvedValue({ signature: 'sig', publicKey: 'pk' });
  });

  it('signs the server’s message with what the card asks, and sends the key only to set up', async () => {
    status('ready');
    expect(await androidChecker.prove(challenge, 'Create a job', true)).toEqual({
      id: 'c1',
      kind: 'p256',
      signature: 'sig',
      publicKey: 'pk',
    });
    expect(mod.sign).toHaveBeenCalledWith('srf', challenge.message, 'Create a job');
    expect(await androidChecker.prove(challenge, 'Create a job', false)).toEqual({
      id: 'c1',
      kind: 'p256',
      signature: 'sig',
    });
  });

  it('makes the key first when there is none', async () => {
    status('none');
    await androidChecker.prove(challenge, 'x', true);
    expect(mod.makeKey).toHaveBeenCalledWith('srf');
  });

  it('does not make one when there is one', async () => {
    status('ready');
    await androidChecker.prove(challenge, 'x', true);
    expect(mod.makeKey).not.toHaveBeenCalled();
  });

  it('is cancelled when the person cancels', async () => {
    status('ready');
    mod.sign.mockRejectedValue(refusal('check_cancelled'));
    expect(await androidChecker.prove(challenge, 'x', false)).toBe('cancelled');
  });

  it('says too many tries, in words', async () => {
    status('ready');
    mod.sign.mockRejectedValue(refusal('check_locked'));
    await expect(androidChecker.prove(challenge, 'x', false)).rejects.toThrow(
      'Too many tries. Wait, then approve again',
    );
  });

  it('says out loud when the key was removed while signing', async () => {
    status('ready');
    mod.sign.mockRejectedValue(refusal('check_invalidated'));
    await expect(androidChecker.prove(challenge, 'x', false)).rejects.toThrow(INVALIDATED_WORDS);
  });

  it('lets any other native refusal through as it is', async () => {
    status('ready');
    const e = refusal('check_error', 'boom');
    mod.sign.mockRejectedValue(e);
    await expect(androidChecker.prove(challenge, 'x', false)).rejects.toMatchObject({
      code: 'check_error',
      message: 'boom',
    });
  });
});
