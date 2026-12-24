// The routes that put one request to the chat's host and answer 200: the surface's own socket frame, for HTTP
// clients. The host validates and applies the change, then reports it in a `chat.state` every surface sees.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GoalSetShape,
  parseDelayMs,
  ReminderEvery,
  SNOOZE_UNTIL_COMPLETE,
  TodoItem,
  type WireEvent,
} from '@patch/wire';
import type { ChatSummary } from '@patch/wire';
import { senderOf } from '../caller/caller.js';
import { called } from '../http/authed.js';
import { chatToChange } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

interface Relay<B> {
  path: string;
  body?: z.ZodType<B>;
  /** The answer to a body that does not parse; the default names the issues. */
  invalid?: (error: z.ZodError) => object;
  /** Why the chat's current state refuses this, as a status and a body. */
  refuse?: (row: ChatSummary, body: B) => { status: number; body: object } | null;
  frame: (chatId: string, body: B) => WireEvent;
  /** Answer 503 when the frame could not be sent, for an action nothing else would report lost. */
  mustSend?: boolean;
}

function relay<B = undefined>(app: FastifyInstance, deps: ChatRoutesDeps, spec: Relay<B>): void {
  app.post(
    spec.path,
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      let body = undefined as B;
      if (spec.body) {
        const parsed = spec.body.safeParse(req.body);
        if (!parsed.success) {
          return reply.code(400).send(
            spec.invalid?.(parsed.error) ?? {
              error: 'invalid body',
              issues: parsed.error.issues,
            },
          );
        }
        body = parsed.data;
      }
      const row = await chatToChange(deps, req, reply, caller, req.params.id);
      if (!row) return reply;
      const refusal = spec.refuse?.(row, body);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
      const sent = deps.hostLink.send(senderOf(caller), spec.frame(req.params.id, body));
      if (!sent && spec.mustSend) {
        return reply.code(503).send({ error: "This chat's host is offline." });
      }
      return reply.code(200).send({ ok: true });
    }),
  );
}

const LoopBody = z
  .object({
    loop: z
      .object({
        message: z.string().min(1),
        every: z.union([z.string(), z.number()]).optional(),
        at: z.string().optional(),
        in: z.union([z.string(), z.number()]).optional(),
        notAfter: z.string().optional(),
      })
      .refine((l) => l.every !== undefined || l.at !== undefined, {
        message: "provide 'every' or 'at'",
      })
      .refine((l) => l.in === undefined || (l.every !== undefined && l.at === undefined), {
        message: "'in' needs 'every' and cannot be combined with 'at'",
      })
      .superRefine((l, ctx) => {
        if (l.every !== undefined) {
          try {
            parseDelayMs(l.every);
          } catch (e) {
            ctx.addIssue({ code: 'custom', path: ['every'], message: (e as Error).message });
          }
        }
        for (const key of ['at', 'notAfter'] as const) {
          const value = l[key];
          if (value !== undefined && Number.isNaN(Date.parse(value))) {
            ctx.addIssue({ code: 'custom', path: [key], message: `invalid timestamp: ${value}` });
          }
        }
      })
      .nullable(),
  })
  .strict();

const SnoozeBody = z
  .object({
    /** An absolute ms epoch, so a slow request cannot drift the wake time; null unsnoozes. */
    snoozedUntil: z.number().int().nullable(),
    /** One id per user action: a project snooze sends the same id for each chat. */
    setId: z.string().min(1).optional(),
  })
  .strict();

export function registerRelayRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  relay(app, deps, {
    path: '/api/chats/:id/stop',
    frame: (chatId) => ({ type: 'chat.stop_request', chatId }),
  });
  // Runs a usage-limit-parked chat's turn now.
  relay(app, deps, {
    path: '/api/chats/:id/resume-now',
    frame: (chatId) => ({ type: 'chat.resume_now_request', chatId }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/model',
    body: z.object({ model: z.string().min(1) }).strict(),
    frame: (chatId, b) => ({ type: 'chat.model_request', chatId, model: b.model }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/snooze',
    body: SnoozeBody,
    refuse: (_row, b) =>
      b.snoozedUntil !== null && b.snoozedUntil <= Date.now()
        ? { status: 400, body: { error: `snoozedUntil is in the past: ${b.snoozedUntil}` } }
        : b.snoozedUntil === SNOOZE_UNTIL_COMPLETE
          ? { status: 400, body: { error: 'snoozing until done is no longer supported' } }
          : null,
    frame: (chatId, { snoozedUntil, setId }) => ({
      type: 'chat.snooze_request',
      chatId,
      snoozedUntil,
      ...(setId !== undefined ? { setId } : {}),
    }),
  });
  // The user opened a chat that came back from a snooze: the host clears Back for its whole set.
  relay(app, deps, {
    path: '/api/chats/:id/snooze/back-clear',
    frame: (chatId) => ({ type: 'chat.snooze_back_clear_request', chatId }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/pin',
    body: z.object({ pinned: z.boolean() }).strict(),
    frame: (chatId, b) => ({ type: 'chat.pin_request', chatId, pinned: b.pinned }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/goal',
    body: z.object({ goals: GoalSetShape.nullable() }).strict(),
    frame: (chatId, b) => ({ type: 'chat.goal_request', chatId, goals: b.goals }),
  });
  // The whole task list: the host adopts it and tells the agent about the edit on its next turn.
  relay(app, deps, {
    path: '/api/chats/:id/todos',
    body: z.object({ todos: z.array(TodoItem) }).strict(),
    frame: (chatId, b) => ({ type: 'chat.todos_request', chatId, todos: b.todos }),
  });
  // A person trusts the chat's folder: account callers only, so no host or agent reaches it.
  relay(app, deps, {
    path: '/api/chats/:id/trust-folder',
    mustSend: true,
    frame: (chatId) => ({ type: 'chat.trust_folder_request', chatId }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/untrust-folder',
    mustSend: true,
    frame: (chatId) => ({ type: 'chat.untrust_folder_request', chatId }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/rename',
    body: z.object({ name: z.string().nullable() }).strict(),
    frame: (chatId, b) => ({ type: 'chat.rename_request', chatId, name: b.name }),
  });
  relay(app, deps, {
    path: '/api/chats/:id/reminder',
    body: z
      .object({ reminder: z.string().nullable(), every: ReminderEvery.nullable().optional() })
      .strict(),
    frame: (chatId, b) => ({
      type: 'chat.reminder_request',
      chatId,
      reminder: b.reminder,
      ...(b.every ? { every: b.every } : {}),
    }),
  });
  // Arms the scheduler the agent's `patch_loop` reaches; `loop: null` cancels it.
  relay(app, deps, {
    path: '/api/chats/:id/loop',
    body: LoopBody,
    invalid: (error) => ({
      error: `invalid loop: ${error.issues[0]?.message ?? 'invalid body'}`,
      issues: error.issues,
    }),
    frame: (chatId, b) => ({ type: 'chat.loop_request', chatId, loop: b.loop }),
  });
}
