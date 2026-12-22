// Decision cards (spec/09 § `patch_decide`): posted through the control route, persisted per chat,
// carried on chat.state, settled by the user. An answer becomes a user turn; a dismissal or a bare
// acknowledgement sends the agent nothing and leaves a notice line.

import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { offerSwitch } from '../src/control/decisions.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';
import { testControlDeps } from './helpers/controlDeps.js';

const AUTH = { authorization: 'Bearer local-secret' };
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function setup(over: { agentsCanCall?: () => boolean } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'patch-decide-'));
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'patch-decide-f-')));
  const events: WireEvent[] = [];
  const wire: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: pino({ level: 'silent' }),
    now: () => 1_700_000_000_000,
  });
  const chatId = await daemon.spawner.spawn({ folder });
  const published: string[] = [];
  const app = await buildControl(
    testControlDeps({
      localKey: 'local-secret',
      daemon,
      emitWire: (e: WireEvent) => wire.push(e),
      ...over,
      publishArtifact: async (req: { chatId: string; artifactId: string; path: string }) => {
        published.push(req.path);
        return { url: `/api/chats/${req.chatId}/artifact/${req.artifactId}` };
      },
    }),
  );
  const post = (cards: unknown[]) =>
    app.inject({
      method: 'POST',
      url: '/internal/decide',
      headers: AUTH,
      payload: { callerChatId: chatId, cards },
    });
  return { app, daemon, chatId, folder, events, wire, published, post, home };
}

