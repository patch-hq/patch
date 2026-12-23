import type { ScreenSessionView } from '@patch/wire';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { stateRowFields, newRow, mergeRow } from '../src/chat/rows.js';
import { useChatStore } from '../src/chat/store.js';
import { sendScreenDrive, useScreenSession } from '../src/screen/drive.js';
import { usePresenceStore } from '../src/stores/presenceStore.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session = { driver: 'agent' as const, since: 1, action: 'Clicking' };

describe('screen session on a chat row', () => {
  it('chat.state: omitted keeps it, null clears it', () => {
    const row = mergeRow(newRow('c1', 'h1', ''), stateRowFields({ screen: session }));
    expect(row.screen).toEqual(session);
    expect(mergeRow(row, stateRowFields({})).screen).toEqual(session);
    expect(mergeRow(row, stateRowFields({ screen: null })).screen).toBeNull();
  });

  it('sends the drive event', () => {
    const send = vi.fn();
    sendScreenDrive(send, 'c1', 'stop');
    expect(send).toHaveBeenCalledWith({
      type: 'patch.screen_control.drive',
      chatId: 'c1',
      action: 'stop',
    });
  });

  it('a surface reads the session while its host is online, and none once it is not', () => {
    let seen: ScreenSessionView | null | undefined;
    const Probe = (): null => {
      seen = useScreenSession('c1');
      return null;
    };
    const setOnline = (online: boolean): void =>
      usePresenceStore.setState({ hosts: { h1: { online } as never } });

    useChatStore.setState({ chats: {} });
    setOnline(true);
    act(() => {
      create(createElement(Probe));
    });
    expect(seen).toBeNull();

    act(() => useChatStore.setState({ chats: { c1: newRow('c1', 'h1', '') as never } }));
    expect(seen).toBeUndefined();

    act(() =>
      useChatStore.setState({
        chats: { c1: { ...newRow('c1', 'h1', ''), screen: session } as never },
      }),
    );
    expect(seen).toEqual(session);

    act(() => setOnline(false));
    expect(seen).toBeNull();
  });
});
