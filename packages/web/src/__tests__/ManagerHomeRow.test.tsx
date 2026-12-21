// Settings → Manager → Home host: the host and folder of the Manager chat's row,
// and Move opens the dialog every chat uses.

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { type ChatRow, type HostPresence, useChatStore, usePresenceStore } from '@patch/client';
import { ManagerHomeRow } from '../routes/settings/ManagerRows.js';

const mac = {
  hostId: 'mac',
  online: true,
  lastSeenAt: null,
  host: { hostName: 'Work Mac' } as HostPresence['host'],
  accounts: {},
  folders: { roots: [], recent: [] },
} as HostPresence;

afterEach(() => {
  cleanup();
  useChatStore.setState({ chats: {} });
});

function mount(): void {
  render(
    <MemoryRouter>
      <ManagerHomeRow />
    </MemoryRouter>,
  );
}

describe('Manager home row', () => {
  it('names the host and folder the Manager chat lives in', () => {
    usePresenceStore.setState({ hosts: { mac } });
    useChatStore.setState({
      chats: {
        thread_manager: { chatId: 'thread_manager', hostId: 'mac', folder: '/m' } as ChatRow,
      },
    });
    mount();
    expect(screen.getByTestId('manager-home')).toHaveTextContent('Work Mac · /m');
  });

  it('Move opens the ordinary move dialog for the Manager', () => {
    usePresenceStore.setState({ hosts: { mac } });
    useChatStore.setState({
      chats: {
        thread_manager: { chatId: 'thread_manager', hostId: 'mac', folder: '/m' } as ChatRow,
      },
    });
    mount();
    fireEvent.click(screen.getByTestId('manager-home-move'));
    expect(screen.getByTestId('move-chat-from')).toHaveTextContent('Work Mac · /m');
  });

  it('is not movable before the Manager exists', () => {
    mount();
    expect(screen.getByTestId('manager-home-move')).toBeDisabled();
  });
});
