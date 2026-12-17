// `patch.list_chats.request` scope (spec/03 § Cross-chat tools): finding a chat
// by name covers every chat that is not deleted, hidden and snoozed included.

import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { searchChats } from '../src/chat-search.js';
import { bridge } from './helpers/bridge-rig.js';
import { NOW, queryRig } from './helpers/query-rig.js';
import { chatRow } from './helpers/roster-rows.js';

const world = () =>
  queryRig(
    [
      chatRow('active', { name: 'Chat active' }),
      chatRow('hidden', { name: 'Chat hidden', hidden: true }),
      chatRow('snoozed', { name: 'Chat snoozed', snoozedUntil: NOW + 60_000 }),
      chatRow('archived', { name: 'Chat archived', status: 'archived' }),
      chatRow('deleted', { name: 'Chat deleted', status: 'deleted' }),
    ].map((r) => ({ ...r, hostId: 'host-b' })),
  );

async function ask(scope?: 'archived' | 'all') {
  const w = await world();
  const res = (await bridge(w).ask({
    type: 'patch.list_chats.request',
    ...(scope ? { scope } : {}),
  })) as Extract<WireEvent, { type: 'patch.list_chats.response' }>;
  return { w, chats: res.chats };
}

describe('patch.list_chats.request scope', () => {
  it('scope all returns active, hidden, snoozed and archived, never deleted, each labelled', async () => {
    const { chats } = await ask('all');
    expect(chats.map((c) => c.chatId).sort()).toEqual(['active', 'archived', 'hidden', 'snoozed']);
    const by = (id: string) => chats.find((c) => c.chatId === id)!;
    expect(by('hidden')).toMatchObject({ hidden: true, snoozed: false, status: 'active' });
    expect(by('snoozed')).toMatchObject({ hidden: false, snoozed: true });
    expect(by('archived')).toMatchObject({ status: 'archived', hidden: false, snoozed: false });
    expect(by('active')).toMatchObject({ hidden: false, snoozed: false });
  });

  it('no scope lists current chats only', async () => {
    expect((await ask()).chats.map((c) => c.chatId)).toEqual(['active']);
  });

  it('scope archived lists archived only', async () => {
    expect((await ask('archived')).chats.map((c) => c.chatId)).toEqual(['archived']);
  });

  it('search covers hidden and snoozed chats and labels them', async () => {
    const { w } = await ask();
    const { results } = await searchChats(w, 'chat');
    expect(results.map((r) => r.chatId).sort()).toEqual([
      'active',
      'archived',
      'hidden',
      'snoozed',
    ]);
    expect(results.find((r) => r.chatId === 'hidden')).toMatchObject({ hidden: true });
    expect(results.find((r) => r.chatId === 'snoozed')).toMatchObject({ snoozed: true });
  });
});
