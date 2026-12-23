// Screen control's card on the phone (design/screen-first-use): the computer and what it still
// needs, Approve also turning Computer use on, the wait on the computer with Open again and
// Cancel, then Ready.

import { reportHost } from './testUtils/settingsFixtures';
import React from 'react';
import { act } from 'react-test-renderer';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { type ChatEventEntry, useChatStore } from '@patch/client';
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

vi.mock('../src/api/ws', () => ({ getWs: () => ({ send: vi.fn() }) }));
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

  it('waits on the computer with Open again and Cancel, then says Ready', async () => {
    const approved = { ...card, permissionResolved: 'approve' } as ChatEventEntry;
    const call = {
      seq: 3,
      kind: 'tool_call',
      tool: 'mcp__patch__patch_screen_open',
      toolArgs: { app: 'Google Chrome' },
      callId: 'call-open',
    } as ChatEventEntry;
    vi.mocked(api.computerUse)
      .mockReset()
      .mockResolvedValue(
        host({
          reach: 'none',
          active: true,
          chatId: CHAT,
          actionLabel: 'Waiting for Accessibility',
          blocked: BLOCKED,
        }) as never,
      );
    vi.mocked(api.openScreenPermission)
      .mockReset()
      .mockResolvedValue({} as never);
    vi.mocked(api.stopComputerUse)
      .mockReset()
      .mockResolvedValue({} as never);
    seed([approved, call], true);
    const r = await mount(approved);
    expect(textOf(r.root)).toContain('Waiting for');
    await actAsync(() => {
      findHost(r.root, byTestId('screen-control-open-again')).props['onPress']();
    });
    expect(api.openScreenPermission).toHaveBeenCalledWith('d1');
    await actAsync(() => {
      findHost(r.root, byTestId('screen-control-cancel')).props['onPress']();
    });
    expect(api.stopComputerUse).toHaveBeenCalledWith('d1');

    vi.mocked(api.computerUse).mockResolvedValue(
      host({
        reach: 'full',
        active: true,
        chatId: CHAT,
        actionLabel: 'Opening Google Chrome',
      }) as never,
    );
    await actAsync(() => new Promise((res) => setTimeout(res, 2_200)));
    expect(textOf(r.root)).toContain('Ready');
    expect(queryHost(r.root, byTestId('screen-control-open-again'))).toBeNull();
  });
});
