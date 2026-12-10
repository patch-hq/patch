import type { FastifyInstance } from 'fastify';
import { ActivityLog } from '../activity-log.js';
import { type ActivityReader, createActivityReader } from '../activity.js';
import { createBrowserUseReader, HostOfflineError } from '../browser-use.js';
import { authedOrHost } from '../http/authed.js';
import { ToolLog } from '../tool-log.js';
import { createUsageReader, isUsagePeriod } from '../usage-report.js';
import type { CoreArea } from './core.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ActivityArea {
  /** Dwell sessions every surface reports; the hub records them. */
  log: ActivityLog;
  /** The user's own messages, read from the server's chat record. */
  reader: ActivityReader;
}

/**
 * What the account has been doing, for Settings → Activity and for an agent's
 * own `patch_activity`: the user's messages and sessions, every cross-chat tool
 * call, usage across hosts, and whether an agent is driving a host's browser.
 */
export function buildActivityArea(app: FastifyInstance, core: CoreArea): ActivityArea {
  const { log, registry, accountDir, hostLink, chatLogStore, chatRegistry } = core;
  const activityLog = new ActivityLog(accountDir);
  const reader = createActivityReader({ chatLogStore, chatRegistry, log: activityLog });
  const browserUse = createBrowserUseReader({
    hostLink,
    hostName: (id) => registry.hostName(id),
  });
  const toolLog = new ToolLog({
    dataDir: accountDir,
    logger: log.child({ component: 'tool-log' }),
  });
  hostLink.onEvent((event, fromHostId) => toolLog.observe(event, fromHostId));
  const usageReader = createUsageReader({
    hostLink,
    onRefreshError: (period, err) =>
      log.warn({ period, err: err.message }, 'usage: background re-read failed'),
  });
  app.addHook('onClose', async () => {
    browserUse.close();
    usageReader.close();
  });

  const unavailable = (error: string, err: unknown): { error: string; message: string } => ({
    error,
    message: err instanceof Error ? err.message : String(err),
  });

  app.get(
    '/api/browser-use',
    authedOrHost(registry, async () => ({ hosts: await browserUse.statusAll() })),
  );
  app.post(
    '/api/browser-use/:hostId/stop',
    authedOrHost(registry, async (req, reply) => {
      const { hostId } = req.params as { hostId: string };
      try {
        return await browserUse.stop(hostId);
      } catch (err) {
        if (err instanceof HostOfflineError) {
          return reply.code(409).send({ error: 'host_offline', message: err.message });
        }
        return reply.code(502).send(unavailable('browser_use_unavailable', err));
      }
    }),
  );

  // The REST counterpart of `patch_activity`: a host asks the same way for the
  // account-wide case, which needs no chat-specific routing.
  app.get(
    '/api/activity',
    authedOrHost(registry, async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const until = q.until !== undefined ? Number(q.until) : Date.now();
      const since = q.since !== undefined ? Number(q.since) : until - DAY_MS;
      const messagesCursor = q.messagesCursor !== undefined ? Number(q.messagesCursor) : undefined;
      const sessionsCursor = q.sessionsCursor !== undefined ? Number(q.sessionsCursor) : undefined;
      const includeSessions = q.includeSessions === '1' || q.includeSessions === 'true';
      const limit = q.limit !== undefined ? Number(q.limit) : undefined;
      if (
        !Number.isFinite(since) ||
        !Number.isFinite(until) ||
        (messagesCursor !== undefined && !Number.isFinite(messagesCursor)) ||
        (sessionsCursor !== undefined && !Number.isFinite(sessionsCursor)) ||
        (limit !== undefined && !Number.isFinite(limit))
      ) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: 'since/until/messagesCursor/sessionsCursor/limit must be numbers',
        });
      }
      try {
        return await reader.query({
          since,
          until,
          ...(messagesCursor !== undefined ? { messagesCursor } : {}),
          ...(includeSessions ? { includeSessions } : {}),
          ...(sessionsCursor !== undefined ? { sessionsCursor } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
      } catch (err) {
        return reply.code(502).send(unavailable('activity_unavailable', err));
      }
    }),
  );

  // Every cross-chat tool call, account-wide (Settings → Activity), paged like `/api/activity`.
  app.get(
    '/api/tool-log',
    authedOrHost(registry, async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      const until = q.until !== undefined ? Number(q.until) : Date.now();
      const since = q.since !== undefined ? Number(q.since) : until - DAY_MS;
      const cursor = q.cursor !== undefined ? Number(q.cursor) : undefined;
      const limit = q.limit !== undefined ? Number(q.limit) : undefined;
      if (
        !Number.isFinite(since) ||
        !Number.isFinite(until) ||
        (cursor !== undefined && !Number.isFinite(cursor)) ||
        (limit !== undefined && !Number.isFinite(limit))
      ) {
        return reply.code(400).send({
          error: 'invalid_input',
          message: 'since/until/cursor/limit must be numbers',
        });
      }
      return toolLog.query({
        since,
        until,
        ...(cursor !== undefined ? { cursor } : {}),
        ...(limit !== undefined ? { limit } : {}),
      });
    }),
  );

  // Account limit history and per-chat token totals, read through every online
  // host and merged. A named `period` comes from the server's cache so the page
  // draws at once; `since`/`until` is a live read.
  app.get(
    '/api/usage-report',
    authedOrHost(registry, async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      if (q.period !== undefined) {
        if (!isUsagePeriod(q.period)) {
          return reply
            .code(400)
            .send({ error: 'invalid_input', message: 'period must be day, week or month' });
        }
        try {
          return await usageReader.cached(q.period);
        } catch (err) {
          return reply.code(502).send(unavailable('usage_unavailable', err));
        }
      }
      const until = q.until !== undefined ? Number(q.until) : Date.now();
      const since = q.since !== undefined ? Number(q.since) : until - 7 * DAY_MS;
      if (!Number.isFinite(since) || !Number.isFinite(until)) {
        return reply
          .code(400)
          .send({ error: 'invalid_input', message: 'since/until must be numbers' });
      }
      try {
        return await usageReader.query({ since, until });
      } catch (err) {
        return reply.code(502).send(unavailable('usage_unavailable', err));
      }
    }),
  );

  return { log: activityLog, reader };
}
