// Reports — the HTTP half (spec/01 § Reports). Two callers:
//   1. The agent's `patch_report`, relayed by the host, which names the chat
//      itself (never the model): `POST /api/reports/agent`.
//   2. Patch's own UI: the done history a page at a time, and Done.
// Done also tells the chat's host the report was seen, so a declared `report`
// status clears as if the chat had been opened (`chat.report_seen_request`).

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from 'pino';
import type { HostLink } from './host-link.js';
import type { Registry } from './registry.js';
import type { Roster } from './roster.js';
import { authed } from './http/authed.js';
import { DONE_PAGE_DEFAULT, DONE_PAGE_MAX, ReportError, type ReportStore } from './reports.js';

const BRIDGE_SURFACE_ID = 'reports-bridge';

export interface ReportRoutesDeps {
  logger: Logger;
  registry: Registry;
  roster: Pick<Roster, 'get'>;
  hostLink: Pick<HostLink, 'send'>;
  store: ReportStore;
}

export function registerReportRoutes(app: FastifyInstance, deps: ReportRoutesDeps): void {
  const { store, logger: log } = deps;

  const fail = (reply: FastifyReply, err: unknown): FastifyReply => {
    if (err instanceof ReportError) return reply.code(err.status).send({ error: err.message });
    log.error({ err: (err as Error).message, stack: (err as Error).stack }, 'reports: unhandled');
    return reply.code(500).send({ error: (err as Error).message });
  };

  /** The chat has no open report left: its host clears the `report` status it declared. */
  const seen = (chatId: string): void => {
    if (store.hasOpen(chatId)) return;
    deps.hostLink.send(BRIDGE_SURFACE_ID, { type: 'chat.report_seen_request', chatId });
  };

  app.post(
    '/api/reports/agent',
    authed<{ Body: { chatId?: unknown; title?: unknown; body?: unknown } }>(
      deps.registry,
      async (req, reply) => {
        try {
          const b = req.body ?? {};
          if (typeof b.chatId !== 'string' || !b.chatId) {
            throw new ReportError(400, 'chatId is required');
          }
          if (typeof b.title !== 'string') throw new ReportError(400, 'title is required');
          if (typeof b.body !== 'string') throw new ReportError(400, 'body is required');
          if (!(await deps.roster.get(b.chatId))) {
            throw new ReportError(404, `no chat ${b.chatId}`);
          }
          const report = store.add({ chatId: b.chatId, title: b.title, body: b.body });
          return { id: report.id };
        } catch (err) {
          return fail(reply, err);
        }
      },
    ),
  );

  app.get(
    '/api/reports',
    authed<{ Querystring: { done?: string; before?: string; limit?: string } }>(
      deps.registry,
      async (req, reply) => {
        try {
          const q = req.query;
          if (q.done !== 'true') return { reports: store.open(), more: false };
          const limit = q.limit === undefined ? DONE_PAGE_DEFAULT : Number(q.limit);
          if (!Number.isInteger(limit) || limit < 1 || limit > DONE_PAGE_MAX) {
            throw new ReportError(400, `limit must be 1–${DONE_PAGE_MAX}`);
          }
          const before = q.before === undefined ? undefined : Number(q.before);
          if (before !== undefined && !Number.isFinite(before)) {
            throw new ReportError(400, 'before must be a time in ms');
          }
          return store.donePage(before, limit);
        } catch (err) {
          return fail(reply, err);
        }
      },
    ),
  );

  app.get(
    '/api/reports/:id',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      const report = store.get(req.params.id);
      if (!report) return reply.code(404).send({ error: `no report ${req.params.id}` });
      return report;
    }),
  );

  app.post(
    '/api/reports/:id/done',
    authed<{ Params: { id: string } }>(deps.registry, async (req, reply) => {
      try {
        const report = store.done(req.params.id);
        seen(report.chatId);
        return report;
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );

  app.post(
    '/api/reports/done',
    authed<{ Body: { chatId?: unknown } }>(deps.registry, async (req, reply) => {
      try {
        const chatId = req.body?.chatId;
        if (typeof chatId !== 'string' || !chatId) throw new ReportError(400, 'chatId is required');
        const done = store.doneForChat(chatId);
        if (done.length > 0) seen(chatId);
        return { done };
      } catch (err) {
        return fail(reply, err);
      }
    }),
  );
}
