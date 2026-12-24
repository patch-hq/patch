// The one quiet line a phone shows while its link is down (spec/12 § Offline), and the words a
// screen uses for something it has never loaded.

import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { submitChange, useChatStore, usePresenceStore, type ChatRow } from '@patch/client';
import { routerMock, __resetRouterMock } from './stubs/expo-router';
import { OfflineLine } from '../src/components/OfflineLine';
import { useActiveChatStore } from '../src/stores/activeChatStore';
import { NotLoaded } from '../src/components/NotLoaded';
import {
  renderRN,
  queryHost,
  findHost,
  byTestId,
  hasText,
  textOf,
  actAsync,
  actSync,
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
  usePresenceStore.getState().setConnection('connected');
  usePresenceStore.setState({ hasInternet: true });
  useActiveChatStore.getState().setActiveChat(null);
});

/** The open chat, with the server's status for it. */
function open(chatStatus: ChatRow['chatStatus']): void {
  useChatStore.setState({ chats: { c1: { chatId: 'c1', hostId: 'h1', chatStatus } as ChatRow } });
  useActiveChatStore.getState().setActiveChat('c1');
}

describe('OfflineLine', () => {
  it('draws nothing while the link is up', () => {
    const r = renderRN(<OfflineLine />);
    expect(queryHost(r.root, byTestId('offline-line'))).toBeNull();
  });

  it('says Offline while the link is down and the phone has no internet, with nothing waiting to send', () => {
    usePresenceStore.getState().setConnection('offline');
    usePresenceStore.setState({ hasInternet: false });
    const r = renderRN(<OfflineLine />);
    expect(hasText(findHost(r.root, byTestId('offline-line')), 'Offline')).toBe(true);
    expect(queryHost(r.root, byTestId('offline-waiting'))).toBeNull();
  });

  it('says nothing while a redial is in flight and none has failed', () => {
    usePresenceStore.getState().setConnection('reconnecting');
    const r = renderRN(<OfflineLine />);
    expect(queryHost(r.root, byTestId('offline-line'))).toBeNull();
  });

  it('says it cannot reach Patch when the phone has internet but the dial failed', () => {
    usePresenceStore.getState().setConnection('offline', { dialFailed: true });
    const r = renderRN(<OfflineLine />);
    expect(hasText(findHost(r.root, byTestId('offline-line')), 'Can’t reach Patch')).toBe(true);
  });

  it('opens the connection page from Can’t reach Patch, and from nothing else', () => {
    usePresenceStore.getState().setConnection('offline', { dialFailed: true });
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

    usePresenceStore.getState().setConnection('reconnecting', { updating: true });
    usePresenceStore.setState({ hasInternet: true });
    const updating = renderRN(<OfflineLine />);
    expect(findHost(updating.root, byTestId('offline-line')).props['disabled']).toBe(true);
    expect(routerMock.push).not.toHaveBeenCalled();
  });

  it('counts what is held', async () => {
    usePresenceStore.getState().setConnection('offline', { dialFailed: true });
    const r = renderRN(<OfflineLine />);
    await actAsync(async () => {
      await submitChange('chat.pin', { chatId: 'a', pinned: true });
      await submitChange('chat.pin', { chatId: 'b', pinned: true });
      await flush();
    });
    expect(hasText(findHost(r.root, byTestId('offline-waiting')), '2 waiting to send')).toBe(true);
  });

  it('says Updating, and no version, for a restart the server announced', () => {
    usePresenceStore.getState().setConnection('reconnecting', { updating: true });
    const r = renderRN(<OfflineLine />);
    expect(textOf(findHost(r.root, byTestId('offline-line')))).toBe('Updating');
  });

  it('says Updating for the open chat’s host restarting, in the same word', () => {
    open({ state: 'host_restarting', since: 0, away: 'restarting', awaySince: 1, hostName: 'Mac' });
    const r = renderRN(<OfflineLine />);
    expect(textOf(findHost(r.root, byTestId('offline-line')))).toBe('Updating');
  });

  it('names the open chat’s host and when it was last seen when it is offline', () => {
    open({
      state: 'host_offline',
      since: 0,
      away: 'offline',
      awaySince: new Date(2026, 10, 30, 16, 41).getTime(),
      hostName: 'Mac',
    });
    const r = renderRN(<OfflineLine />);
    expect(textOf(findHost(r.root, byTestId('offline-line')))).toBe(
      'Mac is offline. Last seen 16:41',
    );
  });

  it('says nothing of a host when no chat is open, or the open chat’s host is fine', () => {
    const none = renderRN(<OfflineLine />);
    expect(queryHost(none.root, byTestId('offline-line'))).toBeNull();
    open({ state: 'idle', since: 0 });
    const fine = renderRN(<OfflineLine />);
    expect(queryHost(fine.root, byTestId('offline-line'))).toBeNull();
  });

  it('lets a link that is down win over what the phone last knew of the host', () => {
    open({ state: 'host_offline', since: 0, away: 'offline', awaySince: 1, hostName: 'Mac' });
    usePresenceStore.getState().setConnection('offline');
    usePresenceStore.setState({ hasInternet: false });
    const r = renderRN(<OfflineLine />);
    expect(textOf(findHost(r.root, byTestId('offline-line')))).toBe('Offline');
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
    usePresenceStore.getState().setConnection('offline');
    usePresenceStore.setState({ hasInternet: false });
    const r = renderRN(<NotLoaded />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), "Opens when you're back online")).toBe(
      true,
    );
  });

  it('says Still loading with a Retry once the wait is slow, and Retry asks again', () => {
    const retry = vi.fn();
    const r = renderRN(<NotLoaded view="slow" onRetry={retry} />);
    const line = findHost(r.root, byTestId('not-loaded'));
    expect(hasText(line, 'Still loading')).toBe(true);
    actSync(() => findHost(r.root, byTestId('not-loaded-retry')).props.onPress());
    expect(retry).toHaveBeenCalledOnce();
  });

  it('says what failed with a Retry, and keeps a Retry off a plain wait', () => {
    const retry = vi.fn();
    const failed = renderRN(<NotLoaded error="Couldn’t load list" onRetry={retry} />);
    expect(queryHost(failed.root, byTestId('not-loaded-retry'))).not.toBeNull();
    const waiting = renderRN(<NotLoaded view="loading" onRetry={retry} />);
    expect(queryHost(waiting.root, byTestId('not-loaded-retry'))).toBeNull();
  });

  it('prefers the offline words to Still loading when the device has no internet', () => {
    usePresenceStore.getState().setConnection('offline');
    usePresenceStore.setState({ hasInternet: false });
    const r = renderRN(<NotLoaded view="slow" onRetry={() => undefined} />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), "Opens when you're back online")).toBe(
      true,
    );
    expect(queryHost(r.root, byTestId('not-loaded-retry'))).toBeNull();
  });

  it("says the server's refusal in place of either", () => {
    usePresenceStore.setState({ connection: 'offline' });
    const r = renderRN(<NotLoaded error="forbidden" />);
    expect(hasText(findHost(r.root, byTestId('not-loaded')), 'forbidden')).toBe(true);
  });
});
