// Opening files from a chat: the link_file card, a file-changing tool row and the header's folder button.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useChatStore } from '@patch/client';
import { ChatHeader } from '../src/components/chat/ChatHeader';
import { LinkFileCard } from '../src/components/chat/timeline/FileCards';
import { OpenFileRow } from '../src/components/chat/timeline/toolParts';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { actSync, byTestId, findHost, queryHost, renderRN } from './testUtils/render';

beforeEach(() => __resetRouterMock());

const link = { name: 'a.md', absPath: '/p/a.md', isDirectory: false };
const press = (root: ReturnType<typeof renderRN>['root']) =>
  actSync(() => findHost(root, (n) => typeof n.props.onPress === 'function').props.onPress());

describe('the link_file card', () => {
  it('opens the file, or the folder, on the chat’s host', () => {
    press(renderRN(<LinkFileCard link={link} hostId="h1" />).root);
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/file',
      params: { hostId: 'h1', path: '/p/a.md' },
    });
    press(
      renderRN(<LinkFileCard link={{ ...link, absPath: '/p', isDirectory: true }} hostId="h1" />)
        .root,
    );
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/files/folder',
      params: { hostId: 'h1', path: '/p' },
    });
  });
});

describe('a file-changing tool row', () => {
  it('opens the file where the change is', () => {
    const r = renderRN(<OpenFileRow hostId="h1" path="/p/a.ts" at={{ find: 'const y' }} />);
    actSync(() => findHost(r.root, byTestId('tool-call-open-file')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/files/file',
      params: { hostId: 'h1', path: '/p/a.ts', find: 'const y' },
    });
  });
});

describe('the chat header’s folder button', () => {
  const row = (folder: string, hostId: string) =>
    ({
      chatId: 'c1',
      name: 'x',
      folder,
      hostId,
      chatStatus: { state: 'idle', since: 0 },
      status: 'active',
      pinned: false,
      lastUpdated: 1,
      todos: [],
    }) as never;
  beforeEach(() => useChatStore.getState()._reset());

  it('opens the chat’s folder on its host', () => {
    const r = renderRN(
      <ChatHeader chatId="c1" row={row('/p/bus', 'h1')} title="x" onToggleFind={() => {}} />,
    );
    actSync(() => findHost(r.root, byTestId('chat-folder-open')).props.onPress());
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/files/folder',
      params: { hostId: 'h1', path: '/p/bus' },
    });
  });

  it('is absent for a chat with no folder', () => {
    const r = renderRN(
      <ChatHeader chatId="c1" row={row('', 'h1')} title="x" onToggleFind={() => {}} />,
    );
    expect(queryHost(r.root, byTestId('chat-folder-open'))).toBeNull();
  });
});
