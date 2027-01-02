// A message that answers a decision card (spec/09 § `patch_decide`): `chat.input.answers`. The host checks it against
// the card by the rules every surface asks, writes the decision turn and settles the card in one step.

import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';
import type { ChatInputEvent, WireEvent } from '@patch/wire';
import { setup } from './helpers/decisionRig.js';
import { handleServerEvent } from './helpers/handleServerEvent.js';
import { sendOptionsToChatInput } from '../src/sendOptions.js';

type Rig = Awaited<ReturnType<typeof setup>>;

const ATTACHMENT = { id: 'a1', name: 'plan.png', mimeType: 'image/png', kind: 'image' as const };

/** Runs one `chat.input` through the host's frames; resolves with what the host said back. */
async function input(t: Rig, over: Partial<ChatInputEvent> & Pick<ChatInputEvent, 'localId'>) {
  const sent: WireEvent[] = [];
  await handleServerEvent(
    { type: 'chat.input', chatId: t.chatId, message: '', ...over } as WireEvent,
    t.daemon,
    (e) => sent.push(e),
    pino({ level: 'silent' }),
  );
  return sent;
}

async function card(t: Rig, c: unknown): Promise<string> {
  return ((await t.post([c])).json() as { ids: string[] }).ids[0]!;
}

const status = (t: Rig, id: string) => t.daemon.decisions.list(t.chatId).find((d) => d.id === id);

async function withRig(run: (t: Rig) => Promise<void>): Promise<void> {
  const t = await setup();
  try {
    await run(t);
  } finally {
    await t.app.close();
    t.daemon.shutdown();
  }
}

