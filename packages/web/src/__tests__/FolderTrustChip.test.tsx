// The chat bar's folder trust chip (spec/04 § Folder trust).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api, type ChatRow } from '@patch/client';
import { FolderTrustChip } from '../components/chips/FolderTrustChip.js';

const row = (folderUntrusted: boolean): ChatRow =>
  ({ chatId: 'c1', folder: '/work/app', folderUntrusted }) as ChatRow;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('FolderTrustChip', () => {
  it('is absent for a trusted folder', () => {
    render(<FolderTrustChip row={row(false)} />);
    expect(screen.queryByTestId('folder-trust-chip')).toBeNull();
  });

  it('asks to trust the chat’s folder and waits', () => {
    const trust = vi.spyOn(api, 'trustChatFolder').mockReturnValue(new Promise(() => {}));
    render(<FolderTrustChip row={row(true)} />);
    expect(screen.getByTestId('folder-trust-chip')).toHaveTextContent('Folder not trusted');
    fireEvent.click(screen.getByTestId('folder-trust'));
    expect(trust).toHaveBeenCalledWith('c1');
    expect(screen.getByTestId('folder-trust')).toBeDisabled();
  });
});
