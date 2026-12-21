import { vi } from 'vitest';
import { HistoryLedger, type WireEvent } from '@patch/wire';
import {
  configureClient,
  Connection,
  type ConnectionPlatform,
  type CredentialPlatform,
  type LinkHooks,
} from '../../src/index.js';
import { forgetFramesSaid } from '../../src/connection/frames.js';
import { FakeSocket } from '../../src/testing/fakeSocket.js';
import { memory, platformBase } from '../memory.js';

export const authOk = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'auth.ok',
  accountId: 'acct',
  surfaceId: 'surface',
  hosts: [],
  protocol: 100,
  serverVersion: '1.2.3',
  ...extra,
});

export interface Harness {
  conn: Connection;
  platform: ConnectionPlatform & { credential: CredentialPlatform };
  active: { value: boolean; listeners: Set<(active: boolean) => void> };
  credential: { value: string | null };
  hooks: Required<{ [K in keyof LinkHooks]: ReturnType<typeof vi.fn> }>;
  socket: () => FakeSocket;
  /** Dial, open the socket and greet it. */
  greeted: (extra?: Record<string, unknown>) => FakeSocket;
  /** Dial and open the socket. */
  opened: () => FakeSocket;
  states: string[];
}

export function harness(
  opts: { readsHistory?: boolean; credential?: string | null; active?: boolean } = {},
): Harness {
  FakeSocket.install();
  forgetFramesSaid();
  memory.clear();
  const active = { value: opts.active ?? true, listeners: new Set<(a: boolean) => void>() };
  const credential = { value: opts.credential === undefined ? 'jwt' : opts.credential };
  const credentialPlatform: CredentialPlatform = {
    load: vi.fn(() => credential.value),
    renew: vi.fn(async () => ({ kind: 'renewed' as const })),
    ensureDeviceKey: vi.fn(async () => true),
    refused: vi.fn(),
  };
  const platform: ConnectionPlatform = {
    socketUrl: () => 'ws://test/ws',
    hello: (c) =>
      ({
        type: 'hello',
        clientType: 'surface-web',
        clientVersion: '1',
        protocol: 1,
        auth: c,
      }) as WireEvent,
    appActive: {
      isActive: () => active.value,
      subscribe: (listener) => {
        active.listeners.add(listener);
        return () => active.listeners.delete(listener);
      },
    },
    surfaceNoun: 'device',
    report: { error: vi.fn(), endCondition: vi.fn() },
    clientUpdate: {
      tooOld: vi.fn(() => ({ retryMs: null })),
      unreadable: vi.fn(() => ({ detail: 'unreadable' })),
      storeFailed: vi.fn(),
    },
  };
  configureClient({ ...platformBase, credential: credentialPlatform, connection: platform });
  const conn = new Connection({
    ledger: new HistoryLedger(),
    readsHistory: opts.readsHistory ?? true,
  });
  const hooks = {
    started: vi.fn(),
    state: vi.fn(),
    opened: vi.fn(),
    closed: vi.fn(),
    restarting: vi.fn(),
    retryAt: vi.fn(),
    authenticated: vi.fn(),
    feedReset: vi.fn(),
    foregrounded: vi.fn(),
    stopped: vi.fn(),
  };
  conn.onLink(hooks);
  const states: string[] = [];
  conn.onLink({ state: (s) => states.push(s) });
  const opened = (): FakeSocket => {
    conn.connect();
    const socket = FakeSocket.last;
    socket.open();
    return socket;
  };
  return {
    conn,
    platform: Object.assign(platform, { credential: credentialPlatform }),
    active,
    credential,
    hooks,
    states,
    socket: () => FakeSocket.last,
    opened,
    greeted: (extra) => {
      const socket = opened();
      socket.receive(authOk(extra));
      return socket;
    },
  };
}

export const setActive = (h: Harness, value: boolean): void => {
  h.active.value = value;
  for (const listener of [...h.active.listeners]) listener(value);
};
