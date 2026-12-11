import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import {
  delegateList,
  delegateSend,
  delegateStart,
  delegateStop,
  goalAppeal,
  goalFinish,
  goalGet,
  goalSet,
} from './contract/index.js';
import { parse, refuse, viaChat } from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import type { RouteKit } from './kit.js';
import { spawnAccount } from './spawn.js';

export interface GoalsDeps extends Pick<CrossChatDeps, 'heldAccounts'> {
  daemon: Daemon;
}

export function registerGoals(app: FastifyInstance, kit: RouteKit, deps: GoalsDeps): void {
  const { daemon } = deps;
  const { limit } = kit;

  kit.route(app, goalSet, async ({ body: { chatId, goal, then, remindEvery, checkInEvery } }) => {
    await viaChat(() =>
      daemon.goals.setGoal(chatId, goal, {
        ...(then !== undefined ? { then } : {}),
        ...(remindEvery !== undefined ? { remindEvery } : {}),
        ...(checkInEvery !== undefined ? { checkInEvery } : {}),
      }),
    );
    return { ok: true, goal };
  });

  // The agent asks to end its goal as met/impossible; the goal judge must agree. A bare clear is not available here.
  kit.route(app, goalFinish, async ({ body: { chatId, verdict, reason } }) => {
    const out = await viaChat(() => daemon.goals.claimOutcome(chatId, verdict, reason));
    return { ok: out.accepted, ...out };
  });

  kit.route(app, goalAppeal, async ({ body: { chatId, verdict, argument, evidence } }) => {
    const out = await viaChat(() =>
      daemon.goals.appealRuling(chatId, { verdict, argument, evidence }),
    );
    return { ok: out.accepted, ...out };
  });

  // This chat's goal and live progress, or its most recently finished one.
  kit.route(app, goalGet, async ({ query }) => {
    const chatId = query.chatId;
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

  // A `wait: true` caller whose connection dies before the result arrives (the host or its
  // tool bridge restarted) will never read it: stop waiting, so the result is delivered into
  // the parent as a turn instead of into a dead socket.
  const abandonDelegateWaitOnClose = (reply: FastifyReply, id: string): void => {
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) daemon.delegates.abandonWait(id);
    });
  };

  // Creates a durable subagent chat under the caller.
  kit.route(app, delegateStart, async ({ body, reply }) => {
    const { chatId, prompt, title, model, folder, account, disallowedTools, wait, callId } = body;
    if (daemon.delegates.isDelegate(chatId)) {
      throw refuse(
        403,
        'forbidden',
        'An agent cannot start agents or chats; only a chat the user is in can.',
      );
    }
    limit(`delegate:${chatId}`);
    const preferredAccountId = spawnAccount(deps.heldAccounts, { account, model });
    const { id, label, result } = await viaChat(() =>
      daemon.delegates.create({
        parentChatId: chatId,
        prompt,
        ...(preferredAccountId !== undefined ? { preferredAccountId } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(folder !== undefined ? { folder } : {}),
        ...(disallowedTools !== undefined ? { disallowedTools } : {}),
        ...(wait ? { wait } : {}),
        ...(callId !== undefined ? { callId } : {}),
      }),
    );
    if (!result) return { id, label };
    abandonDelegateWaitOnClose(reply, id);
    return { id, label, ...(await viaChat(() => result)) };
  });

  // A follow-up to one of the caller's own subagents.
  kit.route(app, delegateSend, async ({ body: { chatId, id, message, wait }, reply }) => {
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

  // Every subagent the caller has created.
  kit.route(app, delegateList, async ({ query }) => {
    const input = parse(delegateList.query, query);
    const delegates = daemon.delegates.list(input.chatId);
    return { delegates };
  });

  // Stops one of the caller's own subagents.
  kit.route(app, delegateStop, async ({ body: input }) => {
    const stopped = await daemon.delegates.stop(input.chatId, input.id);
    return { ok: true, stopped };
  });
}
