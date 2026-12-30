// Decision cards (spec/09 § `patch_decide`): posted through the control route, persisted per chat,
// carried on chat.state, settled by the user. An answer becomes a user turn; a dismissal or a bare
// acknowledgement sends the agent nothing and leaves a notice line.

import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WireEvent } from '@patch/wire';
import { createMetaStore } from '../src/meta.js';

import { PNG_1X1, setup } from './helpers/decisionRig.js';
import { chatAuth } from './helpers/controlDeps.js';
import { handleServerEvent } from './helpers/handleServerEvent.js';
import pino from 'pino';

describe('patch_decide', () => {
  it('posts cards, publishes images and carries the open cards on chat.state', async () => {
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

      // The server pushes from the chat's status, so the host sends no notification of its own.
      expect(t.wire.filter((e) => e.type === 'notify')).toHaveLength(0);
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

  it('an answer another chat’s agent gave for the person is that chat’s message, not the person’s', async () => {
    const t = await setup();
    try {
      const { ids } = (await t.post([{ kind: 'yesno', title: 'Go?' }])).json() as { ids: string[] };
      const send = vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      const from = { chatId: 'helper', title: 'Helper' };
      await t.daemon.decisions.settle(
        t.chatId,
        ids[0]!,
        { action: 'answer', picks: ['Yes'] },
        { from },
      );
      const sent = send.mock.calls[0]![0];
      expect(sent).toMatchObject({ from, origin: 'machine', fromAgent: true });
      expect(sent.fromUser).toBeUndefined();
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

  it('an answer arriving for a card already settled is ignored, not sent back as a chat error', async () => {
    const t = await setup();
    try {
      const { ids } = (await t.post([{ kind: 'yesno', title: 'Go?' }])).json() as {
        ids: string[];
      };
      vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      await t.daemon.decisions.settle(t.chatId, ids[0]!, { action: 'dismiss' });
      const sent: WireEvent[] = [];
      await handleServerEvent(
        {
          type: 'chat.decision_request',
          chatId: t.chatId,
          decisionId: ids[0]!,
          action: 'answer',
          picks: ['Yes'],
        },
        t.daemon,
        (e) => sent.push(e),
        pino({ level: 'silent' }),
      );
      expect(sent).toEqual([]);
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
        headers: chatAuth(t.chatId),
        payload: { withdraw: [ids[0], 'nope'] },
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
      headers: chatAuth(t.chatId),
      payload: {
        feature: 'agentCalls',
        reason: 'To tell you when the build is done',
      },
    });

  it('posts a Turn on / Not now card that carries the feature, and Turn on reaches the agent as any answer does', async () => {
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
      const sent = vi.spyOn(t.daemon.intake, 'sendInput').mockResolvedValue(undefined as never);
      await t.daemon.decisions.settle(t.chatId, id, { action: 'answer', picks: ['Turn on'] });
      expect(sent).toHaveBeenCalledTimes(1);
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
});
