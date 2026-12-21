// Render coverage for the amber WS banner (spec/15 § Offline / error states).
// Pins the "no offline flash on load" guarantee: shown ONLY for
// reconnecting/offline, never for the initial `connecting` state and never
// while connected.

import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderRN, hasText, findHost, byTestId, actAsync } from './testUtils/render';
import { OfflineBanner } from '../src/components/OfflineBanner';
import { useUiStore } from '../src/stores/uiStore';
import { useOutageStore } from '../src/stores/outageStore';
import { useMigrationStore, usePresenceStore } from '@patch/client';

afterEach(() => {
  usePresenceStore.setState({ connection: 'connecting' });
  useOutageStore.setState({ outageVisible: false });
});

describe('OfflineBanner — quiet states render nothing', () => {
  it('renders nothing while connecting (NO offline flash on load)', () => {
    usePresenceStore.setState({ connection: 'connecting' });
    const r = renderRN(<OfflineBanner />);
    expect(r.toJSON()).toBeNull();
  });

  it('renders nothing while connected', () => {
    usePresenceStore.setState({ connection: 'connected' });
    const r = renderRN(<OfflineBanner />);
    expect(r.toJSON()).toBeNull();
  });
});

describe('OfflineBanner — degraded states render the banner', () => {
  it('renders nothing while a drop is inside its grace period (resume reconnect)', () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    useOutageStore.setState({ outageVisible: false });
    const r = renderRN(<OfflineBanner />);
    expect(r.toJSON()).toBeNull();
  });

  it('shows "Reconnecting…" while reconnecting', () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    expect(hasText(r.root, 'Reconnecting…')).toBe(true);
  });

  it('shows "Offline" once a connect attempt has failed', () => {
    usePresenceStore.setState({ connection: 'offline' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    expect(hasText(r.root, 'Offline')).toBe(true);
  });

  // spec/12 § Connection diagnostics screen: 'Reconnecting…' on its own is a
  // dead end — the banner must open the diagnostics screen.
  it('Diagnose opens the connection diagnostics screen', () => {
    useUiStore.setState({ diagnosticsOpen: false });
    usePresenceStore.setState({ connection: 'reconnecting' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    findHost(r.root, byTestId('offline-diagnose')).props.onPress();
    expect(useUiStore.getState().diagnosticsOpen).toBe(true);
    useUiStore.setState({ diagnosticsOpen: false });
  });

  // "Ugly" fix: a slim tinted strip with a dot, not a solid amber slab.
  it('is a slim tinted strip, not a solid amber block', () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    const style = findHost(r.root, byTestId('offline-banner')).props.style;
    expect(style.backgroundColor).not.toBe('#c46a12');
    expect(style.borderWidth).toBe(1);
    expect(findHost(r.root, byTestId('offline-dot'))).toBeTruthy();
  });
});

describe('OfflineBanner — while the server migrates', () => {
  const body = (chatsDone: number) => ({
    ok: true,
    migrating: {
      phase: 'importing',
      chatsDone,
      chatsTotal: 18691,
      bytesDone: 0,
      bytesTotal: 0,
      tick: 1,
    },
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    useMigrationStore.getState().set(null);
  });

  it('shows the progress in place of Offline, and asks again at Retry-After', async () => {
    vi.useFakeTimers();
    let n = 0;
    // A plain object, not a Response: a Response body settles on timers the fake clock holds back.
    const fetchMock = vi.fn(async () => ({
      headers: new Headers({ 'retry-after': '2' }),
      json: async () => body(n++ === 0 ? 4210 : 5000),
    }));
    vi.stubGlobal('fetch', fetchMock);
    usePresenceStore.setState({ connection: 'offline' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(hasText(r.root, 'Updating records · 4,210 of 18,691 chats')).toBe(true);
    expect(hasText(r.root, 'Offline')).toBe(false);
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(1_900);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await actAsync(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(hasText(r.root, 'Updating records · 5,000 of 18,691 chats')).toBe(true);
  });

  it('is the usual banner when the server is not migrating', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
    );
    usePresenceStore.setState({ connection: 'offline' });
    useOutageStore.setState({ outageVisible: true });
    const r = renderRN(<OfflineBanner />);
    await actAsync(async () => {});
    expect(hasText(r.root, 'Offline')).toBe(true);
  });
});
