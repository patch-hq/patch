// The routes that put one request to the chat's host and answer 200: the surface's own socket frame, for HTTP
// clients. The host validates and applies the change, then reports it in a `chat.state` every surface sees.
// A command line shows nothing but the answer, so what it asks for is answered with what came of it.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GOAL_OUTLINE_PROTOCOL,
  GoalSetShape,
  isOutline,
  parseDelayMs,
  ReminderEvery,
  SNOOZE_UNTIL_COMPLETE,
  type WireEvent,
} from '@patch/wire';
import type { ChatSummary } from '@patch/wire';
import { isAgents, senderOf } from '../caller/caller.js';
import { called } from '../http/authed.js';
import { knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

/** How long a host is given to say what came of a change. */
const HOST_ANSWER_WAIT_MS = 10_000;

interface Relay<B> {
  path: string;
  body?: z.ZodType<B>;
  /** The answer to a body that does not parse; the default names the issues. */
  invalid?: (error: z.ZodError) => object;
  /** Why the chat's current state refuses this, as a status and a body. */
  refuse?: (row: ChatSummary, body: B) => { status: number; body: object } | null;
  /** `by` says that an agent asked, for a frame whose host holds what an agent set to the chat's restriction. */
  frame: (chatId: string, body: B, by: { origin?: 'machine' }) => WireEvent;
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
      const row = await knownChat(deps, reply, req.params.id);
      if (!row) return reply;
      const refusal = spec.refuse?.(row, body);
      if (refusal) return reply.code(refusal.status).send(refusal.body);
      const by = isAgents(caller) ? { origin: 'machine' as const } : {};
      const sent = deps.hostLink.send(senderOf(caller), spec.frame(req.params.id, body, by));
      if (!sent && spec.mustSend) {
        return reply.code(503).send({ error: "This chat's host is offline." });
      }
      return reply.code(200).send({ ok: true });
    }),
  );
}

const ModelBody = z.object({ model: z.string().min(1) }).strict();

const MODEL_REFUSALS: ReadonlySet<string> = new Set([
  'unknown_model',
  'no_model_catalogue',
  'provider_switch_needs_new_chat',
  'chat_not_found',
]);

/** Ask for a model change and wait for the host: null once the chat is on the model, or why it is not. */
function modelOutcome(
  deps: Pick<ChatRoutesDeps, 'hostLink' | 'hostAnswerWaitMs'>,
  chatId: string,
  model: string,
  ask: () => void,
): Promise<{ code: string; message: string } | 'timeout' | null> {
  return new Promise((resolve) => {
    const done = (outcome: { code: string; message: string } | 'timeout' | null): void => {
      clearTimeout(timer);
      stop();
      resolve(outcome);
    };
    const timer = setTimeout(() => done('timeout'), deps.hostAnswerWaitMs ?? HOST_ANSWER_WAIT_MS);
    const stop = deps.hostLink.onEvent((event) => {
      if (event.type === 'chat.state' && event.chatId === chatId && event.model === model) {
        done(null);
      } else if (
        event.type === 'chat.error' &&
        event.chatId === chatId &&
        MODEL_REFUSALS.has(event.error.code)
      ) {
        done(event.error);
      }
    });
    ask();
  });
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
  // Runs a usage-limit-parked chat's turn now. The host does not answer, so whether one was waiting is
  // read from the chat's status.
  app.post(
    '/api/chats/:id/resume-now',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      const chatId = req.params.id;
      const row = await knownChat(deps, reply, chatId);
      if (!row) return reply;
      const status = row.chatStatus;
      const resumed = status?.state === 'paused' || status?.limit !== undefined;
      if (!deps.hostLink.isOnline(row.hostId)) {
        return reply.code(503).send(deps.refuseAway(row.hostId));
      }
      deps.hostLink.send(senderOf(caller), { type: 'chat.resume_now_request', chatId });
      return reply.code(200).send({ ok: true, resumed });
    }),
  );
  app.post(
    '/api/chats/:id/model',
    called<{ Params: { id: string } }>(async (req, reply, caller) => {
      const body = ModelBody.safeParse(req.body);
      if (!body.success) {
        return reply.code(400).send({ error: 'invalid body', issues: body.error.issues });
      }
      const chatId = req.params.id;
      const row = await knownChat(deps, reply, chatId);
      if (!row) return reply;
      const { model } = body.data;
      const change = (): void => {
        deps.hostLink.send(senderOf(caller), { type: 'chat.model_request', chatId, model });
      };
      // Kept for a host that is away, which decides when it is back.
      if (!deps.hostLink.isOnline(row.hostId)) {
        change();
        return reply.code(200).send({ ok: true, queued: true });
      }
      const outcome = await modelOutcome(deps, chatId, model, change);
      if (outcome === 'timeout') {
        return reply.code(504).send({
          error: 'daemon_timeout',
          message: 'The computer this chat is on has not answered; it may still change the model.',
        });
      }
      if (outcome !== null) {
        return reply.code(400).send({ error: outcome.code, message: outcome.message });
      }
      return reply.code(200).send({ ok: true });
    }),
  );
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
    mustSend: true,
    refuse: (row, { goals }) => {
      const protocol = deps.hostLink.protocolOf(row.hostId);
      if (protocol === undefined || protocol >= GOAL_OUTLINE_PROTOCOL || !isOutline(goals))
        return null;
      const message = `${deps.registry.hostLabel(row.hostId)} is too old to keep this goal as it is written. Update it.`;
      return { status: 409, body: { error: 'capability_unsupported', message } };
    },
    frame: (chatId, b, by) => ({ type: 'chat.goal_request', chatId, goals: b.goals, ...by }),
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
    frame: (chatId, b, by) => ({ type: 'chat.loop_request', chatId, loop: b.loop, ...by }),
  });
}
