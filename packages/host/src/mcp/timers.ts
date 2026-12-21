import { z } from 'zod';
import * as contract from '@patch/wire/control';
import type { RouteInput } from '@patch/wire/control';
import { definedOnly, isoToMs, type ToolCtx } from './ctx.js';

export function registerTimers(ctx: ToolCtx): void {
  const { server, run, caller } = ctx;

  server.registerTool(
    'patch_wake_me',
    {
      _meta: {
        blurb:
          'Schedules the agent to be woken later with a message — the durable, self-wake timer.',
      },
      description:
        'Schedule a DURABLE self-wake: Patch delivers `message` back into THIS chat as a new turn after a delay, then you decide what to do (re-arm for a loop, or stop). You do NOT wait — call this and END your turn; the host owns the timer and survives restarts. Use for a self-rescheduling reminder/check loop (e.g. nag every 10 min until done). Provide exactly one of `in` (relative: "10m", "1h30m", "90s", or seconds) or `at` (absolute ISO 8601 — compute the user\'s local time yourself). Optional `notAfter` (ISO) voids the wake if it would fire past it. Re-calling REPLACES the pending wake (one per chat); the result says what was replaced. Check with `patch_wake_status` instead of re-arming. This is NOT a job (jobs fire an external schedule into a new chat) — a job is for a different or new chat, this is for re-invoking THIS one.',
      inputSchema: {
        message: z.string().min(1),
        in: z.union([z.string(), z.number()]).optional(),
        at: z.string().optional(),
        notAfter: z.string().optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({ message, in: inDelay, at, notAfter, belongsToGoal }) => {
      const body = definedOnly({
        chatId: caller.chatId,
        message,
        in: inDelay,
        at,
        notAfter,
        ownedByGoal: belongsToGoal,
      });
      return run(contract.wake, { body });
    },
  );

  server.registerTool(
    'patch_loop',
    {
      _meta: {
        blurb: 'Wakes the agent again with a message every fixed interval until cancelled.',
      },
      description:
        'Arm a DURABLE recurring self-wake: Patch delivers `message` back into THIS chat as a new turn every `every`, forever — no need to re-arm it yourself each time (that is `patch_wake_me`; this is for the fixed-cadence case where the interval never changes). Same underlying timer as `patch_wake_me` — one pending wake per chat, arming a loop REPLACES any pending wake_me/loop and vice versa. `every` is a duration ("10m", "1h30m", "90s", or seconds) — by default the first fire is one `every` from now; set `startIn` (duration) or `startAt` (ISO 8601, at most one) to choose when it first fires, then every `every` thereafter. Optional `notAfter` (ISO 8601) stops the loop once a fire would land past it. Re-arming an identical loop (same message and cadence) keeps the existing schedule; a different one replaces it and the result reports what was replaced. Use `patch_wake_status` to check what is pending. Stop the loop with `patch_cancel_wake` — there is no separate stop tool.',
      inputSchema: {
        message: z.string().min(1),
        every: z.union([z.string(), z.number()]),
        startIn: z.union([z.string(), z.number()]).optional(),
        startAt: z.string().optional(),
        notAfter: z.string().optional(),
        belongsToGoal: z
          .boolean()
          .describe(
            "True if this belongs to the chat's goal, so the goal is not judged while it runs.",
          ),
      },
    },
    async ({ message, every, startIn, startAt, notAfter, belongsToGoal }) => {
      const body = definedOnly({
        chatId: caller.chatId,
        message,
        every,
        in: startIn,
        at: startAt,
        notAfter,
        ownedByGoal: belongsToGoal,
      });
      return run(contract.wake, { body });
    },
  );

  const timerCall = (body: RouteInput<typeof contract.timers>['body']) =>
    run(contract.timers, { body });
  const TIMER_WHICH =
    'Which timer: its label or id (from patch_list_timers). Empty when there is only one.';
  server.registerTool(
    'patch_set_timer',
    {
      _meta: {
        blurb: "Starts a timer or sets an alarm that Patch keeps and rings on the user's devices.",
      },
      description:
        'Start a timer ("ten minutes") or set an alarm (a clock time). Patch keeps it, shows it and rings it on the user\'s devices when it is done, whether or not this chat is still running. Give `seconds` for a timer or `at` for an alarm. This is for the user\'s own timers; to be woken yourself use patch_wake_me.',
      inputSchema: {
        seconds: z.number().positive().optional().describe('A timer: how long, in seconds.'),
        at: z
          .string()
          .optional()
          .describe(
            'An alarm: the time with its UTC offset, ISO 8601 (2026-12-01T07:00:00+00:00).',
          ),
        label: z.string().optional().describe('What it is for ("pasta").'),
      },
    },
    async ({ seconds, at, label }) => {
      return timerCall(
        definedOnly({
          action: 'set' as const,
          seconds,
          at: at === undefined ? undefined : isoToMs(at),
          label,
        }),
      );
    },
  );
  server.registerTool(
    'patch_update_timer',
    {
      _meta: { blurb: 'Pauses, resumes, retimes or renames a timer.' },
      description:
        'Change a timer: pause it, resume it, add or take off time, set the time left, or rename it. Give at least one change; several at once is fine. A timer that is already ringing cannot be changed: cancel it.',
      inputSchema: {
        timer: z.string().optional().describe(TIMER_WHICH),
        paused: z.boolean().optional().describe('true pauses it, false resumes it.'),
        addSeconds: z.number().optional().describe('Seconds to add; negative takes time off.'),
        setSeconds: z.number().positive().optional().describe('Make this the time left.'),
        label: z.string().optional().describe('A new name.'),
      },
    },
    async (args) => timerCall({ action: 'update', ...args }),
  );
  server.registerTool(
    'patch_cancel_timer',
    {
      _meta: { blurb: 'Cancels a timer or alarm, or stops one that is ringing.' },
      description: 'Cancel a timer or alarm, or stop one that is ringing.',
      inputSchema: { timer: z.string().optional().describe(TIMER_WHICH) },
    },
    async (args) => timerCall({ action: 'cancel', ...args }),
  );
  server.registerTool(
    'patch_list_timers',
    {
      _meta: { blurb: 'Reads the timers and alarms that are set and how long each has left.' },
      description:
        'The timers and alarms that are set, how long each has left, and which are paused or ringing. Read-only.',
      inputSchema: {},
    },
    async () => timerCall({ action: 'list' }),
  );
}
