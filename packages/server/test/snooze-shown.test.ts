// A snoozed chat that needs the user (spec/04 § Snooze), end to end through the real assembled
// server: while the host's state frames say `snoozeShown` the chat is listed as active, counted
// out of Snoozed and notified like any other; when that settles it is back in its snooze and silent.

import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { Registry } from '../src/registry.js';
import type { PushBackend } from '../src/notifications/router.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { buildAll } from '../src/app.js';
import { createHostFacts } from './support/turn-facts.js';

const ACCOUNT = generateUserKeypair(() => new Uint8Array(32).fill(7));
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'patch-snooze-shown-'));
  const registry = Registry.load(dir);
  registry.bootstrapAccount({ keypair: ACCOUNT });
  registry.upsertSurface({
    surfaceId: 'srf-t',
    surfaceKind: 'terminal',
    label: 'cli',
    issuedAt: 1,
  });
  registry.registerPushToken({
    surfaceId: 'srf-phone',
    accountId: ACCOUNT.publicKey,
    token: 'fcm-phone-token',
    registeredAt: 1,
  });
  const jwt = await mintSurfaceCredential({
    userPrivateKey: ACCOUNT.privateKey,
    surfaceId: 'srf-t',
    surfaceKind: 'terminal',
    label: 'cli',
  });
  const link = new InProcessHostLink();
  const sent: unknown[] = [];
  const pushBackend: PushBackend = {
    send: async (tokens, payload) => {
      sent.push(payload);
      return { delivered: tokens.length, failed: [], permanentlyRejected: [] };
    },
  };
  const built = await buildAll({ logger: false, registry, hostLink: link, pushBackend });
  const auth = { authorization: `Bearer ${jwt}` };
  return { built, link, sent, auth };
}

const spawned = (chatId: string): WireEvent =>
  ({ type: 'chat.spawned', chatId, hostId: 'd1', folder: '/p', seq: 1, ts: 0 }) as WireEvent;

const state = (chatId: string, over: Record<string, unknown>): WireEvent =>
  ({
    type: 'chat.state',
    chatId,
    hostId: 'd1',
    activity: 'idle',
    permissionMode: 'auto',
    folder: '/p',
    lastUpdated: 0,
    seq: 2,
    ts: 0,
    name: 'nightly build',
    turnOrigin: 'user',
    ...over,
  }) as WireEvent;

/** What the host sends for a state change: its status facts first, then the state frame that carries `snoozeShown`. */
const hostFacts = createHostFacts('d1');
const emitState = async (link: InProcessHostLink, event: WireEvent): Promise<void> => {
  for (const frame of hostFacts(event)) await link.emit(frame);
};

const permission = (chatId: string): WireEvent =>
  ({
    type: 'chat.permission_request',
    chatId,
    requestId: `req-${chatId}`,
    request: { args: {}, tool: 'Bash', description: 'Run: git push' },
    seq: 3,
    ts: 0,
  }) as WireEvent;

const ids = (res: { json(): { chats: Array<{ chatId: string }> } }): string[] =>
  res.json().chats.map((c) => c.chatId);

describe('a snoozed chat that needs the user', () => {
  it('notifies on the permission edge, is listed as active while it waits, and is silent and snoozed again after', async () => {
    const { built, link, sent, auth } = await harness();
    try {
      const until = Date.now() + 3_600_000;
      await link.emit(spawned('c1'));
      await emitState(
        link,
        state('c1', { activity: 'running', snoozedUntil: until, snoozeShown: false }),
      );
      // The host's order: the request, then the state frame that carries the edge and `snoozeShown` together.
      await link.emit(permission('c1'));
      await emitState(
        link,
        state('c1', { activity: 'awaiting-permission', snoozedUntil: until, snoozeShown: true }),
      );
      await settle();
      expect(sent).toHaveLength(1);

      const active = await built.app.inject({ method: 'GET', url: '/api/chats', headers: auth });
      expect(ids(active)).toContain('c1');
      const snoozed = await built.app.inject({
        method: 'GET',
        url: '/api/chats?snoozed=only',
        headers: auth,
      });
      expect(ids(snoozed)).not.toContain('c1');
      const counts = await built.app.inject({
        method: 'GET',
        url: '/api/chats/counts',
        headers: auth,
      });
      expect(counts.json().snoozed).toBe(0);

      await emitState(
        link,
        state('c1', { activity: 'running', snoozedUntil: until, snoozeShown: false }),
      );
      await emitState(
        link,
        state('c1', {
          activity: 'idle',
          turnSummary: 'done',
          snoozedUntil: until,
          snoozeShown: false,
        }),
      );
      await settle();
      expect(sent).toHaveLength(1);
      const after = await built.app.inject({ method: 'GET', url: '/api/chats', headers: auth });
      expect(ids(after)).not.toContain('c1');
      const back = await built.app.inject({
        method: 'GET',
        url: '/api/chats?snoozed=only',
        headers: auth,
      });
      expect(ids(back)).toContain('c1');
      const counts2 = await built.app.inject({
        method: 'GET',
        url: '/api/chats/counts',
        headers: auth,
      });
      expect(counts2.json().snoozed).toBe(1);
    } finally {
      await built.app.close();
    }
  });

  it('carries snoozeShown on its row and in search, and a shown chat is not in the Snoozed section', async () => {
    const { built, link, auth } = await harness();
    try {
      const until = Date.now() + 3_600_000;
      await link.emit(spawned('c1'));
      await emitState(
        link,
        state('c1', { activity: 'idle', snoozedUntil: until, snoozeShown: true }),
      );
      const row = await built.app.inject({ method: 'GET', url: '/api/chats/c1', headers: auth });
      expect(row.json().snoozeShown).toBe(true);
      const hits = await built.app.inject({
        method: 'GET',
        url: '/api/chats/search?q=nightly',
        headers: auth,
      });
      const hit = hits.json().hits.find((h: { chatId: string }) => h.chatId === 'c1');
      expect(hit).toMatchObject({ snoozeShown: true });
      expect(hit.section).not.toBe('snoozed');
    } finally {
      await built.app.close();
    }
  });

  it('an old host that never sends snoozeShown leaves the chat snoozed, and its ask is still pushed', async () => {
    const { built, link, sent } = await harness();
    try {
      await link.emit(spawned('c1'));
      await emitState(
        link,
        state('c1', { activity: 'running', snoozedUntil: Date.now() + 3_600_000 }),
      );
      await link.emit(permission('c1'));
      await emitState(
        link,
        state('c1', { activity: 'awaiting-permission', snoozedUntil: Date.now() + 3_600_000 }),
      );
      await settle();
      expect(sent).toHaveLength(1);
    } finally {
      await built.app.close();
    }
  });
});
