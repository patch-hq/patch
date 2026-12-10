import type { FastifyReply, FastifyRequest, RouteGenericInterface } from 'fastify';
import { verifySurfaceCredential, type SurfaceKind } from '@patch/auth';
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
