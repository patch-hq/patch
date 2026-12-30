// The one place a request is admitted or refused. The caller is derived once
// from the Authorization header and judged against the route table on the
// route Fastify matched, so an encoded path is judged as the route it reaches.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AUTH_CLOSE_REASONS,
  NEEDS_PERSON_ERROR,
  NEEDS_PROOF_ERROR,
  VOICE_APP_FORBIDDEN,
  needsPerson,
} from '@patch/wire';
import { signedIn } from '../edge/index.js';
import { handlerIsOwnSurfaces, handlerTakesHost } from '../http/authed.js';
import { LOCAL_ADMIN_HEADER } from '../local-admin.js';
import { routeOf } from '../logging.js';
import type { Registry } from '../registry.js';
import { sameSecret } from '../same-secret.js';
import {
  deriveCaller,
  InternalCallers,
  isHostSide,
  isPersonsApp,
  isVoiceOnly,
  stillIn,
  type Caller,
  type Scope,
} from './caller.js';
import { proofOf } from './device-proof.js';
import { askInterface } from '../permissions/subjects/chats.js';
import { ROUTES, STATED, type AgentRoute, type RouteAccess } from './routes.js';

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

/** Whether the table opens this route to a host. */
export const admitsHost = (access: RouteAccess | undefined): boolean =>
  access !== undefined && access !== 'public' && withStance(access).scopes.includes('host');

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
  const needsProof = {
    error: NEEDS_PROOF_ERROR,
    message: `${route} needs proof that this is the device that signed in: check its clock is right, or sign in again`,
  };
  if (caller.kind === 'device' && caller.unproved) return reply.code(403).send(needsProof);
  if (caller.kind === 'surface' && !isPersonsApp(caller)) {
    const access = accessOf(req.method, routeOf(req));
    if (
      access !== undefined &&
      access !== 'public' &&
      withStance(access).scopes.some((scope) => scope === 'mint' || scope === 'person')
    ) {
      if (caller.unproved) return reply.code(403).send(needsProof);
      return reply.code(403).send({
        error: NEEDS_PERSON_ERROR,
        message: `${route} needs a person in the Patch app: a CLI or local sign-in cannot do this`,
      });
    }
  }
  return reply.code(403).send({ error: 'forbidden' });
}

/** An entry as its two halves. A plain list is a part of Patch made for a person, and an agent asks for it as that. */
const withStance = (access: Exclude<RouteAccess, 'public'>): AgentRoute => {
  if (access === 'local') return { scopes: [], agent: 'never' };
  return 'agent' in access ? access : { scopes: access, agent: askInterface };
};

const LOCAL_ONLY = {
  error: 'local_secret_required',
  message:
    "This is done on the machine the server runs on, at the server's own address there, with its local-admin secret. Run `patch-server pair` there (in a container: `node dist/scripts/pair.js`).",
};

/**
 * Puts the caller on every request and refuses the ones the route table does
 * not admit. Registered before any route, so it sees each one registered: the
 * server does not become ready while a route has no entry in the table.
 * `localAdmin` reads the local-admin secret; without it, every `'local'` route is shut.
 */
