// What an older host or app is told, and who may read and undo what a chat was let do.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_ACCESS_PROTOCOL } from '@patch/wire';
import { callerRig } from '../helpers/caller-rig.js';

describe('peers from before agent access, and the levels of a chat', () => {
  let rig: Awaited<ReturnType<typeof callerRig>>;
  let host: { authorization: string };
  let web: { authorization: string };
  beforeAll(async () => {
    rig = await callerRig();
    host = await rig.host('host-a');
    rig.hostLink.addOnlineHost('host-a');
    web = await rig.surface('web');
    await rig.hostLink.emit(
      { type: 'chat.spawned', hostId: 'host-a', chatId: 'c1', folder: '/work' } as never,
      'host-a',
    );
  });
  afterAll(() => rig.close());

  const check = (body: unknown) =>
    rig.app.inject({
      method: 'POST',
      url: '/api/permissions/check',
      headers: host,
      payload: body as never,
    });

  it('answers a host from before it host_too_old, before reading what it sent', async () => {
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL - 1;
    const res = await check({ not: 'a request' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'host_too_old' });
    rig.hostLink.protocol = AGENT_ACCESS_PROTOCOL;
    expect((await check({ not: 'a request' })).statusCode).toBe(400);
  });

  it('lists no allowances to an app from before levels', async () => {
    const res = await rig.app.inject({ url: '/api/permissions/allowances', headers: web });
    expect(res.json()).toEqual({ allowances: [] });
  });

  it('lists a chat’s levels to a person’s app, and to nobody else', async () => {
    const res = await rig.app.inject({ url: '/api/permissions/chats/c1', headers: web });
    expect(res.json()).toEqual({ groups: [] });
    for (const kind of ['terminal', 'screen', 'tv'] as const) {
      const other = await rig.surface(kind);
      const refused = await rig.app.inject({ url: '/api/permissions/chats/c1', headers: other });
      expect(refused.statusCode, kind).toBe(403);
    }
    const agent = await rig.bridge('host-a', 'GET', '/api/permissions/chats/c1', undefined, 'c1');
    expect(agent.body).toMatchObject({ error: 'never_for_agents' });
  });

  it('takes a level back only for a person’s app, and says when there was none', async () => {
    const agent = await rig.bridge(
      'host-a',
      'DELETE',
      '/api/permissions/chats/c1/patch',
      undefined,
      'c1',
    );
    expect(agent.body).toMatchObject({ error: 'never_for_agents' });
    const none = await rig.app.inject({
      method: 'DELETE',
      url: '/api/permissions/chats/c1/patch',
      headers: web,
    });
    expect(none.statusCode).toBe(404);
  });

  it('asks the chat’s host to undo a level it holds, for a person’s app only', async () => {
    const url = '/api/permissions/chats/c1/files?requestId=r1';
    const agent = await rig.bridge('host-a', 'DELETE', url, undefined, 'c1');
    expect(agent.body).toMatchObject({ error: 'never_for_agents' });
    expect((await rig.app.inject({ method: 'DELETE', url, headers: host })).statusCode).toBe(403);
    expect(rig.hostLink.sent.some((s) => s.event.type === 'chat.level_undo')).toBe(false);
    const done = await rig.app.inject({ method: 'DELETE', url, headers: web });
    expect(done.statusCode).toBe(200);
    expect(rig.hostLink.sent).toContainEqual(
      expect.objectContaining({
        hostId: 'host-a',
        event: { type: 'chat.level_undo', chatId: 'c1', requestId: 'r1' },
      }),
    );
  });
});
