import type { FastifyInstance } from 'fastify';
import type { Daemon } from '../chatRunner.js';
import { goalSetOf } from '../chat/goalSet.js';
import { goalGet, goalSet } from '@patch/wire/control';
import { refuse, viaChat } from './errors.js';
import type { RouteKit } from './kit.js';

export interface GoalsDeps {
  daemon: Daemon;
}

export function registerGoals(app: FastifyInstance, kit: RouteKit, deps: GoalsDeps): void {
  const { daemon } = deps;

  kit.route(app, goalSet, async ({ body }) => {
    await viaChat(() => daemon.goals.set(body.chatId, goalSetOf(body.goals)));
    return { ok: true };
  });

  // This chat's goals and the judge's marks.
  kit.route(app, goalGet, async ({ query }) => {
    const chatId = query.chatId;
    if (chatId === undefined || chatId.length === 0) {
      throw refuse(400, 'invalid_input', 'chatId is required');
    }
    const state = daemon.chatState.get(chatId);
    if (!state) throw refuse(404, 'chat_not_found', `no chat ${chatId}`);
    return { ok: true, goalSet: daemon.stateEvent.build(chatId)?.goalSet ?? null };
  });
}
