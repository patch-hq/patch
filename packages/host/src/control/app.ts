// Loopback HTTP control plane for the host, on the Unix-domain socket at
// ~/.patch/host.sock. Every route but `/healthz` needs a bearer that says who is
// calling (spec/02 § Control IPC): `local.key` for the host user's own CLI, a
// chat's token for that chat's tools and for the CLI run inside it.

import Fastify, { type FastifyInstance } from 'fastify';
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
import { callerFromBearer } from './caller.js';
import { isReplayBearer } from './replay.js';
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
import { createRouteKit, open, requireStances } from './kit.js';
import { limitedTool, refuseSwitchedOff } from './toolRoutes.js';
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
  requireStances(app);

  // 60 calls per minute per chat, for each tool `limitedTool` names.
  const limiter = deps.rateLimiter ?? new RateLimiter({ windowMs: 60_000, max: 60 });
  const kit = createRouteKit({
    limiter,
    gate: deps.gate,
    restriction: () => deps.daemon.permissionMode,
  });

  kit.route(
    app,
    hostHealthz,
    open((): HealthzResponse => {
      const serverRefused = deps.serverRefusal?.();
      return {
        ok: true,
        version: VERSION,
        gitSha: GIT_SHA,
        loopLag: processLoopLag.summary(),
        ...(serverRefused !== undefined ? { serverRefused } : {}),
      };
    }),
  );

  // The whole socket is gated, not just the CLI half: `/internal/*` spawns
  // chats, fires notifications and edits jobs with the host user's authority
  // (spec/10 § The authority of a turn). `/healthz` carries none and is what a
  // service manager probes.
  app.decorateRequest('controlCaller', undefined);
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/healthz' || req.url.startsWith('/healthz?')) return;
    const header = req.headers.authorization;
    const bearer = header?.startsWith('Bearer ')
      ? header.slice('Bearer '.length).trim()
      : undefined;
    const caller =
      bearer !== undefined && isReplayBearer(bearer)
        ? deps.replays.take(bearer, req)
        : deps.localKey && bearer !== undefined
          ? callerFromBearer(bearer, deps)
          : undefined;
    if (!caller) {
      const reason = !deps.localKey
        ? 'local-key not configured'
        : bearer === undefined
          ? 'missing bearer'
          : 'bad key';
      req.log.warn(
        { url: req.url, method: req.method, reason },
        'control-ipc: refused unauthenticated call',
      );
      return reply.code(401).send({ error: reason });
    }
    req.controlCaller = caller;
  });
  // Once the body is read: tools that share a route are told apart by what they send it.
  app.addHook('preValidation', async (req) => {
    if (req.controlCaller?.kind !== 'chat') return;
    const { chatId } = req.controlCaller;
    const off = deps.daemon.disabledTools(chatId);
    if (off) refuseSwitchedOff(req, off);
    const limited = limitedTool(req);
    if (limited) kit.limit(`${limited}:${chatId}`);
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
