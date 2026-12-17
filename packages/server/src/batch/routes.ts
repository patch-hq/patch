// Batch REST endpoints (spec/14 § Batch mode).
//
// Account-wide, server-owned state (`BatchStore`) — there is no host
// round-trip, unlike most chat-lifecycle routes, because a batch is not a
// per-chat or per-host fact. `BatchNotifier.recomputeTriggers()` is called
// after every mutation that could complete the check-in or ending condition,
// since those also react to chat activity the mutation itself didn't touch.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Registry } from '../registry.js';
import { BatchCheckInChoice, type BatchRecord, type BatchStore } from './store.js';
import type { BatchNotifier } from '../notifications/batch.js';
import { authed } from '../http/authed.js';

export interface BatchRoutesDeps {
  registry: Registry;
  store: BatchStore;
  notifier: BatchNotifier;
}

interface BatchResponse {
  batch: BatchRecord | null;
  carryover: string[];
}

function snapshot(deps: BatchRoutesDeps): BatchResponse {
  return { batch: deps.store.current(), carryover: deps.store.carryoverMembers() };
}

const StartBody = z.object({ checkIn: BatchCheckInChoice }).strict();
const OpenedBody = z.object({ chatId: z.string().min(1) }).strict();

export function registerBatchRoutes(app: FastifyInstance, deps: BatchRoutesDeps): void {
  app.get(
    '/api/batch',
    authed(deps.registry, async (req, reply) => {
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );

  app.post(
    '/api/batch/start',
    authed(deps.registry, async (req, reply) => {
      const parsed = StartBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      if (!deps.store.isEnabled()) return reply.code(409).send({ error: 'batch mode is off' });
      deps.store.start(parsed.data.checkIn);
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );

  // `End batch`: ends it now, no notification, nothing rolls over (spec/14 § Batch mode).
  app.post(
    '/api/batch/end',
    authed(deps.registry, async (req, reply) => {
      deps.store.stop();
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );

  app.delete(
    '/api/batch/members/:chatId',
    authed<{ Params: { chatId: string } }>(deps.registry, async (req, reply) => {
      deps.store.removeMember(req.params.chatId);
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );

  // Manual check-in (spec/09 § Batch check-in — does NOT fire the
  // notification; the user is already looking at the view).
  app.post(
    '/api/batch/check-in-now',
    authed(deps.registry, async (req, reply) => {
      deps.store.checkIn();
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );

  // spec/14 § Batch mode — ending: opening a chat anywhere counts, so every
  // surface calls this on opening ANY chat; it is a no-op unless that chat is
  // a member of the running batch.
  app.post(
    '/api/batch/opened',
    authed(deps.registry, async (req, reply) => {
      const parsed = OpenedBody.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'invalid body', issues: parsed.error.issues });
      }
      deps.store.markOpened(parsed.data.chatId);
      await deps.notifier.recomputeTriggers();
      return reply.code(200).send(snapshot(deps));
    }),
  );
}
