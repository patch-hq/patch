// A new chat's first check of its credential (spec/10 § Credentials on a host): a server that has not
// answered is no reason to refuse the chat or to call the host signed out.

import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import type { Daemon } from '../src/chatRunner.js';
import { handleSpawnRequest } from '../src/link/spawnRequest.js';

function spawnWith(credential: unknown) {
  const sent: WireEvent[] = [];
  const spawn = vi.fn(async () => 'chat-1');
  const daemon = {
    hostId: 'h1',
    backendCredential: async () => credential,
    spawner: { spawn },
  } as unknown as Daemon;
  const request = {
    type: 'chat.spawn_request',
    folder: '/tmp',
    model: 'claude-fable-5-2',
  } as Parameters<typeof handleSpawnRequest>[0];
  return {
    sent,
    spawn,
    run: () =>
      handleSpawnRequest(
        request,
        {
          daemon,
          logger: pino({ level: 'silent' }),
          buildAccountReport: () => ({ type: 'host.account' }) as never,
          heldAccounts: () => [],
        },
        (e) => void sent.push(e as WireEvent),
      ),
  };
}

describe('chat.spawn_request while the server has not answered', () => {
  it('goes ahead and says nothing is signed out', async () => {
    const t = spawnWith({ ok: false, reason: 'Work: no answer', unanswered: true });
    await t.run();
    expect(t.spawn).toHaveBeenCalled();
    expect(
      t.sent.filter((e) => e.type === 'host.unauthenticated' || e.type === 'chat.error'),
    ).toEqual([]);
  });

  it('still refuses a credential the server refused', async () => {
    const t = spawnWith({ ok: false, reason: 'Work: no such credential' });
    await t.run();
    expect(t.spawn).not.toHaveBeenCalled();
    expect(t.sent.some((e) => e.type === 'host.unauthenticated')).toBe(true);
  });
});
