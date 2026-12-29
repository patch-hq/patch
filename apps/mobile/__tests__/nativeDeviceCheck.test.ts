// lib/nativeDeviceCheck.ts — the JS bridge to PatchDeviceCheck. The key and the prompt are native
// (CheckMessageTest.kt, and the device); this covers what the bridge says when it is, and is not, there.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NativeModules, Platform } from 'react-native';
import {
  CheckError,
  hasDeviceCheck,
  keyStatus,
  makeKey,
  signCheck,
} from '../src/lib/nativeDeviceCheck';

const mod = { status: vi.fn(), makeKey: vi.fn(), sign: vi.fn() };

beforeEach(() => {
  Platform.OS = 'android';
  NativeModules['PatchDeviceCheck'] = mod;
  for (const fn of Object.values(mod)) fn.mockReset();
});

describe('without the module', () => {
  beforeEach(() => {
    delete NativeModules['PatchDeviceCheck'];
  });

  it('says it is not there', () => {
    expect(hasDeviceCheck()).toBe(false);
  });

  it('refuses to read the key, make one or sign', async () => {
    await expect(keyStatus('s1')).rejects.toMatchObject({ code: 'check_needs_update' });
    await expect(makeKey('s1')).rejects.toMatchObject({ code: 'check_needs_update' });
    await expect(signCheck('s1', 'm', 'r')).rejects.toBeInstanceOf(CheckError);
  });

  it('is the same off Android', async () => {
    Platform.OS = 'test';
    NativeModules['PatchDeviceCheck'] = mod;
    expect(hasDeviceCheck()).toBe(false);
  });
});

describe('with the module', () => {
  it('is there', () => {
    expect(hasDeviceCheck()).toBe(true);
  });

  it('passes the status through, detail and all', async () => {
    mod.status.mockResolvedValue({ state: 'unsupported', detail: 'Android 10' });
    expect(await keyStatus('s1')).toEqual({ state: 'unsupported', detail: 'Android 10' });
    expect(mod.status).toHaveBeenCalledWith('s1');
  });

  it('makes a key and returns its public half', async () => {
    mod.makeKey.mockResolvedValue('BAAA');
    expect(await makeKey('s1')).toBe('BAAA');
  });

  it('signs the message it is given, with the reason for the prompt', async () => {
    mod.sign.mockResolvedValue({ signature: 'sig', publicKey: 'pk' });
    expect(await signCheck('s1', 'patch-check 1\nx', 'Create a job')).toEqual({
      signature: 'sig',
      publicKey: 'pk',
    });
    expect(mod.sign).toHaveBeenCalledWith('s1', 'patch-check 1\nx', 'Create a job');
  });

  it('turns a native refusal into a CheckError with its code', async () => {
    mod.sign.mockRejectedValue(Object.assign(new Error('cancelled'), { code: 'check_cancelled' }));
    await expect(signCheck('s1', 'm', 'r')).rejects.toMatchObject({
      name: 'CheckError',
      code: 'check_cancelled',
      message: 'cancelled',
    });
  });

  it('lets any other failure through as it is', async () => {
    const boom = new Error('bridge down');
    mod.makeKey.mockRejectedValue(boom);
    await expect(makeKey('s1')).rejects.toBe(boom);
  });
});
