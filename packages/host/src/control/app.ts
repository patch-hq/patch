// Loopback HTTP control plane for the host, on the Unix-domain socket at
// ~/.patch/host.sock. One bearer key gates the whole socket (spec/02 § Control
// IPC): the local CLI (`/chats/*`) and the cross-chat tool MCP child (`/internal/*`)
// reach it the same way, as the same user on the same host.

import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { HealthzResponse } from '@patch/wire';
import { hostHealthz } from '@patch/wire/control';
import { processLoopLag } from '@patch/wire/loop-lag';
import { RateLimiter } from '../rate-limit.js';
import { GIT_SHA, VERSION } from '../version.js';
import { registerAccount } from './account.js';
import { registerArtifacts } from './artifacts.js';
import { registerBackground } from './background.js';
import { registerScreen } from './screen.js';
import { registerBrowser } from './browser.js';
import { registerChats } from './chats.js';
import { registerCrossChat } from './crossChat.js';
import type { ControlDeps } from './deps.js';
import { registerDeviceLog } from './deviceLog.js';
import { registerDiag } from './diag.js';
import { registerExperimental } from './experimental.js';
import { registerMeetingNotes } from './meetingNotes.js';
import { registerManager } from './manager.js';
import { registerDecisions } from './decisions.js';
import { installErrorHandlers } from './errors.js';
import { installAccessLog } from '../accessLog.js';
import { registerDelegates } from './delegates.js';
import { registerGoals } from './goals.js';
import { registerJudge } from './judge.js';
import { registerHostSettings } from './hostSettings.js';
import { registerJobs } from './jobs.js';
import { registerWebhooks } from './webhooks.js';
import { createRouteKit } from './kit.js';
import { registerVoice } from './voice.js';

export async function buildControl(deps: ControlDeps): Promise<FastifyInstance> {
  // forceCloseConnections: the host's own MCP servers and the CLI keep
  // connections open, some on requests that wait for the user. `close()` must
  // end them, not wait for them (spec/02 § Restarting the host).
  const app = Fastify({
    logger: deps.logger ?? false,
    disableRequestLogging: deps.accessLog !== undefined,
    forceCloseConnections: true,
  });
  if (deps.accessLog) installAccessLog(app, deps.accessLog.path, deps.accessLog.logger);
  installErrorHandlers(app);

  // 60 calls per minute per caller, applied to the mutating cross-chat tools.
  const limiter = deps.rateLimiter ?? new RateLimiter({ windowMs: 60_000, max: 60 });
  const kit = createRouteKit({ limiter });

  kit.route(app, hostHealthz, (): HealthzResponse => {
    const serverRefused = deps.serverRefusal?.();
    return {
      ok: true,
      version: VERSION,
      gitSha: GIT_SHA,
      loopLag: processLoopLag.summary(),
      ...(serverRefused !== undefined ? { serverRefused } : {}),
    };
  });

  function checkAuth(req: FastifyRequest): { ok: true } | { ok: false; reason: string } {
    if (!deps.localKey) return { ok: false, reason: 'local-key not configured' };
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return { ok: false, reason: 'missing bearer' };
    }
    const provided = header.slice('Bearer '.length).trim();
    const a = createHash('sha256').update(provided).digest();
    const b = createHash('sha256').update(deps.localKey).digest();
    return timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad key' };
  }

  // The whole socket is gated, not just the CLI half: `/internal/*` spawns
  // chats, fires notifications and edits jobs with the host user's authority
  // (spec/10 § The authority of a turn). `/healthz` carries none and is what a
  // service manager probes.
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz' || req.url.startsWith('/healthz?')) return;
    const auth = checkAuth(req);
    if (!auth.ok) {
      req.log.warn(
        { url: req.url, method: req.method, reason: auth.reason },
        'control-ipc: refused unauthenticated call',
      );
      return reply.code(401).send({ error: auth.reason });
    }
  });

  registerChats(app, kit, deps);
  registerCrossChat(app, kit, deps);
  registerJobs(app, kit, deps);
  registerWebhooks(app, kit, deps);
  registerBackground(app, kit, deps);
  registerGoals(app, kit, deps);
  registerDelegates(app, kit, deps);
  registerJudge(app, kit, deps);
  registerBrowser(app, kit, deps);
  registerScreen(app, kit, deps);
  registerMeetingNotes(app, kit, deps);
  registerArtifacts(app, kit, deps);
  registerExperimental(app, kit, deps);
  registerManager(app, kit, deps);
  registerHostSettings(app, kit, deps);
  registerAccount(app, kit, deps);
  registerVoice(app, kit, deps);
  registerDecisions(app, kit, deps);
  registerDeviceLog(app, kit, deps);
  registerDiag(app, kit, deps);

  return app;
}
