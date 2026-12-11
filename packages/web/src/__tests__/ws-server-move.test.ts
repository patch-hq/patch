// PatchWs dispatch for the server move (spec/03 § Moving the server): the record arrives in
// `auth.ok` and in `server.move.progress`, and a reconnect replaces it with the new server's.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { PatchWs, setActiveWs } from '../api/ws.js';
import { useServerMoveStore } from '../stores/serverMoveStore.js';
import type { ServerMoveRecord } from '@patch/wire';

class FakeWS {
  static OPEN = 1;
  static instances: FakeWS[] = [];
  readyState = 0;
  url: string;
  sent: string[] = [];
  listeners: Record<string, Array<(e: MessageEvent) => void>> = {};
  constructor(url: string) {
    this.url = url;
    FakeWS.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }
  addEventListener(name: string, cb: (e: MessageEvent) => void): void {
    (this.listeners[name] ??= []).push(cb);
  }
  removeEventListener(): void {}
  emit(name: string, data: unknown): void {
    for (const cb of this.listeners[name] ?? []) cb(data as MessageEvent);
  }
  open(): void {
    this.readyState = 1;
    this.emit('open', {});
  }
  receive(payload: unknown): void {
    this.emit('message', { data: JSON.stringify(payload) });
  }
}

async function connectAndOpen(url = 'ws://test/ws'): Promise<{ ws: PatchWs; fake: FakeWS }> {
  const ws = new PatchWs(url);
  ws.connect();
  await Promise.resolve();
  const fake = FakeWS.instances[FakeWS.instances.length - 1]!;
  fake.open();
  return { ws, fake };
}

const MOVE: ServerMoveRecord = {
  moveId: 'm1',
  state: 'running',
  targetHostId: 'h1',
  targetName: 'patch-box',
  steps: [
    { step: 'install', status: 'done' },
    { step: 'stop', status: 'done' },
    { step: 'copy', status: 'active' },
    { step: 'start', status: 'pending' },
    { step: 'reconnect', status: 'pending' },
  ],
  cancellable: true,
  startedAt: 1,
  updatedAt: 2,
};
const authOk = { type: 'auth.ok', accountId: 'a', surfaceId: 's', hosts: [], accountFeed: true };

beforeEach(() => {
  FakeWS.instances = [];
  (globalThis as unknown as { WebSocket: typeof FakeWS }).WebSocket = FakeWS;
  useServerMoveStore.setState({ move: null });
});

afterEach(() => {
  setActiveWs(null);
});

describe('PatchWs dispatch — server move', () => {
  it('takes the move from auth.ok, then each progress record, then its end', async () => {
    const { ws, fake } = await connectAndOpen();
    fake.receive({ ...authOk, serverMove: MOVE });
    expect(useServerMoveStore.getState().move).toEqual(MOVE);

    const next = { ...MOVE, copy: { files: 4, filesDone: 2, bytes: 100, bytesDone: 50 } };
    fake.receive({ type: 'server.move.progress', move: next });
    expect(useServerMoveStore.getState().move).toEqual(next);

    fake.receive({ type: 'server.move.progress', move: null });
    expect(useServerMoveStore.getState().move).toBeNull();
    ws.close();
  });

  it('picks the move back up from the greeting after a reconnect, and clears it when the new server has none', async () => {
    const first = await connectAndOpen();
    first.fake.receive({ ...authOk, serverMove: MOVE });
    first.ws.close();

    const again = await connectAndOpen();
    const arrived = {
      ...MOVE,
      steps: MOVE.steps.map((s) => ({ ...s, status: 'done' as const })),
      state: 'done' as const,
    };
    again.fake.receive({ ...authOk, serverMove: arrived });
    expect(useServerMoveStore.getState().move).toEqual(arrived);

    again.fake.receive(authOk);
    expect(useServerMoveStore.getState().move).toBeNull();
    again.ws.close();
  });
});
