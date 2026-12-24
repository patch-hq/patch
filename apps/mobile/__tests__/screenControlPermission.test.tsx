// Screen control's card on the phone (design/screen-first-use): the computer and what it still
// needs, Approve also turning Computer use on, the wait on the computer with Open again and
// Cancel, then Ready.

import { reportHost } from './testUtils/settingsFixtures';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { type ChatEventEntry, useChatStore, usePresenceStore } from '@patch/client';
import { ScreenControlPermission } from '../src/components/chat/timeline/ScreenControlPermission';
import {
  renderRN,
  findHost,
  queryHost,
  byTestId,
  textOf,
  actAsync,
  flush,
} from './testUtils/render';
import '../src/lib/outbox';
import { api } from '../src/api/rest';
import { mockClientApi } from './testUtils/mockClientApi';

const ws = vi.hoisted(() => ({ safeSend: vi.fn(), send: vi.fn() }));
vi.mock('../src/api/ws', () => ({ getWs: () => ws }));
vi.mock('../src/lib/permissionDeliveryTracker', () => ({
  permissionResponses: { send: vi.fn() },
}));
mockClientApi({
  computerUse: vi.fn(),
  stopComputerUse: vi.fn(),
  openScreenPermission: vi.fn(),
  setPreferences: vi.fn(),
});

const CHAT = 'c-screen';
const BLOCKED = {
  permission: 'accessibility',
  label: 'Accessibility',
  canOpenSettings: true,
} as const;
const card: ChatEventEntry = {
  seq: 2,
  kind: 'permission',
  tool: 'Screen control',
  requestId: 'req-1',
  callId: 'call-1',
  toolArgs: {},
} as ChatEventEntry;

type R = ReturnType<typeof renderRN>;
const mounted: R[] = [];
afterEach(() => {
  for (const r of mounted.splice(0)) act(() => r.unmount());
});

function seed(entries: ChatEventEntry[], running: boolean): void {
  reportHost('d1', { hostName: 'Mac' });
  useChatStore.setState((s) => ({
    chats: {
      ...s.chats,
      [CHAT]: {
        chatId: CHAT,
        hostId: 'd1',
        pendingPermissions: [],
        chatStatus: { state: running ? 'running' : 'idle', since: 0 },
      } as never,
    },
    timelines: { ...s.timelines, [CHAT]: entries },
  }));
}

function setSession(screen: Record<string, unknown>): void {
  act(() => {
    usePresenceStore.setState({ hosts: { d1: { online: true } } } as never);
    useChatStore.setState((s) => ({
      chats: { ...s.chats, [CHAT]: { ...s.chats[CHAT]!, screen } as never },
    }));
  });
}

function host(screen: Record<string, unknown>) {
  return {
    hosts: [{ hostId: 'd1', name: 'Mac', screen: { platform: 'darwin', mode: 'ask', ...screen } }],
  };
}

async function mount(entry: ChatEventEntry): Promise<R> {
  const r = renderRN(<ScreenControlPermission chatId={CHAT} entry={entry} />);
  mounted.push(r);
  await flush();
  return r;
}

describe('Screen control card (phone)', () => {
  it('names what the computer needs, and Approve turns Computer use on', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue(host({ reach: 'none', active: false, blocked: BLOCKED }) as never);
    vi.mocked(api.setPreferences)
      .mockReset()
      .mockResolvedValue({ preferences: { experimentalComputerUse: true } } as never);
    seed([card], false);
    const r = await mount(card);
    expect(textOf(r.root)).toContain('Needs Accessibility');
    expect(textOf(findHost(r.root, byTestId('screen-control-note')))).toContain(
      'You allow it once on',
    );
    await actAsync(() => {
      findHost(r.root, byTestId('permission-option-approve')).props['onPress']();
    });
    expect(api.setPreferences).toHaveBeenCalledWith({ experimentalComputerUse: true });
  });

  it('waits on the computer while the session says so, then says Ready', async () => {
    const approved = { ...card, permissionResolved: 'approve' } as ChatEventEntry;
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue(host({ reach: 'none' }) as never);
    vi.mocked(api.openScreenPermission)
      .mockReset()
      .mockResolvedValue({} as never);
    seed([approved], true);
    setSession({ driver: 'agent', since: 1, waitingFor: BLOCKED });
    const r = await mount(approved);
    expect(textOf(r.root)).toContain('Waiting');
    await actAsync(() => {
      findHost(r.root, byTestId('screen-control-open-again')).props['onPress']();
    });
    expect(api.openScreenPermission).toHaveBeenCalledWith('d1');
    await actAsync(() => {
      findHost(r.root, byTestId('screen-control-cancel')).props['onPress']();
    });
    expect(ws.send).toHaveBeenCalledWith({
      type: 'patch.screen_control.drive',
      chatId: CHAT,
      action: 'stop',
    });
    expect(api.stopComputerUse).not.toHaveBeenCalled();

    setSession({ driver: 'agent', since: 1, action: 'Opening Google Chrome' });
    await flush();
    expect(textOf(r.root)).toContain('Ready');
    expect(queryHost(r.root, byTestId('screen-control-open-again'))).toBeNull();

    // A person has control: the agent is not carrying on.
    setSession({ driver: 'user', since: 1 });
    await flush();
    expect(textOf(r.root)).toContain('Approved');
    expect(textOf(r.root)).not.toContain('carrying on');
  });

  it('asks the host for its status once, not on a poll', async () => {
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue(host({ reach: 'none' }) as never);
    seed([card], false);
    await mount(card);
    await actAsync(() => new Promise((res) => setTimeout(res, 2_200)));
    expect(api.computerUse).toHaveBeenCalledTimes(1);
  });
});
