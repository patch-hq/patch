// "Snooze until complete" on a chat with no goal asks the host for a drafted goal
// (spec/04 § Snooze): POST /api/chats/:id/goal-draft round-trips a
// `patch.goal_draft.request` over the real server↔host link. A chat with no
// conversation has nothing to draft from, and that reason reaches the surface.

import { describe, it, expect, afterEach } from 'vitest';
import { startHarness, until, type E2EHarness } from './harness.js';

let h: E2EHarness | undefined;
afterEach(async () => {
  if (h) await h.close();
  h = undefined;
});

describe('e2e goal draft over the real server↔host path', () => {
  it('reports why a chat with no conversation cannot be drafted a goal, and sets nothing', async () => {
    h = await startHarness();
    const jwt = await h.mintSurface('gd-1');
    const spawned = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${jwt}` },
      payload: { hostId: h.hostId, folder: h.folder },
    });
    const chatId = (spawned.json() as { chatId: string }).chatId;
    await until(
      async () => (await h!.built.chatState.open(chatId)) !== undefined,
      5000,
      'chat registered',
    );

    const res = await h.built.app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/goal-draft`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: {},
    });
    expect(res.statusCode).toBe(502);
    expect((res.json() as { error: string }).error).toMatch(/no conversation/);
    expect((await h.built.chatState.open(chatId))?.snoozedUntil ?? null).toBeNull();
  });

  it('404s an unknown chat', async () => {
    h = await startHarness();
    const jwt = await h.mintSurface('gd-2');
    const res = await h.built.app.inject({
      method: 'POST',
      url: '/api/chats/nope/goal-draft',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });
});
