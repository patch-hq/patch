import { z } from 'zod';
import { TimersRequestEvent } from '../events.js';
import { route } from './route.js';

// A wake or watch always belongs to the calling chat.

/** `patch_loop` posts here too: `every` is the one extra field that turns a wake into a loop. */
const WakeBody = z
  .object({
    message: z.string().min(1),
    /** Relative delay ("10m", "1h30m", "90s", "PT10M", or seconds). */
    in: z.union([z.string(), z.number()]).optional(),
    /** Absolute fire time (ISO 8601). Exactly one of `in`/`at`/`every`-alone. */
    at: z.string().optional(),
    /** Recurring interval, same grammar as `in`; the host re-arms on every fire instead of clearing. */
    every: z.union([z.string(), z.number()]).optional(),
    /** Drop the wake if it fires past this (ISO 8601). */
    notAfter: z.string().optional(),
    /**
     * Sent by a tool server started before protocol 18, when a wake or watch could belong to the goal.
     * The goal judge no longer reads it; accepted and ignored so those chats' timers and watches still arm.
     */
    ownedByGoal: z.boolean().optional(),
  })
  .strict();

const WatchStartBody = z
  .object({
    command: z.string().min(1),
    description: z.string().min(1),
    timeoutSec: z.number().int().positive(),
    checkInSec: z.number().int().positive().optional(),
    wakeOnMatch: z.string().min(1).optional(),
    rerunOnReboot: z.boolean().optional(),
    cwd: z.string().min(1).optional(),
    /**
     * Sent by a tool server started before protocol 18, when a wake or watch could belong to the goal.
     * The goal judge no longer reads it; accepted and ignored so those chats' timers and watches still arm.
     */
    ownedByGoal: z.boolean().optional(),
  })
  .strict();

const TimerRequestBody = TimersRequestEvent.omit({ type: true, requestId: true, deviceId: true });

const TaskParams = z.object({ taskId: z.string() });

export const wake = route({
  method: 'POST',
  path: '/internal/wake',
  body: WakeBody,
  result: z.object({
    ok: z.boolean(),
    fireAt: z.number(),
    fireAtSpoken: z.string(),
    unchanged: z.boolean().optional(),
    replaced: z.unknown(),
    note: z.string().optional(),
  }),
});

export const wakeStatus = route({
  method: 'POST',
  path: '/internal/wake/status',
  result: z.object({ ok: z.boolean(), pending: z.unknown() }),
});

export const wakeCancel = route({
  method: 'POST',
  path: '/internal/wake/cancel',
  result: z.object({ ok: z.boolean(), cancelled: z.boolean() }),
});

export const watch = route({
  method: 'POST',
  path: '/internal/watch',
  body: WatchStartBody,
  result: z.object({ ok: z.boolean(), taskId: z.string() }),
});

export const watchList = route({
  method: 'GET',
  path: '/internal/watch',
  result: z.object({ tasks: z.array(z.unknown()) }),
});

export const watchOutput = route({
  method: 'GET',
  path: '/internal/watch/:taskId/output',
  params: TaskParams,
  query: z.object({ tail: z.string().optional() }),
  result: z.object({ output: z.unknown() }),
});

export const watchStop = route({
  method: 'POST',
  path: '/internal/watch/:taskId/stop',
  params: TaskParams,
  result: z.object({ ok: z.boolean(), stopped: z.boolean() }),
});

export const timers = route({
  method: 'POST',
  path: '/internal/timers',
  body: TimerRequestBody,
  result: z.object({ message: z.string() }),
});
