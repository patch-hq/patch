import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TimersRequestEvent, spokenTime } from '@patch/wire';
import type { TimerRequest } from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { Daemon } from '../chatRunner.js';
import { chatFailure, parse, refuse } from './errors.js';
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

/** The MCP child bakes `chatId` from PATCH_CHAT_ID, so a wake or watch always belongs to the calling chat. */
const ChatBody = z.object({ chatId: z.string().min(1) }).strict();

/** `patch_loop` posts here too: `every` is the one extra field that turns a wake into a loop. */
const WakeBody = ChatBody.extend({
  message: z.string().min(1),
  /** Relative delay ("10m", "1h30m", "90s", "PT10M", or seconds). */
  in: z.union([z.string(), z.number()]).optional(),
  /** Absolute fire time (ISO 8601). Exactly one of `in`/`at`/`every`-alone. */
  at: z.string().optional(),
  /** Recurring interval, same grammar as `in`; the host re-arms on every fire instead of clearing. */
  every: z.union([z.string(), z.number()]).optional(),
  /** Drop the wake if it fires past this (ISO 8601). */
  notAfter: z.string().optional(),
}).strict();

const WatchStartBody = ChatBody.extend({
  command: z.string().min(1),
  description: z.string().min(1),
  timeoutSec: z.number().int().positive(),
  checkInSec: z.number().int().positive().optional(),
  wakeOnMatch: z.string().min(1).optional(),
  rerunOnReboot: z.boolean().optional(),
  cwd: z.string().min(1).optional(),
}).strict();

const TimerRequestBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });

/** A chat owner's refusal of the call: no such chat is a 404, anything else the caller's input. */
const viaChat = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (err) {
    throw chatFailure(err);
  }
};

export function registerBackground(
  app: FastifyInstance,
  kit: RouteKit,
  deps: BackgroundDeps,
): void {
  const { daemon } = deps;
  const { logged, limit } = kit;

  app.post('/internal/wake', async (req) => {
    const { chatId, message, in: inDelay, at, every, notAfter } = parse(WakeBody, req.body);
    const tool = every !== undefined ? 'patch_loop' : 'patch_wake_me';
    return logged({ tool, callerChatId: chatId }, () => {
      limit(`wake:${chatId}`);
      const res = viaChat(() =>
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
  });

  // Reads the chat's pending self-wake without re-arming it.
  app.post('/internal/wake/status', async (req) => {
    const { chatId } = parse(ChatBody, req.body);
    const rec = daemon.wake.peek(chatId);
    return { ok: true, pending: rec ? wakeSummary(rec) : null };
  });

  app.post('/internal/wake/cancel', async (req) => {
    const { chatId } = parse(ChatBody, req.body);
    return { ok: true, cancelled: daemon.wakes.cancel(chatId) };
  });

  app.post('/internal/watch', async (req) => {
    const { chatId, command, description, timeoutSec, ...optional } = parse(
      WatchStartBody,
      req.body,
    );
    return logged({ tool: 'patch_watch', callerChatId: chatId }, () => {
      limit(`watch:${chatId}`);
      const rec = viaChat(() =>
        daemon.watches.start(chatId, { command, description, timeoutSec, ...optional }),
      );
      return { ok: true, taskId: rec.taskId };
    });
  });

  // Every watch this chat has running or recently ended.
  app.get<{ Querystring: { chatId?: string } }>('/internal/watch', async (req) => {
    const chatId = req.query.chatId;
    if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
    return { tasks: daemon.watches.list(chatId) };
  });

  // A task's combined stdout+stderr.
  app.get<{ Params: { taskId: string }; Querystring: { chatId?: string; tail?: string } }>(
    '/internal/watch/:taskId/output',
    async (req) => {
      const chatId = req.query.chatId;
      if (!chatId) throw refuse(400, 'invalid_input', 'chatId is required');
      const tail = req.query.tail !== undefined ? Number(req.query.tail) : undefined;
      if (tail !== undefined && (!Number.isInteger(tail) || tail < 0)) {
        throw refuse(400, 'invalid_input', 'tail must be a non-negative integer');
      }
      try {
        return { output: daemon.watch.output(chatId, req.params.taskId, tail) };
      } catch (err) {
        throw refuse(404, 'task_not_found', err);
      }
    },
  );

  // Kills a running task's process group outright.
  app.post<{ Params: { taskId: string } }>('/internal/watch/:taskId/stop', async (req) => {
    const { chatId } = parse(ChatBody, req.body);
    return { ok: true, stopped: daemon.watches.stop(chatId, req.params.taskId) };
  });

  // set / update / cancel / list timers.
  app.post('/internal/timers', async (req) => {
    const body = parse(TimerRequestBody, req.body);
    try {
      return { message: await deps.timers(body) };
    } catch (err) {
      throw refuse(409, 'timer_refused', err);
    }
  });
}
