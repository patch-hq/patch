import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WIRE_PROTOCOL_VERSION } from '@patch/wire';
import { createMobileConnection } from '../src/connection';
import { saveCredential } from '../src/lib/credential';
import { outbox } from '../src/lib/outbox';
import { usePresenceStore } from '../src/stores/presenceStore';
import { installFakeWebSocket, restoreWebSocket, FakeWebSocket } from './testUtils/fakeWebSocket';

const greeting = JSON.stringify({
  type: 'auth.ok',
  protocol: WIRE_PROTOCOL_VERSION,
  accountId: 'a',
  surfaceId: 's',
  hosts: [{ hostId: 'd1', online: true, lastSeenAt: 1, host: null, accounts: [] }],
});

describe('what is still pending is sent again once per reconnect', () => {
  let conn: ReturnType<typeof createMobileConnection>;
  let redelivered: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    installFakeWebSocket();
    saveCredential('a.b.c');
    usePresenceStore.setState({ hosts: {} });
    redelivered = vi.spyOn(outbox, 'reconnected');
    conn = createMobileConnection();
    conn.connect();
    FakeWebSocket.last().emitOpen();
    FakeWebSocket.last().emitMessage(greeting);
  });

  afterEach(() => {
    conn.close();
    restoreWebSocket();
    vi.restoreAllMocks();
  });

  it('a greeting that replays the hosts already online redelivers once, not once per host.online', () => {
    for (let i = 0; i < 4; i++)
      FakeWebSocket.last().emitMessage(JSON.stringify({ type: 'host.online', hostId: 'd1' }));
    expect(redelivered).toHaveBeenCalledTimes(1);
  });

  it('a host that went away and came back redelivers again', () => {
    const sock = FakeWebSocket.last();
    sock.emitMessage(
      JSON.stringify({ type: 'host.offline', hostId: 'd1', reason: 'host disconnected' }),
    );
    sock.emitMessage(JSON.stringify({ type: 'host.online', hostId: 'd1' }));
    expect(redelivered).toHaveBeenCalledTimes(2);
  });
});
