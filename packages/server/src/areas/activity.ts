import type { FastifyInstance } from 'fastify';
import { ActivityLog } from '../activity-log.js';
import { type ActivityReader, createActivityReader } from '../activity.js';
import { ScreenMode } from '@patch/wire';
import { createBrowserUseReader, HostOfflineError, NoScreenControlError } from '../browser-use.js';
import { authed, called } from '../http/authed.js';
import { mayReachAccount, seenBy } from '../chat-routes/shared.js';
import type { ReachGate } from '../reach-gate.js';
import type { CoreArea } from './core.js';

const DAY_MS = 24 * 60 * 60 * 1000;

class InvalidScreenMode extends Error {
  constructor() {
    super('mode must be one of enabled, ask-when-in-use, ask, disabled');
  }
}

export interface ActivityArea {
  /** Dwell sessions every surface reports; the hub records them. */
  log: ActivityLog;
  /** The user's own messages, read from the server's chat record. */
  reader: ActivityReader;
}

/**
 * What the account has been doing, for an agent's own `patch_activity`: the user's
 * messages and sessions, and whether an agent is driving a host's browser.
 */
export function buildActivityArea(
  app: FastifyInstance,
  core: CoreArea,
  gate: ReachGate,
): ActivityArea {
  const { registry, accountDir, hostLink, store } = core;
  const activityLog = new ActivityLog(accountDir);
  const reader = createActivityReader({
    records: store.records,
    roster: store.roster,
    log: activityLog,
  });
  const browserUse = createBrowserUseReader({
    hostLink,
    hostName: (id) => registry.hostName(id),
    refuseAway: core.refuseAway,
  });
  app.addHook('onClose', async () => {
    browserUse.close();
  });

  const unavailable = (error: string, err: unknown): { error: string; message: string } => ({
    error,
    message: err instanceof Error ? err.message : String(err),
  });

  app.get(
    '/api/browser-use',
    called(async (req, reply, caller) =>
      mayReachAccount(gate, req, reply, caller) ? { hosts: await browserUse.statusAll() } : reply,
    ),
  );
  app.post(
    '/api/browser-use/:hostId/stop',
    called(async (req, reply, caller) => {
      if (!mayReachAccount(gate, req, reply, caller)) return reply;
      const { hostId } = req.params as { hostId: string };
      try {
        return await browserUse.stop(hostId);
      } catch (err) {
        if (err instanceof HostOfflineError) {
          return reply.code(409).send(err.refusal);
        }
        return reply.code(502).send(unavailable('browser_use_unavailable', err));
      }
    }),
  );

  // Screen control (spec/06 § Screen tools): set a host's mode, or open its permission pane.
  // A person's decision: a surface credential only. A host's own key (which an agent on that
  // host can read) must not be able to turn off the approval gate on any host.
  const screenAction = (run: (hostId: string, body: unknown) => Promise<unknown>) =>
    authed(registry, async (req, reply) => {
      const { hostId } = req.params as { hostId: string };
      try {
        return await run(hostId, req.body);
      } catch (err) {
        if (err instanceof HostOfflineError) {
          return reply.code(409).send(err.refusal);
        }
        if (err instanceof NoScreenControlError) {
          return reply.code(409).send({ error: 'no_screen_control', message: err.message });
        }
        if (err instanceof InvalidScreenMode) {
          return reply.code(400).send({ error: 'invalid_input', message: err.message });
        }
        return reply.code(502).send(unavailable('browser_use_unavailable', err));
      }
    });
  app.put(
    '/api/browser-use/:hostId/screen-mode',
    screenAction(async (hostId, body) => {
      const parsed = ScreenMode.safeParse((body as { mode?: unknown } | undefined)?.mode);
      if (!parsed.success) throw new InvalidScreenMode();
      return browserUse.setScreenMode(hostId, parsed.data);
    }),
  );
  app.post(
    '/api/browser-use/:hostId/open-permission',
    screenAction((hostId) => browserUse.openPermission(hostId)),
  );

  // The REST counterpart of `patch_activity`: a host asks the same way for the
  // account-wide case, which needs no chat-specific routing.
  app.get(
    '/api/activity',
    called(async (req, reply, caller) => {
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
          sees: await seenBy(gate, caller),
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

  return { log: activityLog, reader };
}
