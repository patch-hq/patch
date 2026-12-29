// Another device asks to be allowed to approve: "Let <device> approve agent requests?" with Deny and Allow.

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, useCheckStore } from '@patch/client';
import { DeviceAskSheet } from '../src/components/DeviceAskSheet';
import { useUiStore } from '../src/stores/uiStore';
import {
  actAsync,
  actSync,
  byTestId,
  findHost,
  queryHost,
  renderRN,
  textOf,
} from './testUtils/render';

const ASK = { id: 'q1', label: 'MacBook', kind: 'p256' as const, expiresAt: Date.now() + 60_000 };

beforeEach(() => {
  useCheckStore.setState({ requests: [] });
  vi.spyOn(api, 'checkAllow').mockResolvedValue({ ok: true } as never);
  vi.spyOn(api, 'checkDeny').mockResolvedValue({ ok: true } as never);
});
afterEach(() => vi.restoreAllMocks());

const shown = async () => {
  const r = renderRN(<DeviceAskSheet />);
  await actAsync(async () => {});
  return r;
};

describe('DeviceAskSheet', () => {
  it('shows nothing while no device asks', async () => {
    const r = await shown();
    expect(queryHost(r.root, byTestId('device-ask'))).toBeNull();
  });

  it('asks in the design’s words, with Deny and Allow', async () => {
    const r = await shown();
    actSync(() => useCheckStore.setState({ requests: [ASK] }));
    expect(textOf(findHost(r.root, byTestId('device-ask-title')))).toBe(
      'Let MacBook approve agent requests?',
    );
    expect(textOf(findHost(r.root, byTestId('device-ask-deny')))).toBe('Deny');
    expect(textOf(findHost(r.root, byTestId('device-ask-allow')))).toBe('Allow');
  });

  it.each([
    ['allow', 'checkAllow'],
    ['deny', 'checkDeny'],
  ] as const)('%s sends it for that request', async (which, call) => {
    const r = await shown();
    actSync(() => useCheckStore.setState({ requests: [ASK] }));
    await actAsync(async () => findHost(r.root, byTestId(`device-ask-${which}`)).props.onPress());
    expect(api[call]).toHaveBeenCalledWith('q1');
  });

  it('says why when Allow does not go through, and stays', async () => {
    vi.spyOn(api, 'checkAllow').mockRejectedValue(
      new Error('Not approved: the check was cancelled'),
    );
    const r = await shown();
    actSync(() => useCheckStore.setState({ requests: [ASK] }));
    await actAsync(async () => findHost(r.root, byTestId('device-ask-allow')).props.onPress());
    expect(JSON.stringify(useUiStore.getState())).toContain('the check was cancelled');
    expect(queryHost(r.root, byTestId('device-ask'))).not.toBeNull();
  });
});
