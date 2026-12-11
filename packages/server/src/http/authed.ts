import type { FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import { verifyDaemonKey, verifySurfaceCredential, type SurfaceKind } from '@patch/auth';
import type { Registry } from '../registry.js';

export interface AuthedCaller {
  accountId: string;
  surfaceId: string;
  surfaceKind: SurfaceKind;
  label: string;
  issuedAt: number;
}

/** The caller behind a request's bearer credential, or null when it is missing, invalid or revoked. */
export async function authenticate(
  req: FastifyRequest,
  registry: Registry,
): Promise<AuthedCaller | null> {
  const account = registry.getAccount();
  const header = req.headers.authorization;
  if (!account || !header?.startsWith('Bearer ')) return null;
  let claims;
  try {
    claims = await verifySurfaceCredential(header.slice('Bearer '.length).trim(), {
      userPublicKey: account.userPublicKey,
    });
  } catch {
    return null;
  }
  if (registry.isRevoked(claims.surface_id)) return null;
  return {
    accountId: account.accountId,
    surfaceId: claims.surface_id,
    surfaceKind: claims.surface_kind,
    label: claims.label,
    issuedAt: claims.iat,
  };
}

/** Sends the 401 every authenticated route answers with. */
export function replyUnauthenticated(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({ error: 'unauthenticated' });
}

/** Route handler that runs only for an authenticated caller; anyone else gets the 401. */
export function authed<R extends RouteGenericInterface = RouteGenericInterface>(
  registry: Registry,
  handler: (req: FastifyRequest<R>, reply: FastifyReply, auth: AuthedCaller) => unknown,
): (req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown> {
  return async (req, reply) => {
    const auth = await authenticate(req, registry);
    if (!auth) return replyUnauthenticated(reply);
    return handler(req, reply, auth);
  };
}

/** Whether the request carries a surface credential, or the key of a registered host that has not been replaced or revoked. */
async function isSurfaceOrHost(req: FastifyRequest, registry: Registry): Promise<boolean> {
  const account = registry.getAccount();
  const header = req.headers.authorization;
  if (!account || !header?.startsWith('Bearer ')) return false;
  const credential = header.slice('Bearer '.length).trim();
  try {
    const claims = await verifySurfaceCredential(credential, {
      userPublicKey: account.userPublicKey,
    });
    return !registry.isRevoked(claims.surface_id);
  } catch {
    try {
      const claims = await verifyDaemonKey(credential, { userPublicKey: account.userPublicKey });
      return (
        registry.registeredHostIds().includes(claims.daemon_id) &&
        !registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)
      );
    } catch {
      return false;
    }
  }
}

/** The host behind a request's daemon key, or null when it is missing, invalid, replaced or revoked. */
export async function authenticateHost(
  req: FastifyRequest,
  registry: Registry,
): Promise<string | null> {
  const account = registry.getAccount();
  const header = req.headers.authorization;
  if (!account || !header?.startsWith('Bearer ')) return null;
  try {
    const claims = await verifyDaemonKey(header.slice('Bearer '.length).trim(), {
      userPublicKey: account.userPublicKey,
    });
    return registry.registeredHostIds().includes(claims.daemon_id) &&
      !registry.isDaemonKeySuperseded(claims.daemon_id, claims.iat)
      ? claims.daemon_id
      : null;
  } catch {
    return null;
  }
}

/** Route handler that runs only for a registered host calling with its own key. */
export function hostAuthed<R extends RouteGenericInterface = RouteGenericInterface>(
  registry: Registry,
  handler: (req: FastifyRequest<R>, reply: FastifyReply, hostId: string) => unknown,
): (req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown> {
  return async (req, reply) => {
    const hostId = await authenticateHost(req, registry);
    if (hostId === null) return replyUnauthenticated(reply);
    return handler(req, reply, hostId);
  };
}

/**
 * Like `authed`, but a host may also call with its own key: a tool call running
 * on a host has no surface credential to present.
 */
export function authedOrHost<R extends RouteGenericInterface = RouteGenericInterface>(
  registry: Registry,
  handler: (req: FastifyRequest<R>, reply: FastifyReply) => unknown,
): (req: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown> {
  return async (req, reply) => {
    if (!(await isSurfaceOrHost(req, registry))) return replyUnauthenticated(reply);
    return handler(req, reply);
  };
}
