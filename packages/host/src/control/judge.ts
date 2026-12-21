import type { FastifyInstance } from 'fastify';
import { judgeRead, judgeSearch, judgeStatus } from '@patch/wire/control';
import type { Daemon } from '../chatRunner.js';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface JudgeDeps {
  daemon: Daemon;
}

/** The routes a goal's judge chat calls. Each acts on the chat the caller judges, found from the caller, never from the request. */
export function registerJudge(app: FastifyInstance, kit: RouteKit, deps: JudgeDeps): void {
  const { daemon } = deps;

  const judged = (judgeChatId: string): string => {
    const state = daemon.chatState.get(judgeChatId);
    const parent = daemon.delegates.parentOf(judgeChatId);
    if (state?.subagent?.judge === undefined || parent === undefined) {
      throw refuse(403, 'forbidden', 'only a goal judge uses this');
    }
    return parent;
  };

  kit.route(app, judgeSearch, ({ body }) => ({
    ok: true,
    ...daemon.goals.reads.search(body.chatId, judged(body.chatId), body.query),
  }));

  kit.route(app, judgeRead, ({ body }) => ({
    ok: true,
    ...daemon.goals.reads.read(body.chatId, judged(body.chatId), body.fromSeq, body.limit),
  }));

  kit.route(app, judgeStatus, ({ query }) => ({
    ok: true,
    ...daemon.goals.reads.status(judged(query.chatId)),
  }));
}