describe('a message that answers a card', () => {
  it('settles the card and writes the decision turn under its own id, with its files', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'choice', title: 'Pick', options: ['A', 'B'] });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const sent = await input(t, {
        localId: 'l1',
        message: 'because',
        attachments: [ATTACHMENT],
        answers: { decisionId: id, picks: ['A'] },
      });
      expect(sent).toEqual([]);
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: t.chatId,
          localId: 'l1',
          fromUser: true,
          answersCard: true,
          attachments: [ATTACHMENT],
          message: '[Decision] Pick\nOptions: A | B\nAnswer: A\nNote: because',
        }),
      );
      expect(status(t, id)).toMatchObject({ status: 'answered', answeredBy: 'l1' });
    });
  });

  it('takes a file alone as a note on a choice, and as the reply on an answer card', async () => {
    await withRig(async (t) => {
      const choice = await card(t, { kind: 'choice', title: 'Pick', options: ['A', 'B'] });
      const finding = await card(t, { kind: 'answer', title: 'Found it' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      await input(t, { localId: 'l1', attachments: [ATTACHMENT], answers: { decisionId: choice } });
      await input(t, {
        localId: 'l2',
        attachments: [ATTACHMENT],
        answers: { decisionId: finding },
      });
      expect(submit.mock.calls[0]![0].message).toContain('Answer: None of these');
      expect(submit.mock.calls[1]![0].message).toBe('[Answer] Found it\nReply: ');
      expect(status(t, finding)).toMatchObject({ status: 'answered' });
    });
  });

  it('refuses what does not fit, leaving the card open and naming the message', async () => {
    await withRig(async (t) => {
      const choice = await card(t, { kind: 'choice', title: 'Pick', options: ['A', 'B'] });
      const typed = await card(t, { kind: 'text', title: 'Name?' });
      const finding = await card(t, { kind: 'answer', title: 'Found it' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const refused = async (over: Partial<ChatInputEvent> & { localId: string }) => {
        const sent = await input(t, over);
        return sent.find((e) => e.type === 'chat.error') as
          | { rejectedLocalId?: string; error: { code: string } }
          | undefined;
      };
      for (const [localId, message, answers] of [
        ['n1', '', { decisionId: choice, picks: ['C'] }],
        ['n2', '', { decisionId: choice, picks: ['A', 'B'] }],
        ['n3', '', { decisionId: choice, picks: ['A'], draft: 'x' }],
        ['n4', '', { decisionId: typed }],
        ['n5', '', { decisionId: finding }],
        ['n6', 'x'.repeat(4001), { decisionId: typed }],
        ['n7', 'hi', { decisionId: 'gone' }],
      ] as const) {
        const err = await refused({ localId, message, answers: answers as never });
        expect(err?.rejectedLocalId, localId).toBe(localId);
      }
      expect(submit).not.toHaveBeenCalled();
      expect([choice, typed, finding].map((id) => status(t, id)?.status)).toEqual([
        'open',
        'open',
        'open',
      ]);
    });
  });

  it('takes a form with some questions blank, telling the agent which, and refuses one with none answered', async () => {
    await withRig(async (t) => {
      const id = await card(t, {
        kind: 'form',
        title: 'GP form',
        questions: [
          { kind: 'yesno', question: 'New problem?' },
          { kind: 'number', question: 'How bad?' },
          { kind: 'text', question: 'Anything else?' },
        ],
      });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const blank = await input(t, {
        localId: 'f1',
        answers: { decisionId: id, form: [[], [], []] },
      });
      expect(blank.find((e) => e.type === 'chat.error')).toMatchObject({ rejectedLocalId: 'f1' });
      expect(status(t, id)?.status).toBe('open');
      await input(t, {
        localId: 'f2',
        message: 'thanks',
        answers: { decisionId: id, form: [[], ['6'], []] },
      });
      expect(submit.mock.calls[0]![0].message).toBe(
        '[Decision] GP form\nAnswers:\nQ: New problem?\nA: Not answered\nQ: How bad?\nA: 6\nQ: Anything else?\nA: Not answered\nNote: thanks',
      );
      expect(status(t, id)).toMatchObject({ status: 'answered', answeredBy: 'f2' });
    });
  });

  it('is delivered again, as the same turn, when the same message is delivered twice, so the agent hears it', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'text', title: 'Name?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const body = { localId: 'l1', message: 'Bob', answers: { decisionId: id } };
      expect(await input(t, body)).toEqual([]);
      expect(await input(t, body)).toEqual([]);
      expect(submit).toHaveBeenCalledTimes(2);
      expect(submit.mock.calls[1]![0]).toMatchObject({
        localId: 'l1',
        message: submit.mock.calls[0]![0].message,
      });
      expect(status(t, id)).toMatchObject({ status: 'answered', answeredBy: 'l1' });
    });
  });

  it('is only acknowledged again when the turn it settled has no words for the agent', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'yesno', title: 'Go?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const redelivered = vi.spyOn(t.daemon.admission, 'redelivered');
      const body = { localId: 'l1', answers: { decisionId: id, picks: ['Yes'] } };
      await input(t, body);
      submit.mockClear();
      await input(t, { ...body, answers: { decisionId: id } });
      expect(submit).toHaveBeenCalledTimes(1);
      expect(redelivered).not.toHaveBeenCalled();
    });
  });

  it('puts the card back when the turn cannot be delivered again', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'text', title: 'Name?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const body = { localId: 'l1', message: 'Bob', answers: { decisionId: id } };
      await input(t, body);
      submit.mockRejectedValueOnce(new Error('queue failed'));
      expect(await input(t, body)).toMatchObject([{ type: 'chat.error', rejectedLocalId: 'l1' }]);
      expect(status(t, id)).toMatchObject({ status: 'open' });
    });
  });

  describe('handed back to the server’s queue', () => {
    const answered = async (t: Rig, cardInput: unknown, over: Partial<ChatInputEvent>) => {
      const id = await card(t, cardInput);
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const body = { localId: 'l1', message: 'because', answers: { decisionId: id }, ...over };
      await input(t, body);
      return { submit, event: { type: 'chat.input', chatId: t.chatId, ...body } as ChatInputEvent };
    };

    it.each([
      ['a card that settles', { kind: 'choice', title: 'Pick', options: ['A', 'B'] }],
      ['a note on a todo card, which stays open', { kind: 'todo', title: 'Do', items: ['x'] }],
    ])('is the message as it arrived, for %s', async (_what, cardInput) => {
      await withRig(async (t) => {
        const { submit, event } = await answered(t, cardInput, {});
        expect(sendOptionsToChatInput(submit.mock.calls[0]![0])).toEqual(event);
      });
    });

    it('settles a note on a todo card the same when it comes back, never wrapping the turn twice', async () => {
      await withRig(async (t) => {
        const { submit, event } = await answered(
          t,
          { kind: 'todo', title: 'Do', items: ['x'] },
          {},
        );
        await input(t, sendOptionsToChatInput(submit.mock.calls[0]![0]));
        expect(submit.mock.calls[1]![0].message).toBe(submit.mock.calls[0]![0].message);
        expect(submit.mock.calls[1]![0]).toMatchObject({
          localId: event.localId,
          answersCard: true,
        });
      });
    });
  });

  it('is refused for the second of two devices, which gets its words back', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'yesno', title: 'Go?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const answers = { decisionId: id, picks: ['Yes'] };
      await input(t, { localId: 'phone', answers });
      const sent = await input(t, { localId: 'laptop', message: 'also', answers });
      expect(sent).toMatchObject([
        { type: 'chat.error', rejectedLocalId: 'laptop', error: { code: 'sdk_error' } },
      ]);
      expect(submit).toHaveBeenCalledTimes(1);
    });
  });

  it('puts the card back and refuses the message when it cannot be queued', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'text', title: 'Name?' });
      vi.spyOn(t.daemon.admission, 'submitInput').mockRejectedValue(new Error('queue failed'));
      const sent = await input(t, { localId: 'l1', message: 'Bob', answers: { decisionId: id } });
      expect(sent).toMatchObject([{ type: 'chat.error', rejectedLocalId: 'l1' }]);
      expect(status(t, id)).toMatchObject({ status: 'open' });
    });
  });

  it('keeps a restricted card restricted', async () => {
    await withRig(async (t) => {
      vi.spyOn(t.daemon.permissionMode, 'restrictedNow').mockReturnValue(true);
      const id = await card(t, { kind: 'text', title: 'Name?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      await input(t, { localId: 'l1', message: 'Bob', answers: { decisionId: id } });
      expect(submit).toHaveBeenCalledWith(expect.objectContaining({ restricted: true }));
    });
  });

  it('is refused from anything that is not a person', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'text', title: 'Name?' });
      const submit = vi.spyOn(t.daemon.admission, 'submitInput').mockResolvedValue();
      const answers = { decisionId: id };
      for (const [localId, over] of [
        ['machine', { origin: 'machine' as const }],
        ['job', { source: { kind: 'job', jobId: 'j', name: 'n', runTs: 1 } as never }],
        ['app', { source: { kind: 'mcp-app', name: 'x' } as never }],
        ['trigger', { trigger: { kind: 'goal', reason: 'r' } as never }],
      ] as const) {
        const sent = await input(t, { localId, message: 'Bob', answers, ...over });
        expect(sent, localId).toMatchObject([{ type: 'chat.error', rejectedLocalId: localId }]);
      }
      expect(submit).not.toHaveBeenCalled();
      expect(status(t, id)).toMatchObject({ status: 'open' });
    });
  });

  it('settles the card before it writes the turn, so a surface never sees the turn with the card up', async () => {
    await withRig(async (t) => {
      const id = await card(t, { kind: 'text', title: 'Name?' });
      vi.spyOn(t.daemon.admission, 'submitInput').mockImplementation(async () => {
        t.events.push({ type: 'chat.message', marker: 'turn' } as never);
      });
      await input(t, { localId: 'l1', message: 'Bob', answers: { decisionId: id } });
      const at = (match: (e: WireEvent) => boolean) => t.events.findIndex(match);
      const turn = at((e) => (e as { marker?: string }).marker === 'turn');
      const settled = at(
        (e) => e.type === 'chat.state' && (e as { decisions?: unknown[] }).decisions?.length === 0,
      );
      expect(settled).toBeGreaterThanOrEqual(0);
      expect(settled).toBeLessThan(turn);
    });
  });

  it('is not an answer to a question the turn is parked on, though a plain message is', async () => {
    await withRig(async (t) => {
      const release = vi.spyOn(t.daemon.turnControl, 'releaseForMessage').mockReturnValue(1);
      const person = { chatId: t.chatId, message: 'x', localId: 'l', fromUser: true };
      expect(t.daemon.admission.answerQuestions(person)).toBe(1);
      release.mockClear();
      expect(t.daemon.admission.answerQuestions({ ...person, answersCard: true })).toBeUndefined();
      expect(release).not.toHaveBeenCalled();
    });
  });
});
