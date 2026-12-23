// patch_hosts / patch_manager — the host side of the Manager's tools for hosts and Manager settings.
// Everything lives on the server, so each route is REST calls over the link. NO FALLBACK: a downed
// link, a refusal or an unconfirmed switch is a loud error.

import { describe, it, expect } from 'vitest';
import { buildControl } from '../src/control/app.js';
import { testControlDeps } from './helpers/controlDeps.js';
import type { ServerApiCall, ServerApiAnswer } from '../src/accountsClient.js';

const AUTH = { authorization: 'Bearer local-secret' };

async function setup(answer: (c: ServerApiCall) => ServerApiAnswer | Promise<ServerApiAnswer>) {
  const calls: ServerApiCall[] = [];
  const app = await buildControl(
    testControlDeps({
      localKey: 'local-secret',
      serverApi: async (c) => {
        calls.push(c);
        return answer(c);
      },
    }),
  );
  return { app, calls };
}

const server =
  (disabled: () => boolean): ((c: ServerApiCall) => ServerApiAnswer) =>
  (c) => {
    if (c.path === '/api/chats/thread_manager')
      return { status: 200, body: { disabled: disabled() } };
    if (c.path === '/api/settings/shared')
      return {
        status: 200,
        body: { settings: { managerWake: 'batched', managerWakeIntervalMinutes: 60 } },
      };
    if (c.path === '/api/manager/finished')
      return {
        status: 200,
        body: { waiting: 2, sending: 0, lastSent: { at: 5, chats: 3 }, held: 'host offline' },
      };
    return { status: 200, body: { ok: true } };
  };

describe('/internal/hosts', () => {
  it('lists hosts with their version, renamed from the server roster', async () => {
    const { app, calls } = await setup(() => ({
      status: 200,
      body: {
        hosts: [
          {
            hostId: 'h1',
            hostName: 'box',
            online: true,
            hostVersion: '1.2.3',
            updateAvailable: false,
            compat: 'compatible',
          },
          { hostId: 'h2', hostName: null, online: false },
        ],
      },
    }));
    const res = await app.inject({ method: 'GET', url: '/internal/hosts', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      hosts: [
        {
          hostId: 'h1',
          hostName: 'box',
          online: true,
          updateAvailable: false,
          compat: 'compatible',
          version: '1.2.3',
        },
        { hostId: 'h2', hostName: null, online: false },
      ],
    });
    expect(calls).toEqual([{ method: 'GET', path: '/api/hosts' }]);
  });

  it('passes a server refusal on', async () => {
    const { app } = await setup(() => ({ status: 500, body: {} }));
    const res = await app.inject({ method: 'GET', url: '/internal/hosts', headers: AUTH });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: 'server_refused',
      message: 'GET /api/hosts: server answered 500',
    });
  });
});

describe('/internal/manager', () => {
  it('reads on/off, the finished-chats mode and interval, and what is waiting', async () => {
    const { app } = await setup(server(() => false));
    const res = await app.inject({ method: 'GET', url: '/internal/manager', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      autoManager: true,
      finished: {
        mode: 'batched',
        intervalMinutes: 60,
        waiting: 2,
        sending: 0,
        lastSent: { at: 5, chats: 3 },
        held: 'host offline',
      },
    });
  });

  it('a disabled Manager reads as Auto manager off', async () => {
    const { app } = await setup(server(() => true));
    const res = await app.inject({ method: 'GET', url: '/internal/manager', headers: AUTH });
    expect(res.json()).toMatchObject({ autoManager: false });
  });

  it('switches it off and answers once the Manager row confirms', async () => {
    let disabled = false;
    const { app, calls } = await setup((c) => {
      if (c.method === 'POST') disabled = true;
      return server(() => disabled)(c);
    });
    const res = await app.inject({
      method: 'POST',
      url: '/internal/manager',
      headers: AUTH,
      payload: { autoManager: false },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ autoManager: false });
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      path: '/api/chats/thread_manager/disable',
      body: { disabled: true },
    });
  });

  it('says so when the home host never confirms the switch', async () => {
    const { app } = await setup(server(() => false));
    const res = await app.inject({
      method: 'POST',
      url: '/internal/manager',
      headers: AUTH,
      payload: { autoManager: false },
    });
    expect(res.statusCode).toBe(504);
    expect(res.json()).toMatchObject({ error: 'not_applied' });
  }, 15_000);

  it('refuses a non-boolean without calling the server', async () => {
    const { app, calls } = await setup(server(() => false));
    const res = await app.inject({
      method: 'POST',
      url: '/internal/manager',
      headers: AUTH,
      payload: { autoManager: 'yes' },
    });
    expect(res.statusCode).toBe(400);
    expect(calls).toEqual([]);
  });
});
