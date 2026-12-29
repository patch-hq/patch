// What a chat has running on its host, and the user's controls over it. The host owns the watch records, the
// background processes and the agents, so each route is a round trip to it. What is running is `chat.running`.

import type { FastifyInstance } from 'fastify';
import { authed } from '../http/authed.js';
import { senderOf } from '../caller/caller.js';
import { knownChat } from './shared.js';
import type { ChatRoutesDeps } from './index.js';

const TIMEOUT_MS = 5_000;
const GOAL_DRAFT_TIMEOUT_MS = 90_000;
/** A background id is a bare token; anything else never reaches a host. */
const BACKGROUND_ID = /^[A-Za-z0-9_-]+$/;
/** The wire schema's own ceiling: this runs on a poll. */
const MAX_TASK_IDS = 50;
const DELEGATE_ACTIONS = { pause: 'pause', resume: 'resume', 'spin-off': 'spin_off' } as const;

export function registerRunningRoutes(app: FastifyInstance, deps: ChatRoutesDeps): void {
  const { hostAsks } = deps;
  // What the chat's background tasks cost its host. A stat comes back only for a task the host measured; an id with
  // no entry stays absent rather than being padded to a zero, which would make a task nobody can see look idle.
  app.get(
    '/api/chats/:id/background-task-stats',
    authed<{ Params: { id: string }; Querystring: { taskIds?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const ids = [
          ...new Set(
            (req.query?.taskIds ?? '')
              .toString()
              .split(',')
              .map((t) => t.trim())
              .filter((t) => t !== ''),
          ),
        ];
        if (ids.length === 0) {
          return reply
            .code(400)
            .send({ error: 'taskIds_required', message: 'taskIds must name at least one task' });
        }
        if (ids.length > MAX_TASK_IDS || ids.some((t) => !BACKGROUND_ID.test(t))) {
          return reply.code(400).send({
            error: 'taskIds_invalid',
            message: `taskIds must be at most ${MAX_TASK_IDS} bare background ids`,
          });
        }
        const out = hostAsks.unwrap(
          await hostAsks.ask({
            surfaceId: senderOf(auth),
            timeoutMs: TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.background_task_stats.request',
              requestId,
              chatId: req.params.id,
              taskIds: ids,
            }),
          }),
          // 501: the host has no process table it can read, which is not the same as nothing running.
          {
            what: 'background task stats error',
            statuses: { chat_not_found: 404, no_process_table: 501 },
          },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        return reply.code(200).send({ stats: out.answer.stats ?? [] });
      },
    ),
  );

  // Pause, resume, or spin one delegated agent off into a chat of its own (stopping is `chat.running_stop`).
  app.post(
    '/api/chats/:id/delegates/:delegateId/:action',
    authed<{ Params: { id: string; delegateId: string; action: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        const action = DELEGATE_ACTIONS[req.params.action as keyof typeof DELEGATE_ACTIONS];
        if (action === undefined) {
          return reply.code(400).send({
            error: 'invalid_input',
            message: 'action must be pause, resume or spin-off',
          });
        }
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const out = hostAsks.unwrap(
          await hostAsks.ask({
            surfaceId: senderOf(auth),
            timeoutMs: TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.delegate_control.request',
              requestId,
              chatId: req.params.id,
              delegateId: req.params.delegateId,
              action,
            }),
          }),
          {
            what: 'agent control error',
            statuses: { chat_not_found: 404, not_a_delegate: 404 },
          },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        const { applied, spunOffChatId } = out.answer;
        return reply.code(200).send({
          applied: applied ?? false,
          ...(spunOffChatId !== undefined ? { spunOffChatId } : {}),
        });
      },
    ),
  );

  app.get(
    '/api/chats/:id/watch/:taskId/output',
    authed<{ Params: { id: string; taskId: string }; Querystring: { tail?: string } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const tail = req.query.tail === undefined ? 200 : Number(req.query.tail);
        if (!Number.isInteger(tail) || tail <= 0) {
          return reply
            .code(400)
            .send({ error: 'invalid_input', message: 'tail must be a positive integer' });
        }
        const out = hostAsks.unwrap(
          await hostAsks.ask({
            surfaceId: senderOf(auth),
            timeoutMs: TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.watch_output.request',
              requestId,
              chatId: req.params.id,
              taskId: req.params.taskId,
              tail,
            }),
          }),
          { what: 'watch output error', statuses: { chat_not_found: 404, task_not_found: 404 } },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        return reply.code(200).send({ output: out.answer.output ?? '' });
      },
    ),
  );

  app.post(
    '/api/chats/:id/watch/:taskId/check-in',
    authed<{ Params: { id: string; taskId: string }; Body: { checkInSec?: unknown } }>(
      deps.registry,
      async (req, reply, auth) => {
        if (!(await knownChat(deps, reply, req.params.id))) return reply;
        const checkInSec = req.body?.checkInSec;
        if (typeof checkInSec !== 'number' || !Number.isInteger(checkInSec) || checkInSec <= 0) {
          return reply
            .code(400)
            .send({ error: 'invalid_input', message: 'checkInSec must be a positive integer' });
        }
        const out = hostAsks.unwrap(
          await hostAsks.ask({
            surfaceId: senderOf(auth),
            timeoutMs: TIMEOUT_MS,
            frame: (requestId) => ({
              type: 'patch.watch_checkin.request',
              requestId,
              chatId: req.params.id,
              taskId: req.params.taskId,
              checkInSec,
            }),
          }),
          { what: 'watch check-in error', statuses: { chat_not_found: 404 } },
        );
        if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
        return reply.code(200).send({ updated: out.answer.updated ?? false });
      },
    ),
  );

  // "Until done" on a chat with no goal offers one: the host writes it from the conversation and sets nothing.
  app.post(
    '/api/chats/:id/goal-draft',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply, auth) => {
      if (!(await knownChat(deps, reply, req.params.id))) return reply;
      const out = hostAsks.unwrap(
        await hostAsks.ask({
          surfaceId: senderOf(auth),
          timeoutMs: GOAL_DRAFT_TIMEOUT_MS,
          frame: (requestId) => ({
            type: 'patch.goal_draft.request',
            requestId,
            chatId: req.params.id,
          }),
        }),
      );
      if (!('answer' in out)) return reply.code(out.status).send(out.refusal);
      const { ok, goal, error } = out.answer;
      if (!ok || goal === undefined) {
        return reply.code(502).send({ error: error ?? 'could not draft a goal' });
      }
      return reply.code(200).send({ goal });
    }),
  );
}
