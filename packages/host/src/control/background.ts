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
import { refuse, viaChat } from './errors.js';
import type { RouteKit } from './kit.js';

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

  kit.route(app, wake, async ({ body }) => {
    const { chatId, message, in: inDelay, at, every, notAfter } = body;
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
  });

  // Reads the chat's pending self-wake without re-arming it.
  kit.route(app, wakeStatus, async ({ body: { chatId } }) => {
    const rec = daemon.wake.peek(chatId);
    return { ok: true, pending: rec ? wakeSummary(rec) : null };
  });

  kit.route(app, wakeCancel, async ({ body: { chatId } }) => {
    return { ok: true, cancelled: daemon.wakes.cancel(chatId) };
  });

  kit.route(app, watch, async ({ body }) => {
    // ownedByGoal comes only from a pre-18 tool server; nothing reads it now.
    const { chatId, command, description, timeoutSec, ownedByGoal: _ignored, ...optional } = body;
    void _ignored;
    limit(`watch:${chatId}`);
    const rec = await viaChat(() =>
      daemon.watches.start(chatId, { command, description, timeoutSec, ...optional }),
    );
    return { ok: true, taskId: rec.taskId };
  });

  // Every watch this chat has running or recently ended.
  kit.route(app, watchList, async ({ query }) => {
    const chatId = query.chatId;
    if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
    return { tasks: daemon.watches.list(chatId) };
  });

  // A task's combined stdout+stderr.
  kit.route(app, watchOutput, async ({ params, query }) => {
    const chatId = query.chatId;
    if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
    const tail = query.tail !== undefined ? Number(query.tail) : undefined;
    if (tail !== undefined && (!Number.isInteger(tail) || tail < 0)) {
      throw refuse(400, 'invalid_input', 'tail must be a non-negative integer');
    }
    try {
      return { output: daemon.watch.output(chatId, params.taskId, tail) };
    } catch (err) {
      throw refuse(404, 'task_not_found', err);
    }
  });

  // Kills a running task's process group outright.
  kit.route(app, watchStop, async ({ params, body: { chatId } }) => ({
    ok: true,
    stopped: daemon.watches.stop(chatId, params.taskId),
  }));

  // set / update / cancel / list timers.
  kit.route(app, timers, async ({ body }) => {
    try {
      return { message: await deps.timers(body) };
    } catch (err) {
      throw refuse(409, 'timer_refused', err);
    }
  });
}
