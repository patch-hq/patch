// The phone's folder trust chip (spec/04 § Folder trust).

import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ChatRow } from '@patch/client';
import { actSync, byTestId, findHost, queryHost, renderRN } from './testUtils/render';
import { FolderTrustChip } from '../src/components/chat/FolderTrustChip';

const trust = vi.hoisted(() => vi.fn(() => new Promise<void>(() => {})));
vi.mock('@patch/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@patch/client')>()),
  trustChatFolder: trust,
}));

const row = (folderUntrusted: boolean): ChatRow =>
  ({ chatId: 'c1', folder: '/work/app', folderUntrusted }) as ChatRow;

describe('FolderTrustChip', () => {
  it('is absent for a trusted folder', () => {
    const view = renderRN(<FolderTrustChip row={row(false)} />);
    expect(queryHost(view.root, byTestId('folder-trust-chip'))).toBeNull();
  });

  it('asks to trust the chat’s folder', () => {
    const view = renderRN(<FolderTrustChip row={row(true)} />);
    actSync(() => findHost(view.root, byTestId('folder-trust')).props.onPress());
    expect(trust).toHaveBeenCalledWith('c1');
  });
});
