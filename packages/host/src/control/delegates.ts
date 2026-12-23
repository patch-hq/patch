import type { FastifyInstance, FastifyReply } from 'fastify';
import { delegateList, delegateSend, delegateStart, delegateStop } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { callerChat } from './caller.js';
import { refuse, viaChat } from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import type { RouteKit } from './kit.js';
import { spawnAccount } from './spawn.js';

export interface DelegatesDeps extends Pick<CrossChatDeps, 'heldAccounts'> {
  daemon: Daemon;
}

export function registerDelegates(app: FastifyInstance, kit: RouteKit, deps: DelegatesDeps): void {
  const { daemon } = deps;
  const { limit } = kit;

  // A `wait: true` caller whose connection dies before the result arrives (the host or its
  // tool bridge restarted) will never read it: stop waiting, so the result is delivered into
  // the parent as a turn instead of into a dead socket.
  const abandonDelegateWaitOnClose = (reply: FastifyReply, id: string): void => {
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) daemon.delegates.abandonWait(id);
    });
  };

  // Creates a durable subagent chat under the caller.
  kit.route(app, delegateStart, async ({ body, req, reply }) => {
    const chatId = callerChat(req);
    const { prompt, title, model, folder, account, disallowedTools, wait, callId } = body;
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
  kit.route(app, delegateSend, async ({ body: { id, message, wait }, req, reply }) => {
    try {
      const { result } = await daemon.delegates.send({
        parentChatId: callerChat(req),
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
  kit.route(app, delegateList, async ({ req }) => ({
    delegates: daemon.delegates.listAll(callerChat(req)),
  }));

  // Stops one of the caller's own subagents.
  kit.route(app, delegateStop, async ({ body: input, req }) => {
    const stopped = await daemon.delegates.stop(callerChat(req), input.id);
    return { ok: true, stopped };
  });
}
