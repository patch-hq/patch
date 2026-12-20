import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSocket } from '@patch/client/testing';
import { createWebConnection } from '../connection/index.js';
import { outbox } from '../lib/outbox.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { installSocket, TEST_PROTOCOL } from './helpers/fakeSocket.js';

const host = { hostId: 'd1', online: true, lastSeenAt: 1, host: null, accounts: [] };
const greeting = {
  type: 'auth.ok',
  protocol: TEST_PROTOCOL,
  accountId: 'a',
  surfaceId: 's',
  hosts: [host],
};

const open: Array<{ close(): void }> = [];
const closeAfter = (conn: { close(): void }): void => void open.push(conn);

describe('what is still pending is sent again once per reconnect', () => {
  afterEach(() => {
    for (const conn of open.splice(0)) conn.close();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    installSocket();
    usePresenceStore.setState({ hosts: {} });
  });

  it('a greeting that replays the hosts already online redelivers once, not once per host.online', () => {
    const redelivered = vi.spyOn(outbox, 'reconnected');
    const conn = createWebConnection();
    conn.connect();
    closeAfter(conn);
    const socket = FakeSocket.last;
    socket.open();
    socket.receive(greeting);
    for (let i = 0; i < 4; i++) socket.receive({ type: 'host.online', hostId: 'd1' });
    expect(redelivered).toHaveBeenCalledTimes(1);
  });

  it('a host that went away and came back redelivers again', () => {
    const redelivered = vi.spyOn(outbox, 'reconnected');
    const conn = createWebConnection();
    conn.connect();
    closeAfter(conn);
    const socket = FakeSocket.last;
    socket.open();
    socket.receive(greeting);
    socket.receive({ type: 'host.offline', hostId: 'd1', reason: 'host disconnected' });
    socket.receive({ type: 'host.online', hostId: 'd1' });
    expect(redelivered).toHaveBeenCalledTimes(2);
  });
});
