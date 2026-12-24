import type { FastifyInstance } from 'fastify';
import { judgeRead, judgeSearch, judgeStatus } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { callerChat } from './caller.js';
import { refuse } from './errors.js';
import type { WebhooksClient } from '../webhooksRemote.js';
import type { RouteKit } from './kit.js';
import { callWebhooks } from './webhooks.js';

export interface JudgeDeps {
  daemon: Daemon;
  webhooks: WebhooksClient;
}

/** The routes a goal's judge chat calls. Each acts on the chat the caller judges, found from the caller, never from the request. */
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

  kit.route(app, judgeSearch, ({ body, req }) => {
    const judge = callerChat(req);
    return { ok: true, ...daemon.goals.reads.search(judge, judged(judge), body.query) };
  });

  kit.route(app, judgeRead, ({ body, req }) => {
    const judge = callerChat(req);
    return {
      ok: true,
      ...daemon.goals.reads.read(judge, judged(judge), body.fromSeq, body.limit),
    };
  });

  kit.route(app, judgeStatus, async ({ req }) => {
    const chatId = judged(callerChat(req));
    const restricted = daemon.permissionMode.restrictedNow(chatId);
    const held = (await callWebhooks(webhooks, 'subscriptions', chatId, {}, restricted)) as object;
    return { ok: true, ...daemon.goals.reads.status(chatId), ...held };
  });
}
