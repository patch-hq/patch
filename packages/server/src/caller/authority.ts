// The one place a request is admitted or refused. The caller is derived once
// from the Authorization header and judged against the route table on the
// route Fastify matched, so an encoded path is judged as the route it reaches.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AUTH_CLOSE_REASONS,
  NEEDS_PERSON_ERROR,
  VOICE_APP_FORBIDDEN,
  agentsControlChatsOff,
  hostOnlyRefusal,
  needsPerson,
} from '@patch/wire';
import { chatInAddress } from '../chat-id.js';
import { signedIn } from '../edge/index.js';
import { handlerTakesHost } from '../http/authed.js';
import { routeOf } from '../logging.js';
import type { ReachGate } from '../reach-gate.js';
import type { Registry } from '../registry.js';
import {
  deriveCaller,
  InternalCallers,
  isHostSide,
  isVoiceOnly,
  type AgentCaller,
  type Caller,
  type Scope,
} from './caller.js';
import { ROUTES, type RouteAccess } from './routes.js';

declare module 'fastify' {
  interface FastifyRequest {
    caller: Caller;
  }
}

/** The table's key for a route. HEAD is answered by the GET route, so it follows GET. */
export function routeKey(method: string, route: string): string {
  return `${method === 'HEAD' ? 'GET' : method} ${route}`;
}

/**
 * Who may call a route: its own entry, or the entry of the nearest `/*` above
 * it. A static directory registers one route per file it holds, and the `/*`
 * entry for the directory is what covers them.
 */
export function accessOf(method: string, route: string): RouteAccess | undefined {
  const table = ROUTES as Record<string, RouteAccess | undefined>;
  const own = table[routeKey(method, route)];
  if (own !== undefined) return own;
  // Stops above the root: no `/*` entry can cover the whole server.
  for (let cut = route.lastIndexOf('/'); cut > 0; cut = route.lastIndexOf('/', cut - 1)) {
    const covering = table[routeKey(method, `${route.slice(0, cut)}/*`)];
    if (covering !== undefined) return covering;
  }
  return undefined;
}

const registered = new WeakMap<FastifyInstance, Set<string>>();

/** The table keys of every route registered on a server, so a test can find a table entry no route answers to. */
export function registeredRoutes(app: FastifyInstance): ReadonlySet<string> {
  const seen = registered.get(app);
  if (!seen) throw new Error('registerCallerAuthority was not called on this server');
  return seen;
}

/** The refusal for a caller whose scopes the matched route does not accept. */
export function replyForbidden(req: FastifyRequest, reply: FastifyReply): FastifyReply {
  const { caller } = req;
  const route = routeKey(req.method, routeOf(req));
  req.log.warn({ route, caller: caller.kind }, 'caller refused');
  if (isHostSide(caller)) return reply.code(403).send(needsPerson(route));
  if (isVoiceOnly(caller)) return reply.code(403).send(VOICE_APP_FORBIDDEN);
  if (caller.kind === 'surface' && caller.surfaceKind === 'terminal') {
    const access = accessOf(req.method, routeOf(req));
    if (access !== 'public' && access?.some((scope) => scope === 'mint' || scope === 'person')) {
      return reply.code(403).send({
        error: NEEDS_PERSON_ERROR,
        message: `${route} needs a person in the Patch app: a CLI sign-in cannot do this`,
      });
    }
  }
  return reply.code(403).send({ error: 'forbidden' });
}

/** Why an agent may not use a route its scopes open: what it acts on is out of the agent's reach. */
async function outOfReach(
  req: FastifyRequest,
  caller: AgentCaller,
  access: readonly Scope[],
  gate: ReachGate | undefined,
): Promise<string | null> {
  if (!gate) throw new Error('an agent called before the server knew what agents may reach');
  const action = routeKey(req.method, routeOf(req));
  if (access.includes('agent:account') && !gate.switchOn()) {
    return agentsControlChatsOff(`${action}, which acts on the whole account,`);
  }
  if (access.includes('agent:chat')) {
    const chatId = chatInAddress(req);
    if (chatId === undefined) throw new Error(`${action} names no chat for an agent to reach`);
    if (!(await gate.mayReach(caller.chatId, caller.hostId, chatId))) {
      return agentsControlChatsOff(`${action} on chat ${chatId}`);
    }
  }
  return null;
}

/**
 * Puts the caller on every request and refuses the ones the route table does
 * not admit. Registered before any route, so it sees each one registered: the
 * server does not become ready while a route has no entry in the table.
 */
export function registerCallerAuthority(app: FastifyInstance, registry: Registry): InternalCallers {
  const internal = new InternalCallers();
  const seen = new Set<string>();
  const takesNoHost = new Set<string>();
  registered.set(app, seen);

  app.decorateRequest('caller');
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      const key = routeKey(method, route.url);
      seen.add(key);
      if (handlerTakesHost(route.handler) === false) takesNoHost.add(key);
    }
  });
  app.addHook('onReady', async () => {
    const refusing = [...takesNoHost].filter((key) => {
      const [method, route] = key.split(' ') as [string, string];
      const access = accessOf(method, route);
      return access !== undefined && access !== 'public' && access.includes('host');
    });
    if (refusing.length > 0) {
      throw new Error(
        `packages/server/src/caller/routes.ts admits a host to ${refusing.join(', ')}, whose handler takes none: ` +
          'write it with `called` or `hostAuthed`, or take `host` out of its line.',
      );
    }
    const unlisted = [...seen].filter((key) => {
      const [method, route] = key.split(' ') as [string, string];
      return accessOf(method, route) === undefined;
    });
    if (unlisted.length === 0) return;
    throw new Error(
      `${unlisted.length} route(s) have no entry saying who may call them. ` +
        unlisted
          .map((key) => `Add \`'${key}': [...]\` to packages/server/src/caller/routes.ts.`)
          .join(' '),
    );
  });
  app.addHook('onRequest', async (req, reply) => {
    const caller = await deriveCaller(req.headers.authorization, registry, internal);
    req.caller = caller;
    // A relayed device that shows a credential keeps its place in the tunnel.
    if (caller.kind !== 'public') signedIn(req.peer);
    const route = req.routeOptions.url;
    // No route matched: the not-found handler answers.
    if (route === undefined) return;
    const allowed = accessOf(req.method, route);
    if (allowed === 'public') return;
    if (caller.kind === 'public') {
      return reply
        .code(401)
        .send({ error: caller.expired ? AUTH_CLOSE_REASONS.expired : 'unauthenticated' });
    }
    if (!allowed?.some((scope) => caller.scopes.includes(scope))) {
      // What a person may do from any host's command line is refused to an agent by saying so.
      return caller.kind === 'agent' && allowed?.includes('host')
        ? reply.code(403).send(hostOnlyRefusal(routeKey(req.method, route)))
        : replyForbidden(req, reply);
    }
    if (caller.kind !== 'agent') return;
    const message = await outOfReach(req, caller, allowed, internal.gate);
    if (message !== null) return reply.code(403).send({ error: 'forbidden', message });
  });
  return internal;
}
