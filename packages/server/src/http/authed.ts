import type { FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import { AUTH_CLOSE_REASONS } from '@patch/wire';
import {
  isHostSide,
  type AuthedCaller,
  type KnownCaller,
  type SignedCaller,
} from '../caller/caller.js';
import type { Registry } from '../registry.js';

export type { AuthedCaller } from '../caller/caller.js';

type Handler<R extends RouteGenericInterface, C> = (
  req: FastifyRequest<R>,
  reply: FastifyReply,
  caller: C,
) => unknown;
type Route<R extends RouteGenericInterface> = (
  req: FastifyRequest<R>,
  reply: FastifyReply,
) => Promise<unknown>;

/** The route table admitted a caller this route's handler was not written for: the table and the route disagree. */
function mismatch(req: FastifyRequest): Error {
  return new Error(
    `${req.method} ${req.routeOptions.url} was reached by a ${req.caller.kind} caller its handler does not take`,
  );
}

/** Which handlers take a host, so the table and the routes can be held to each other when the server starts. */
const takesHost = new WeakMap<object, boolean>();

/** Whether a route's handler takes a host caller; undefined for one that reads the caller itself. */
export const handlerTakesHost = (handler: object): boolean | undefined => takesHost.get(handler);

/** Which handlers act for the very app or device that calls, so the table is held to keeping agents out of them. */
const ownSurface = new WeakSet<object>();
export const handlerIsOwnSurfaces = (handler: object): boolean => ownSurface.has(handler);

function taking<R extends RouteGenericInterface>(host: boolean, route: Route<R>): Route<R> {
  takesHost.set(route, host);
  return route;
}

/**
 * An `onRequest` hook for a route that takes a large body: anyone not signed in
 * gets the 401 before any of it is read. It reads the caller the authority hook
 * already derived (`caller/authority.ts`) and verifies nothing itself.
 */
export function refuseUnsigned<R extends RouteGenericInterface = RouteGenericInterface>(
  _registry: Registry,
): (req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown> {
  return async (req, reply) => {
    const { caller } = req;
    if (caller.kind !== 'public') return;
    return reply
      .code(401)
      .send({ error: caller.expired ? AUTH_CLOSE_REASONS.expired : 'unauthenticated' });
  };
}

/**
 * Handler for a route the table opens to surfaces and devices, and to an agent allowed to use it. The caller
 * is already verified and admitted (`caller/authority.ts`); this hands it over.
 */
export function authed<R extends RouteGenericInterface = RouteGenericInterface>(
  _registry: Registry,
  handler: Handler<R, AuthedCaller>,
): Route<R> {
  return taking(false, async (req, reply) => {
    const { caller } = req;
    if (isHostSide(caller) || caller.kind === 'public') throw mismatch(req);
    return handler(req, reply, caller);
  });
}

/** Handler for what a surface does as itself (its push token, its key, its own call): it is handed a caller with a record. */
export function surfaceAuthed<R extends RouteGenericInterface = RouteGenericInterface>(
  _registry: Registry,
  handler: Handler<R, SignedCaller>,
): Route<R> {
  const route = taking<R>(false, async (req, reply) => {
    const { caller } = req;
    if (caller.kind !== 'surface' && caller.kind !== 'device') throw mismatch(req);
    return handler(req, reply, caller);
  });
  ownSurface.add(route);
  return route;
}

/** Handler for a route the table opens to hosts only; it is handed the host's id, whether the host or one of its agents asks. */
export function hostAuthed<R extends RouteGenericInterface = RouteGenericInterface>(
  _registry: Registry,
  handler: Handler<R, string>,
): Route<R> {
  return taking(true, async (req, reply) => {
    const { caller } = req;
    if (caller.kind !== 'host' && caller.kind !== 'agent') throw mismatch(req);
    return handler(req, reply, caller.hostId);
  });
}

/** Handler for a route the table opens to more than one kind of caller: it is handed the caller and deals with each kind. */
export function called<R extends RouteGenericInterface = RouteGenericInterface>(
  handler: Handler<R, KnownCaller>,
): Route<R> {
  return taking(true, async (req, reply) => {
    const { caller } = req;
    if (caller.kind === 'public') throw mismatch(req);
    return handler(req, reply, caller);
  });
}
