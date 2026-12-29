import type { FastifyInstance, FastifyReply } from 'fastify';
import { delegateList, delegateSend, delegateStart, delegateStop } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { callerChat } from './caller.js';
import { refuse, viaChat } from './errors.js';
import type { CrossChatDeps } from './crossChat.js';
import { asks, open, type RouteKit } from './kit.js';
import { spawnAccount } from './spawn.js';
import { onChat } from '../permission/uses.js';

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
  kit.route(
    app,
    delegateStart,
    asks(async ({ body, req, reply }) => {
      const chatId = callerChat(req);
      const { prompt, title, model, folder, account, disallowedTools, wait, callId } = body;
      limit(`delegate:${chatId}`);
      const preferredAccountId = spawnAccount(deps.heldAccounts, { account, model });
      const { uses, value, run } = await viaChat(() =>
        daemon.delegates.prepare({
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
      return {
        uses,
        value,
        run: async () => {
          const { id, label, result } = await viaChat(run);
          if (!result) return { id, label };
          abandonDelegateWaitOnClose(reply, id);
          return { id, label, ...(await viaChat(() => result)) };
        },
      };
    }),
  );

  // A follow-up to one of the caller's own subagents.
  kit.route(
    app,
    delegateSend,
    open(async ({ body: { id, message, wait }, req, reply }) => {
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
    }),
  );

  // Every subagent the caller has created.
  kit.route(
    app,
    delegateList,
    open(async ({ req }) => ({
      delegates: daemon.delegates.listAll(callerChat(req)),
    })),
  );

  // Stops one of the caller's own subagents.
  kit.route(
    app,
    delegateStop,
    asks(({ body: { id }, req }) => {
      const chatId = callerChat(req);
      const isOwn = daemon.delegates.parentOf(id) === chatId;
      return {
        uses: isOwn ? onChat(req, id, daemon, { action: 'chat.stop', subject: { chat: id } }) : [],
        value: { id },
        run: async () => ({ ok: true, stopped: await daemon.delegates.stop(chatId, id) }),
      };
    }),
  );
}
