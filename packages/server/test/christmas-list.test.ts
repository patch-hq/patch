// The Christmas shopping list through the real assembled server: a snoozed chat on a long goal asks for a to-do
// list, a decision and a Pad review (the host's own run of this sequence is packages/host/test/christmas-list.test.ts).
// Nothing is pushed while it is snoozed; when the snooze ends the user is told once; ticking, answering and
// withdrawing push nothing; a restart does not tell them again; and the chat's status says waiting exactly while
// something is asked.

import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair } from '@patch/auth';
import { Registry } from '../src/registry.js';
import type { PushBackend } from '../src/notifications/router.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { buildAll } from '../src/app.js';
import { hostSnapshot } from './support/turn-facts.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function server(dir: string, sent: { body: string }[]) {
  const registry = Registry.load(dir);
  if (!registry.getAccount()) registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.registerPushToken({
    surfaceId: 'srf-phone',
    accountId: ACCOUNT.publicKey,
    token: 'fcm-phone-token',
    registeredAt: 1,
  });
  const link = new InProcessHostLink();
  const pushBackend: PushBackend = {
    send: async (tokens, payload) => {
      sent.push(payload as { body: string });
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const built = await buildAll({ logger: false, registry, hostLink: link, pushBackend });
  await link.emit({
    type: 'chat.spawned',
    chatId: 'christmas',
    hostId: 'd1',
    folder: '/p',
    seq: 1,
    ts: 0,
  } as WireEvent);
  return { built, link };
}

const item = (id: string, text: string, done = false) => ({ id, text, done });
const LABEL = item('i1', 'Pay the Royal Mail label');
const POST = item('i2', "Post Peter's parcel");
const REBOOK = item('i3', 'Rebook the Amazon parcel');
const cards = {
  list: (...items: ReturnType<typeof item>[]) => ({
    id: 'list',
    kind: 'todo',
    title: 'Things to do',
    items,
    createdAt: 1,
  }),
  reply: { id: 'reply', kind: 'yesno', title: 'Reply to Tuk Tuk on WhatsApp?', createdAt: 2 },
  pad: { id: 'pad', kind: 'text', title: 'Review the gift tag designs', createdAt: 3 },
};

/** What the host sends when the cards are as given: its facts, then the chat's state. */
const step = (decisions: object[], snoozedUntil: number | null): WireEvent[] => [
  hostSnapshot('christmas', { declaredQuestion: decisions.length > 0 }, 'd1'),
  {
    type: 'chat.state',
    chatId: 'christmas',
    hostId: 'd1',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/p',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    name: 'Christmas shopping list',
    snoozedUntil,
    decisions,
  } as WireEvent,
];

describe('the Christmas shopping list', () => {
  it('is silent while snoozed, told once when the snooze ends, not again for ticks or after a restart, and waiting exactly while asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-christmas-'));
    const sent: { body: string }[] = [];
    const snoozed = Date.now() + 3_600_000;
    const asked = [cards.list(LABEL, POST, REBOOK), cards.reply, cards.pad];
    const first = await server(dir, sent);
    const status = () => first.built.chatState.held('christmas')?.chatStatus?.state;
    const play = async (decisions: object[], until: number | null) => {
      for (const frame of step(decisions, until)) await first.link.emit(frame);
      await first.built.chatState.settled();
      await pause(40);
    };
    try {
      await play(asked, snoozed);
      expect(status()).toBe('waiting_for_user');
      expect(sent).toEqual([]);

      await play(asked, null);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(sent[0]!.body).toBe(
        'Christmas shopping list needs you: Pay the Royal Mail label, and 4 more',
      );

      await play(
        [cards.list({ ...LABEL, done: true }, POST, REBOOK), cards.reply, cards.pad],
        null,
      );
      await play([cards.list({ ...LABEL, done: true }, POST), cards.pad], null);
      await play([cards.list({ ...LABEL, done: true }, POST)], null);
      expect(status()).toBe('waiting_for_user');
      expect(sent).toHaveLength(1);
      first.built.needsYou.opened('christmas');
      await pause(40);
    } finally {
      await first.built.app.close();
    }

    const second = await server(dir, sent);
    try {
      for (const frame of step([cards.list({ ...LABEL, done: true }, POST)], null)) {
        await second.link.emit(frame);
      }
      await pause(300);
      expect(sent).toHaveLength(1);

      for (const frame of step([], null)) await second.link.emit(frame);
      await second.built.chatState.settled();
      expect(second.built.chatState.held('christmas')?.chatStatus?.state).toBe('idle');
    } finally {
      await second.built.app.close();
    }
  });
});
