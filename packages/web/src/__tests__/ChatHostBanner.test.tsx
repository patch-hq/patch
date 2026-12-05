// ChatHostBanner — the one banner a chat shows when its host is away. It reads
// the server's status for the chat, never presence (spec/05 § Chat status).

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ChatHostBanner } from '../components/ChatHostBanner.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import type { ChatRow } from '../stores/types.js';

const AWAY: Record<string, string> = { host_offline: 'offline', host_restarting: 'restarting' };
const row = (state: string, since = new Date(2026, 10, 30, 16, 41).getTime()): ChatRow =>
  ({
    chatId: 'c1',
    hostId: 'h1',
    chatStatus: {
      state,
      since,
      ...(AWAY[state] ? { away: AWAY[state], awaySince: since, hostName: 'Mac' } : {}),
    },
  }) as unknown as ChatRow;

describe('ChatHostBanner', () => {
  beforeEach(() => {
    usePresenceStore.setState({
      hosts: {
        h1: { hostId: 'h1', online: true, host: { hostName: 'Mac' }, accounts: {} } as never,
      },
    });
  });

  it('names the host and when it was last seen on host_offline, whatever presence says', () => {
    render(<ChatHostBanner row={row('host_offline')} />);
    const banner = screen.getByTestId('host-banner');
    expect(banner).toHaveTextContent('Mac is offline');
    expect(banner).toHaveTextContent('Last seen 16:41');
  });

  it('says the host is updating on host_restarting', () => {
    render(<ChatHostBanner row={row('host_restarting')} />);
    const banner = screen.getByTestId('host-banner');
    expect(banner).toHaveTextContent('Mac is updating');
    expect(banner).toHaveTextContent('Back in about a minute');
  });

  it.each(['running', 'idle', 'queued_offline', 'interrupted', 'failed'])(
    'renders nothing for %s, even with the host marked offline in presence',
    (state) => {
      usePresenceStore.setState({
        hosts: {
          h1: { hostId: 'h1', online: false, host: { hostName: 'Mac' }, accounts: {} } as never,
        },
      });
      const { container } = render(<ChatHostBanner row={row(state)} />);
      expect(container).toBeEmptyDOMElement();
    },
  );
});

describe('ChatHostBanner behind a held message', () => {
  it('keeps the offline banner while the host is away and a message waits', () => {
    const r = {
      chatId: 'c1',
      hostId: 'h1',
      chatStatus: {
        state: 'queued_offline',
        since: 9,
        away: 'offline',
        awaySince: new Date(2026, 10, 30, 16, 41).getTime(),
        hostName: 'Mac',
      },
    } as unknown as ChatRow;
    usePresenceStore.setState({
      hosts: {
        h1: { hostId: 'h1', online: false, host: { hostName: 'Mac' }, accounts: {} } as never,
      },
    });
    render(<ChatHostBanner row={r} />);
    expect(screen.getByTestId('host-banner')).toHaveTextContent('Mac is offline');
    expect(screen.getByTestId('host-banner')).toHaveTextContent('Last seen 16:41');
  });

  it('renders nothing for a held message once the host is back', () => {
    const r = {
      chatId: 'c1',
      hostId: 'h1',
      chatStatus: { state: 'queued_offline', since: 9 },
    } as unknown as ChatRow;
    const { container } = render(<ChatHostBanner row={r} />);
    expect(container).toBeEmptyDOMElement();
  });
});
