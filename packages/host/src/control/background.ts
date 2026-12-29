import type { FastifyInstance } from 'fastify';
import { spokenTime } from '@patch/wire';
import type { TimerRequest } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { Daemon } from '../chatRunner.js';
import {
  timers,
  wake,
  wakeCancel,
  wakeStatus,
  watch,
  watchList,
  watchOutput,
  watchStop,
} from '@patch/wire/control';
import { callerChat } from './caller.js';
import { refuse, viaChat } from './errors.js';
import { asks, open, switchedOn, type RouteKit } from './kit.js';

export interface BackgroundDeps {
  daemon: Daemon;
  /** The server-held timer store, the same one the voice reaches. Resolves with the sentence to return; rejects with a refusal. */
  timers: (req: TimerRequest) => Promise<string>;
}

const spoken = (at: number): string => spokenTime(at, Date.now(), accountTimeZone());

function wakeSummary(rec: {
  fireAt: number;
  every?: number | undefined;
  notAfter?: number | undefined;
  message: string;
}) {
  return {
    fireAt: rec.fireAt,
    fireAtSpoken: spoken(rec.fireAt),
    ...(rec.every !== undefined ? { everyMs: rec.every } : {}),
    ...(rec.notAfter !== undefined ? { notAfterSpoken: spoken(rec.notAfter) } : {}),
    message: rec.message,
  };
}

export function registerBackground(
  app: FastifyInstance,
  kit: RouteKit,
  deps: BackgroundDeps,
): void {
  const { daemon } = deps;
  const { limit } = kit;

  kit.route(
    app,
    wake,
    open(async ({ body, req }) => {
      const chatId = callerChat(req);
      const { message, in: inDelay, at, every, notAfter } = body;
      limit(`wake:${chatId}`);
      const res = await viaChat(() =>
        daemon.wakes.schedule(chatId, {
          message,
          ...(inDelay !== undefined ? { in: inDelay } : {}),
          ...(at !== undefined ? { at } : {}),
          ...(every !== undefined ? { every } : {}),
          ...(notAfter !== undefined ? { notAfter } : {}),
        }),
      );
      const fireAtSpoken = spoken(res.fireAt);
      if (res.unchanged) {
        return {
          ok: true,
          fireAt: res.fireAt,
          fireAtSpoken,
          unchanged: true,
          note: `An identical loop was already pending; kept its schedule (next fire ${fireAtSpoken}). Re-arming is unnecessary.`,
        };
      }
      return {
        ok: true,
        fireAt: res.fireAt,
        fireAtSpoken,
        ...(res.replaced
          ? {
              replaced: wakeSummary(res.replaced),
              note: `Replaced a pending ${res.replaced.every !== undefined ? 'loop' : 'wake'} that was due ${spoken(res.replaced.fireAt)}; next fire is now ${fireAtSpoken}.`,
            }
          : {}),
      };
    }),
  );

  // Reads the chat's pending self-wake without re-arming it.
  kit.route(
    app,
    wakeStatus,
    open(async ({ req }) => {
      const rec = daemon.wake.peek(callerChat(req));
      return { ok: true, pending: rec ? wakeSummary(rec) : null };
    }),
  );

  kit.route(
    app,
    wakeCancel,
    open(async ({ req }) => {
      return { ok: true, cancelled: daemon.wakes.cancel(callerChat(req)) };
    }),
  );

  kit.route(
    app,
    watch,
    asks(async ({ body, req }) => {
      const chatId = callerChat(req);
      limit(`watch:${chatId}`);
      const { uses, value, run } = await viaChat(() => daemon.watches.prepare(chatId, body));
      return {
        uses,
        value,
        run: async () => ({ ok: true, taskId: (await viaChat(run)).taskId }),
      };
    }),
  );

  // Every watch this chat has running or recently ended.
  kit.route(
    app,
    watchList,
    open(async ({ req }) => ({
      tasks: daemon.watches.list(callerChat(req)),
    })),
  );

  // A task's combined stdout+stderr.
  kit.route(
    app,
    watchOutput,
    open(async ({ params, query, req }) => {
      const chatId = callerChat(req);
      const tail = query.tail !== undefined ? Number(query.tail) : undefined;
      if (tail !== undefined && (!Number.isInteger(tail) || tail < 0)) {
        throw refuse(400, 'invalid_input', 'tail must be a non-negative integer');
      }
      try {
        return { output: daemon.watch.output(chatId, params.taskId, tail) };
      } catch (err) {
        throw refuse(404, 'task_not_found', err);
      }
    }),
  );

  // Kills a running task's process group outright.
  kit.route(
    app,
    watchStop,
    open(async ({ params, req }) => ({
      ok: true,
      stopped: daemon.watches.stop(callerChat(req), params.taskId),
    })),
  );

  // set / update / cancel / list timers.
  kit.route(
    app,
    timers,
    switchedOn(({ body }) => ({
      run: async () => {
        try {
          return { message: await deps.timers(body) };
        } catch (err) {
          throw refuse(409, 'timer_refused', err);
        }
      },
    })),
  );
}