describe('patch_decide', () => {
  it('posts cards, publishes images, pushes once and carries the open cards on chat.state', async () => {
    const t = await setup();
    try {
      writeFileSync(join(t.folder, 'a.png'), PNG_1X1);
      const res = await t.post([
        { kind: 'choice', title: 'Which layout?', options: ['Nested', 'Flat'], images: ['a.png'] },
        { kind: 'yesno', title: 'Merge it?', labels: ['Approve', 'Reject'] },
      ]);
      expect(res.statusCode).toBe(200);
      const { ids } = res.json() as { ids: string[] };
      expect(ids).toHaveLength(2);
      expect(t.published).toEqual(['a.png']);

      const view = t.daemon.stateEvent.build(t.chatId)!;
      expect(view.decisions?.map((d) => d.title)).toEqual(['Which layout?', 'Merge it?']);
      expect(view.decisions?.[0]?.images?.[0]?.url).toMatch(/^\/api\/chats\/.+\/artifact\//);
      expect(view.decisions?.[0]).not.toHaveProperty('status');

      const pushes = t.wire.filter((e) => e.type === 'notify');
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toMatchObject({
        kind: 'ask',
        message: expect.stringContaining('Which layout? and 1 more'),
      });
      // Open cards hold the chat as needing the user.
      expect(t.daemon.stateEvent.needsUser(t.chatId)).toBe(true);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('refuses the whole call for a bad card or image, posting nothing', async () => {
    const t = await setup();
    try {
      writeFileSync(join(t.folder, 'notes.txt'), 'hi');
      expect((await t.post([{ kind: 'yesno', title: 'x', options: ['a', 'b'] }])).statusCode).toBe(
        400,
      );
      const bad = await t.post([
        { kind: 'text', title: 'ok' },
        { kind: 'text', title: 'pic', images: ['notes.txt'] },
      ]);
      expect(bad.statusCode).toBe(400);
      expect(
        (await t.post([{ kind: 'text', title: 'pic', images: ['missing.png'] }])).statusCode,
      ).toBe(400);
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
      expect(
        (await t.post([{ kind: 'text', title: 'r', refs: [{ label: 'x', path: '../etc' }] }]))
          .statusCode,
      ).toBe(400);
      expect(
        (await t.post([{ kind: 'text', title: 'r', refs: [{ label: 'x', path: 'gone.md' }] }]))
          .statusCode,
      ).toBe(400);
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
      expect(t.wire.filter((e) => e.type === 'notify')).toHaveLength(0);
      expect(
        (await t.post([{ kind: 'text', title: 'r', refs: [{ label: 'x', path: 'notes.txt' }] }]))
          .statusCode,
      ).toBe(200);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('persists the cards in meta.json, which a restarted host loads them from', async () => {
    const t = await setup();
    try {
      await t.post([{ kind: 'text', title: 'Name it?' }]);
      const meta = createMetaStore(t.home).read(t.chatId);
      expect(meta?.decisions?.map((d) => [d.title, d.status])).toEqual([['Name it?', 'open']]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});

describe('settling a decision', () => {
  it('an answer becomes a user turn restating the card, with the edited draft and note', async () => {
    const t = await setup();
    try {
      const { ids } = (
        await t.post([
          {
            kind: 'yesno',
            title: 'Send this to Mum?',
            labels: ['Send', "Don't send"],
            draft: { label: 'WhatsApp to Mum', text: 'Hi Mum' },
          },
        ])
      ).json() as { ids: string[] };
      const send = vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      await t.daemon.decisions.settle(t.chatId, ids[0]!, {
        action: 'answer',
        picks: ['Send'],
        draft: 'Hi Mum x',
        note: 'drop the fan question',
      });
      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: t.chatId,
          fromUser: true,
          message:
            '[Decision] Send this to Mum?\nDraft (edited) - WhatsApp to Mum:\nHi Mum x\nAnswer: Send\nNote: drop the fan question',
        }),
      );
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
      expect(t.daemon.stateEvent.needsUser(t.chatId)).toBe(false);
      expect(t.daemon.decisions.list(t.chatId)[0]).toMatchObject({ status: 'answered' });
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('a dismissal and a bare acknowledgement send nothing and leave a notice line', async () => {
    const t = await setup();
    try {
      const { ids } = (
        await t.post([
          { kind: 'yesno', title: 'Send to Dad?' },
          { kind: 'answer', title: 'Watcher emails are live' },
        ])
      ).json() as { ids: string[] };
      const send = vi.spyOn(t.daemon.intake, 'sendInput');
      await t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'dismiss' });
      await t.daemon.decisions.settle(t.chatId, ids[1]!, { action: 'answer' });
      expect(send).not.toHaveBeenCalled();
      const notices = t.events
        .filter((e): e is Extract<WireEvent, { type: 'chat.message' }> => e.type === 'chat.message')
        .map((e) => e.content);
      expect(notices).toEqual(
        expect.arrayContaining([
          'Dismissed: Send to Dad?',
          'Acknowledged: Watcher emails are live',
        ]),
      );
      expect(t.daemon.decisions.list(t.chatId).map((d) => d.status)).toEqual([
        'acknowledged',
        'dismissed',
      ]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('puts the card back up when the answer turn cannot be queued', async () => {
    const t = await setup();
    try {
      const { ids } = (await t.post([{ kind: 'text', title: 'Name?' }])).json() as {
        ids: string[];
      };
      vi.spyOn(t.daemon.intake, 'sendInput').mockRejectedValue(new Error('queue failed'));
      await expect(
        t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'answer', text: 'Bob' }),
      ).rejects.toThrow(/queue failed/);
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions?.map((d) => d.id)).toEqual(ids);
      expect(t.daemon.decisions.list(t.chatId)[0]).toMatchObject({ status: 'open' });
      expect(t.daemon.decisions.list(t.chatId)[0]).not.toHaveProperty('answer');
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('refuses an answer that does not fit, and a card already settled', async () => {
    const t = await setup();
    try {
      const { ids } = (
        await t.post([{ kind: 'choice', title: 'Pick', options: ['A', 'B'] }])
      ).json() as { ids: string[] };
      await expect(
        t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'answer', picks: ['A', 'B'] }),
      ).rejects.toThrow(/pick one/);
      await expect(
        t.daemon.decisions.settle(t.chatId, ids[0]!, {
          action: 'answer',
          picks: ['A'],
          draft: 'x',
        }),
      ).rejects.toThrow(/no draft/);
      vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      await t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'answer', picks: ['A'] });
      await expect(
        t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'dismiss' }),
      ).rejects.toThrow(/already answered/);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('the agent lists and withdraws its cards', async () => {
    const t = await setup();
    try {
      const { ids } = (await t.post([{ kind: 'text', title: 'Name?' }])).json() as {
        ids: string[];
      };
      const res = await t.app.inject({
        method: 'POST',
        url: '/internal/decisions',
        headers: AUTH,
        payload: { callerChatId: t.chatId, withdraw: [ids[0], 'nope'] },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { decisions: { status: string }[]; notOpen: string[] };
      expect(body.decisions[0]).toMatchObject({ status: 'withdrawn', title: 'Name?' });
      expect(body.notOpen).toEqual(['nope']);
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });
});

describe('offering a feature that is off (spec/09 § Offering a feature that is off)', () => {
  const offer = (t: Awaited<ReturnType<typeof setup>>) =>
    t.app.inject({
      method: 'POST',
      url: '/internal/offer_feature',
      headers: AUTH,
      payload: {
        callerChatId: t.chatId,
        feature: 'agentCalls',
        reason: 'To tell you when the build is done',
      },
    });

  it('posts a Turn on / Not now card that carries the feature, and Turn on switches it on before the agent hears', async () => {
    const t = await setup({ agentsCanCall: () => false });
    try {
      const res = await offer(t);
      expect(res.statusCode).toBe(200);
      const { id } = res.json() as { id: string };
      const card = t.daemon.stateEvent.build(t.chatId)!.decisions![0]!;
      expect(card).toMatchObject({
        id,
        kind: 'yesno',
        title: 'Let agents call you?',
        labels: ['Turn on', 'Not now'],
        offer: 'agentCalls',
      });
      const order: string[] = [];
      const switchOn = vi.fn(async () => {
        order.push('switch');
      });
      t.daemon.decisions.setOfferSwitch(switchOn);
      vi.spyOn(t.daemon.intake, 'sendInput').mockImplementation(async () => {
        order.push('turn');
        return undefined as never;
      });
      await t.daemon.decisions.settle(t.chatId, id, { action: 'answer', picks: ['Turn on'] });
      expect(switchOn).toHaveBeenCalledWith('agentCalls');
      expect(order).toEqual(['switch', 'turn']);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('Not now switches nothing on', async () => {
    const t = await setup({ agentsCanCall: () => false });
    try {
      const { id } = (await offer(t)).json() as { id: string };
      const switchOn = vi.fn(async () => undefined);
      t.daemon.decisions.setOfferSwitch(switchOn);
      vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      await t.daemon.decisions.settle(t.chatId, id, { action: 'answer', picks: ['Not now'] });
      expect(switchOn).not.toHaveBeenCalled();
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('a feature already on posts no card and says so', async () => {
    const t = await setup({ agentsCanCall: () => true });
    try {
      expect((await offer(t)).json()).toEqual({ ok: true, alreadyOn: true });
      expect(t.daemon.stateEvent.build(t.chatId)!.decisions).toEqual([]);
    } finally {
      await t.app.close();
      t.daemon.shutdown();
    }
  });

  it('the switch writes the account setting on the server, and a refusal is an error, not silence', async () => {
    const serverApi = vi.fn(async () => ({ status: 200, body: {} }));
    await offerSwitch(serverApi as never)('agentCalls');
    expect(serverApi).toHaveBeenCalledWith({
      method: 'PATCH',
      path: '/api/settings/shared',
      body: { agentsCanCall: true },
    });
    const refused = vi.fn(async () => ({ status: 403, body: {} }));
    await expect(offerSwitch(refused as never)('agentCalls')).rejects.toThrow(
      /server answered 403/,
    );
  });
});
