import type { FastifyInstance } from 'fastify';
import { judgeStatus } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { callerChat } from './caller.js';
import { refuse } from './errors.js';
import type { WebhooksClient } from '../webhooksRemote.js';
import { open, type RouteKit } from './kit.js';
import { callWebhooks } from './webhooks.js';

export interface JudgeDeps {
  daemon: Daemon;
  webhooks: WebhooksClient;
}

/** The route only a goal's judge chat calls. It acts on the chat the caller judges, found from the caller, never from the request. */
export function registerJudge(app: FastifyInstance, kit: RouteKit, deps: JudgeDeps): void {
  const { daemon, webhooks } = deps;

  const judged = (judgeChatId: string): string => {
    const state = daemon.chatState.get(judgeChatId);
    const parent = daemon.delegates.parentOf(judgeChatId);
    if (state?.subagent?.judge === undefined || parent === undefined) {
      throw refuse(403, 'forbidden', 'only a goal judge uses this');
    }
    return parent;
  };

  kit.route(
    app,
    judgeStatus,
    open(async ({ req }) => {
      const chatId = judged(callerChat(req));
      const asking = daemon.permissionMode.restrictedNow(chatId)
        ? { restricted: true as const }
        : {};
      const held = (await callWebhooks(webhooks, 'subscriptions', chatId, {}, asking)) as object;
      return { ok: true, chatId, ...daemon.goals.reads.status(chatId), ...held };
    }),
  );
}