export function registerCallerAuthority(
  app: FastifyInstance,
  registry: Registry,
  localAdmin?: () => string,
): InternalCallers {
  const internal = new InternalCallers();
  const seen = new Set<string>();
  const takesNoHost = new Set<string>();
  const ownSurface = new Set<string>();
  registered.set(app, seen);

  app.decorateRequest('caller');
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      const key = routeKey(method, route.url);
      seen.add(key);
      if (handlerTakesHost(route.handler) === false) takesNoHost.add(key);
      if (handlerIsOwnSurfaces(route.handler)) ownSurface.add(key);
    }
  });
  app.addHook('onReady', async () => {
    const refusing = [...takesNoHost].filter((key) => {
      const [method, route] = key.split(' ') as [string, string];
      return admitsHost(accessOf(method, route));
    });
    if (refusing.length > 0) {
      throw new Error(
        `packages/server/src/caller/routes.ts admits a host to ${refusing.join(', ')}, whose handler takes none: ` +
          'write it with `called` or `hostAuthed`, or take `host` out of its line.',
      );
    }
    const open = [...ownSurface].filter((key) => {
      const [method, route] = key.split(' ') as [string, string];
      const access = accessOf(method, route);
      return access !== undefined && access !== 'public' && withStance(access).agent !== 'never';
    });
    if (open.length > 0) {
      throw new Error(
        `packages/server/src/caller/routes.ts opens ${open.join(', ')} to agents, whose handler acts for the ` +
          'surface that calls: write it as `asItsOwnSurface([...])`, or its handler with `authed`.',
      );
    }
    const unstated = Object.entries<RouteAccess>(ROUTES).filter(
      ([, access]) =>
        typeof access !== 'string' &&
        !('agent' in access) &&
        STATED.some((scope) => (access as readonly Scope[]).includes(scope)),
    );
    if (unstated.length > 0) {
      throw new Error(
        `packages/server/src/caller/routes.ts admits a host or a person to ${unstated.map(([key]) => key).join(', ')} ` +
          "without saying what an agent may do there: write it as `agent([...], 'never')` or with a subject.",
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
  const refuseUnlessLocal = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | undefined> => {
    // Both, always: a proxy here that adds no forwarding header passes for a program on this machine.
    const shown = req.headers[LOCAL_ADMIN_HEADER];
    if (req.peer.here && localAdmin && sameSecret(localAdmin(), shown)) return undefined;
    req.log.warn({ route: routeOf(req), peer: req.peer }, 'local-admin request refused');
    return reply.code(401).send(LOCAL_ONLY);
  };
  app.addHook('onRequest', async (req, reply) => {
    const caller = await deriveCaller(req.headers.authorization, registry, internal, proofOf(req));
    req.caller = caller;
    // A relayed device that shows a credential keeps its place in the tunnel.
    if (caller.kind !== 'public') signedIn(req.peer);
    const route = req.routeOptions.url;
    // No route matched: the not-found handler answers.
    if (route === undefined) return;
    const allowed = accessOf(req.method, route);
    if (allowed === 'public') return;
    // An agent holds no scope of its own: what it may do is decided once its body is read.
    if (caller.kind === 'agent') return;
    if (allowed === 'local') return refuseUnlessLocal(req, reply);
    if (caller.kind === 'public') {
      return reply
        .code(401)
        .send({ error: caller.expired ? AUTH_CLOSE_REASONS.expired : 'unauthenticated' });
    }
    if (!allowed || !withStance(allowed).scopes.some((scope) => caller.scopes.includes(scope))) {
      return replyForbidden(req, reply);
    }
  });
  // After the body is parsed, so that what is judged is what the handler is given, and the caller is held to
  // what it may do now: a slow body can outlast the credential it was sent with.
  app.addHook('preHandler', async (req, reply) => {
    const { caller } = req;
    const route = req.routeOptions.url;
    if (route === undefined) return;
    const access = accessOf(req.method, route);
    if (access === 'public') return;
    if (caller.kind === 'agent') {
      if (!access || !internal.judge)
        throw new Error(`nothing decides ${req.method} ${route} for an agent`);
      const verdict = await internal.judge(req, caller, withStance(access));
      if ('refusal' in verdict) return reply.code(verdict.status).send(verdict.refusal);
      req.caller = verdict.caller;
      if (verdict.query !== undefined) req.query = verdict.query;
      if (verdict.body !== undefined) req.body = verdict.body;
    } else if (access === 'local') return refuseUnlessLocal(req, reply);
    if (caller.kind !== 'public' && !stillIn(caller, registry)) {
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    if (!access) return;
    const { check } = withStance(access);
    const asked = req.caller;
    if (check !== undefined && asked.kind === 'surface' && isPersonsApp(asked)) {
      if (!internal.check) throw new Error(`nothing checks ${req.method} ${route}`);
      const refusal = await internal.check(req, asked, check, routeKey(req.method, route));
      if (refusal) return reply.code(403).send(refusal);
    }
  });
  return internal;
}
