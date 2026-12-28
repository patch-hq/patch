// Opening files from a chat: the link_file card and a file-changing tool row.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { useNavStore } from '@patch/client';
import { SubjectContext } from '../src/lib/workspace';
import { openFiles, resetTabs } from './testUtils/tabs';
import { LinkFileCard } from '../src/components/chat/timeline/FileCards';
import { OpenFileRow } from '../src/components/chat/timeline/toolParts';
import { __resetRouterMock, routerMock } from './stubs/expo-router';
import { actSync, byTestId, findHost, renderRN } from './testUtils/render';

beforeEach(() => {
  __resetRouterMock();
  resetTabs();
});

const CHAT = { kind: 'chat', chatId: 'c1' } as const;
const inChat = (el: React.ReactElement): React.ReactElement => (
  <SubjectContext.Provider value={CHAT}>{el}</SubjectContext.Provider>
);

const link = { name: 'a.md', absPath: '/p/a.md', isDirectory: false };
const press = (root: ReturnType<typeof renderRN>['root']) =>
  actSync(() => findHost(root, (n) => typeof n.props.onPress === 'function').props.onPress());

describe('the link_file card', () => {
  it('opens the file as a tab of the chat, and the folder in Open a file', () => {
    press(renderRN(inChat(<LinkFileCard link={link} hostId="h1" />)).root);
    expect(openFiles(CHAT)).toEqual([{ kind: 'file', hostId: 'h1', path: '/p/a.md' }]);
    press(
      renderRN(
        inChat(<LinkFileCard link={{ ...link, absPath: '/p', isDirectory: true }} hostId="h1" />),
      ).root,
    );
    expect(routerMock.push).toHaveBeenLastCalledWith({
      pathname: '/open-file',
      params: { kind: 'chat', id: 'c1', hostId: 'h1', browse: '/p' },
    });
  });

  it('opens a folder in the Files tab when it is not in a chat', () => {
    press(
      renderRN(<LinkFileCard link={{ ...link, absPath: '/p', isDirectory: true }} hostId="h1" />)
        .root,
    );
    expect(useNavStore.getState().trail).toEqual([{ hostId: 'h1', path: '/p', top: 0 }]);
    expect(routerMock.navigate).toHaveBeenCalledWith('/(tabs)/files');
  });
});

describe('a file-changing tool row', () => {
  it('opens the file where the change is', () => {
    const r = renderRN(inChat(<OpenFileRow hostId="h1" path="/p/a.ts" at={{ find: 'const y' }} />));
    actSync(() => findHost(r.root, byTestId('tool-call-open-file')).props.onPress());
    expect(openFiles(CHAT)).toEqual([
      { kind: 'file', hostId: 'h1', path: '/p/a.ts', find: 'const y' },
    ]);
  });
});
