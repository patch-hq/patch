// The one quiet line a phone shows while its link is down (spec/12 § Offline), and the words a
// screen uses for something it has never loaded.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { submitChange, usePresenceStore } from '@patch/client';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { OfflineLine } from '../src/components/OfflineLine';
import { NotLoaded } from '../src/components/NotLoaded';
import {
  renderRN,
  queryHost,
  findHost,
  byTestId,
  hasText,
  actAsync,
  flush,
} from './testUtils/render';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import { seedSettings } from './testUtils/settingsFixtures';

beforeEach(() => {
  __resetRouterMock();
  seedSettings();
  resetOutbox();
  mockClientApi({ pinChat: () => new Promise(() => {}) });
  usePresenceStore.setState({
    connection: 'connected',
    restarting: null,
    hasInternet: true,
    dialFailed: false,
  });
});

describe('OfflineLine', () => {
  it('draws nothing while the link is up', () => {
    const r = renderRN(<OfflineLine />);
    expect(queryHost(r.root, byTestId('offline-line'))).toBeNull();
  });

  it('says Offline while the link is down and the phone has no internet, with nothing waiting to send', () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: false });
    const r = renderRN(<OfflineLine />);
    expect(hasText(findHost(r.root, byTestId('offline-line')), 'Offline')).toBe(true);
    expect(queryHost(r.root, byTestId('offline-waiting'))).toBeNull();
  });

  it('says nothing while a redial is in flight and none has failed', () => {
    usePresenceStore.setState({ connection: 'reconnecting' });
    const r = renderRN(<OfflineLine />);
    expect(queryHost(r.root, byTestId('offline-line'))).toBeNull();
  });

  it('says it cannot reach Patch when the phone has internet but the dial failed', () => {
    usePresenceStore.setState({ connection: 'offline', dialFailed: true });
    const r = renderRN(<OfflineLine />);
    expect(hasText(findHost(r.root, byTestId('offline-line')), 'Can’t reach Patch')).toBe(true);
  });

  it('opens the connection page from Can’t reach Patch, and from nothing else', () => {
    usePresenceStore.setState({ connection: 'offline', dialFailed: true });
    const press = (r: ReturnType<typeof renderRN>): void =>
      findHost(r.root, byTestId('offline-line')).props['onPress']?.();
    const reach = renderRN(<OfflineLine />);
    expect(findHost(reach.root, byTestId('offline-line')).props['accessibilityRole']).toBe(
      'button',
    );
    press(reach);
    expect(routerMock.push).toHaveBeenCalledWith('/settings/connection');

    routerMock.push.mockClear();
    usePresenceStore.setState({ hasInternet: false });
    const none = renderRN(<OfflineLine />);
    expect(findHost(none.root, byTestId('offline-line')).props['disabled']).toBe(true);

    usePresenceStore.setState({ hasInternet: true, restarting: { version: null, at: 1 } });
    const updating = renderRN(<OfflineLine />);
    expect(findHost(updating.root, byTestId('offline-line')).props['disabled']).toBe(true);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('counts what is held', async () => {
    usePresenceStore.setState({ connection: 'offline', dialFailed: true });
    const r = renderRN(<OfflineLine />);
    await actAsync(async () => {
      await submitChange('chat.pin', { chatId: 'a', pinned: true });
      await submitChange('chat.pin', { chatId: 'b', pinned: true });
      await flush();
    });
    expect(hasText(findHost(r.root, byTestId('offline-waiting')), '2 waiting to send')).toBe(true);
  });

  it('reads a restart the server announced on the same line', () => {
    usePresenceStore.setState({
      connection: 'reconnecting',
      restarting: { version: '1.4.2' } as never,
    });
    const r = renderRN(<OfflineLine />);
    expect(hasText(findHost(r.root, byTestId('offline-line')), 'Restarting into 1.4.2')).toBe(true);
  });
});

describe('NotLoaded', () => {
  it('says it is loading while the link is up', () => {
    const r = renderRN(<NotLoaded />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), 'Loading…')).toBe(true);
  });

  it('says it is loading, not offline, while the link is down but the device has internet', () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: true });
    const r = renderRN(<NotLoaded />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), 'Loading…')).toBe(true);
  });

  it('says it opens when back online while the device has no internet', () => {
    usePresenceStore.setState({ connection: 'offline', hasInternet: false });
    const r = renderRN(<NotLoaded />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), "Opens when you're back online")).toBe(
      true,
    );
  });

  it("says the server's refusal in place of either", () => {
    usePresenceStore.setState({ connection: 'offline' });
    const r = renderRN(<NotLoaded error="forbidden" />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), 'forbidden')).toBe(true);
  });
});
