import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { goalSetOf } from '../chat/goalSet.js';
import { goalGet, goalSet } from '@patch/wire/control';
import { callerChat } from './caller.js';
import { refuse, viaChat } from './errors.js';
import { open, type RouteKit } from './kit.js';

export interface GoalsDeps {
  daemon: Daemon;
}

export function registerGoals(app: FastifyInstance, kit: RouteKit, deps: GoalsDeps): void {
  const { daemon } = deps;

  kit.route(
    app,
    goalSet,
    open(async ({ body, req }) => {
      await viaChat(() => daemon.goals.set(callerChat(req), goalSetOf(body.goals)));
      return { ok: true };
    }),
  );

  // This chat's goals and the judge's marks.
  kit.route(
    app,
    goalGet,
    open(async ({ req }) => {
      const chatId = callerChat(req);
      const state = daemon.chatState.get(chatId);
      if (!state) throw refuse(404, 'chat_not_found', `no chat ${chatId}`);
      return { ok: true, goalSet: daemon.stateEvent.build(chatId)?.goalSet ?? null };
    }),
  );
}
