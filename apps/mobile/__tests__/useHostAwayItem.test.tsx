// spec/15 § Chat detail: a chat whose host is away says so from the server's
// status for that chat, in the words the web and the CLI use, kept while a
// message waits.
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { renderRN } from './testUtils/render';
import { useHostAwayItem } from '../src/components/chat/status/useAwareItems';
import { usePresenceStore } from '../src/stores/presenceStore';
import type { ChatRow } from '../src/stores/types';

function renderHook<T>(use: () => T): T {
  let out: T | undefined;
  function Probe(): null {
    out = use();
    return null;
  }
  renderRN(<Probe />);
  return out as T;
}

const since = new Date(2026, 10, 30, 16, 41).getTime();
const away = { away: 'offline', awaySince: since, hostName: 'Mac' };
const row = (state: string, extra: Record<string, unknown> = {}): ChatRow =>
  ({ chatId: 'c1', hostId: 'h1', chatStatus: { state, since, ...extra } }) as unknown as ChatRow;
const host = (online: boolean): void =>
  usePresenceStore.setState({
    hosts: { h1: { hostId: 'h1', online, host: { hostName: 'Mac' } } },
  } as never);

afterEach(() => usePresenceStore.setState({ hosts: {} }));

describe('useHostAwayItem', () => {
  it('names the host and when it was last seen on host_offline, whatever presence says', () => {
    host(true);
    const item = renderHook(() => useHostAwayItem(row('host_offline', away)));
    expect(item?.summary).toBe('Mac is offline · Last seen 16:41');
    expect(item?.testID).toBe('host-banner');
  });

  it('says updating for host_restarting', () => {
    host(false);
    expect(
      renderHook(() => useHostAwayItem(row('host_restarting', { ...away, away: 'restarting' })))
        ?.summary,
    ).toBe('Mac is updating · Back in about a minute');
  });

  it('is null for any other status, whatever presence says', () => {
    host(false);
    expect(renderHook(() => useHostAwayItem(row('running')))).toBeNull();
  });

  it('stays while a message waits and the host is still away', () => {
    host(false);
    const held = row('queued_offline', away);
    expect(renderHook(() => useHostAwayItem(held))?.summary).toBe(
      'Mac is offline · Last seen 16:41',
    );
  });
});
