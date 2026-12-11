import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ReminderEvery } from '@patch/wire';
import { resolveAccountRef } from '../accountsClient.js';
import type { Daemon } from '../chatRunner.js';
import { chatFailure, parse, refuse } from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import type { RouteKit } from './kit.js';

export interface GoalsDeps extends Pick<CrossChatDeps, 'heldAccounts'> {
  daemon: Daemon;
}

// patch_goal_set / patch_goal_clear (spec/04 § Goals, spec/06 § Tools). The
// MCP child bakes `chatId` from PATCH_CHAT_ID, same as wake/watch — a tool
// call only ever sets its OWN chat's goal. `goal: null` clears it, mirroring
// `/goal`'s own bare-command-clears convention.
const GoalSetBody = z
  .object({
    chatId: z.string().min(1),
    goal: z.string().min(1).nullable(),
    then: z.array(z.string().min(1)).max(50).optional(),
    remindEvery: ReminderEvery.nullable().optional(),
    checkInEvery: ReminderEvery.nullable().optional(),
  })
  .strict();

// patch_goal_clear: the agent's claim for the goal judge to test, never a bare clear.
const GoalFinishBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'impossible']),
    reason: z.string().min(1),
  })
  .strict();

// patch_goal_appeal: the agent disputes the latest goal ruling; the judge checks the evidence and answers.
const GoalAppealBody = z
  .object({
    chatId: z.string().min(1),
    verdict: z.enum(['met', 'blocked', 'waiting', 'impossible']),
    argument: z.string().min(1),
    evidence: z
      .array(
        z
          .object({
            kind: z.enum(['skill_step', 'user_message', 'file', 'tool_result']),
            where: z.string().min(1),
            quote: z.string().min(1).optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

// patch_delegate. `chatId` (baked from PATCH_CHAT_ID, same as watch/wake) is
// the parent — the delegate is always created under the chat that asked.
const DelegateStartBody = z
  .object({
    chatId: z.string().min(1),
    prompt: z.string().min(1),
    title: z.string().min(1).max(60).optional(),
    model: z.string().min(1).optional(),
    folder: z.string().min(1).optional(),
    account: z.string().min(1).optional(),
    disallowedTools: z.array(z.string().min(1)).optional(),
    wait: z.boolean().optional(),
    callId: z.string().min(1).optional(),
  })
  .strict();

const DelegateSendBody = z
  .object({
    chatId: z.string().min(1),
    id: z.string().min(1),
    message: z.string().min(1),
    wait: z.boolean().optional(),
  })
  .strict();

const DelegateListQuery = z.object({ chatId: z.string().min(1) }).strict();

const DelegateStopBody = z.object({ chatId: z.string().min(1), id: z.string().min(1) }).strict();

export function registerGoals(app: FastifyInstance, kit: RouteKit, deps: GoalsDeps): void {
  const { daemon } = deps;
  const { logged, limit } = kit;
  // patch_goal_set / patch_goal_clear — set (or clear, with `goal: null`)
  // this chat's goal (spec/04 § Goals, spec/06 § Tools).
  app.post('/internal/goal', async (req) => {
    const { chatId, goal, then, remindEvery, checkInEvery } = parse(GoalSetBody, req.body);
    return logged({ tool: 'patch_goal_set', callerChatId: chatId }, async () => {
      try {
        await daemon.goals.setGoal(chatId, goal, {
          ...(then !== undefined ? { then } : {}),
          ...(remindEvery !== undefined ? { remindEvery } : {}),
          ...(checkInEvery !== undefined ? { checkInEvery } : {}),
        });
      } catch (err) {
        throw chatFailure(err);
      }
      return { ok: true, goal };
    });
  });

  // patch_goal_clear — the agent asks to end its goal as met/impossible; the
  // goal judge must agree (spec/04 § Goals). A bare clear is not available here.
  app.post('/internal/goal/finish', async (req) => {
    const { chatId, verdict, reason } = parse(GoalFinishBody, req.body);
    return logged({ tool: 'patch_goal_clear', callerChatId: chatId }, async () => {
      try {
        const out = await daemon.goals.claimOutcome(chatId, verdict, reason);
        return { ok: out.accepted, ...out };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_goal_appeal — the agent disputes the latest ruling on its goal; the
  // judge checks the evidence itself and accepts or rejects with a reason.
  app.post('/internal/goal/appeal', async (req) => {
    const { chatId, verdict, argument, evidence } = parse(GoalAppealBody, req.body);
    return logged({ tool: 'patch_goal_appeal', callerChatId: chatId }, async () => {
      try {
        const out = await daemon.goals.appealRuling(chatId, { verdict, argument, evidence });
        return { ok: out.accepted, ...out };
      } catch (err) {
        throw chatFailure(err);
      }
    });
  });

  // patch_goal_get — read this chat's goal + live progress, or its most
  // recently finished one (spec/04 § Goals, spec/06 § Tools).
  app.get<{ Querystring: { chatId?: string } }>('/internal/goal', async (req) => {
    const chatId = req.query.chatId;
    if (chatId === undefined || chatId.length === 0) {
      throw refuse(400, 'invalid_input', 'chatId is required');
    }
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `no chat ${chatId}`);
    return {
      ok: true,
      goal: state.goal,
      goalQueue: state.goalQueue,
      goalReminderEvery: state.goalReminderEvery,
      goalCheckInEvery: state.goalCheckInEvery,
      goalProgress: state.goalProgress,
      lastGoal: state.lastGoal,
    };
  });

  // A caller blocked on a subagent (`wait: true`) whose connection dies before
  // the result arrives (the host or its tool bridge restarted under it) will
  // never read the answer. Stop waiting for it, so the result is delivered into
  // the parent as a turn instead of being resolved into a dead socket.
  const abandonDelegateWaitOnClose = (reply: FastifyReply, id: string): void => {
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) daemon.delegates.abandonWait(id);
    });
  };

  // patch_delegate — create a durable subagent chat under the caller.
  app.post('/internal/delegate', async (req, reply) => {
    const { chatId, prompt, title, model, folder, account, disallowedTools, wait, callId } = parse(
      DelegateStartBody,
      req.body,
    );
    if (daemon.delegates.isDelegate(chatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    const { id, label, result } = await logged(
      { tool: 'patch_delegate', callerChatId: chatId },
      async (entry) => {
        limit(`delegate:${chatId}`);
        let preferredAccountId: string | undefined;
        if (account !== undefined) {
          try {
            preferredAccountId = resolveAccountRef(account, deps.heldAccounts(model));
          } catch (err) {
            throw refuse(400, 'account_not_found', err);
          }
        }
        try {
          const created = await daemon.delegates.create({
            parentChatId: chatId,
            prompt,
            ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(model !== undefined ? { model } : {}),
            ...(folder !== undefined ? { folder } : {}),
            ...(disallowedTools !== undefined ? { disallowedTools } : {}),
            ...(wait ? { wait } : {}),
            ...(callId !== undefined ? { callId } : {}),
          });
          entry.targetChatId = created.id;
          return created;
        } catch (err) {
          throw chatFailure(err);
        }
      },
    );
    if (!result) return { id, label };
    abandonDelegateWaitOnClose(reply, id);
    try {
      return { id, label, ...(await result) };
    } catch (err) {
      throw chatFailure(err);
    }
  });

  // patch_delegate_send — follow-up to one of the caller's own subagents.
  app.post('/internal/delegate/send', async (req, reply) => {
    const input = parse(DelegateSendBody, req.body);
    const { chatId, id, message, wait } = input;
    try {
      const { result } = await daemon.delegates.send({
        parentChatId: chatId,
        id,
        message,
        ...(wait ? { wait } : {}),
      });
      if (result) {
        abandonDelegateWaitOnClose(reply, id);
        return { id, ...(await result) };
      }
      return { id };
    } catch (err) {
      throw refuse(400, 'invalid_input', err);
    }
  });

  // patch_delegate_list — every subagent the caller has created.
  app.get<{ Querystring: { chatId?: string } }>('/internal/delegate', async (req) => {
    const input = parse(DelegateListQuery, req.query);
    const delegates = daemon.delegates.list(input.chatId);
    return { delegates };
  });

  // patch_delegate_stop — stop one of the caller's own subagents.
  app.post('/internal/delegate/stop', async (req) => {
    const input = parse(DelegateStopBody, req.body);
    const stopped = await daemon.delegates.stop(input.chatId, input.id);
    return { ok: true, stopped };
  });
}
