import type { FastifyInstance } from 'fastify';
import { verifySurfaceCredential } from '@patch/auth';
import { VOICE_APP_FORBIDDEN, voiceAppMayCall } from '@patch/wire';
import { routeOf } from '../logging.js';
import type { Registry } from '../registry.js';

/** The kind a bearer credential claims, read without trusting it; null when it is not a JWT. */
function claimedKind(header: string | undefined): { token: string; kind: unknown } | null {
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      surface_kind?: unknown;
    };
    return { token, kind: claims.surface_kind };
  } catch {
    return null;
  }
}

/**
 * Default deny for Patch Voice (spec/07 § Voice-only app). Runs on every request,
 * before any route's own auth, so it also covers routes that check the credential
 * themselves. The kind is read from the claims only to decide whether to verify;
 * what is enforced is the verified credential's kind, and a credential that does
 * not verify is left to the route to refuse.
 */
export function registerVoiceAppGuard(
  app: FastifyInstance,
  registry: Pick<Registry, 'getAccount' | 'isRevoked'>,
): void {
  app.addHook('onRequest', async (req, reply) => {
    const peek = claimedKind(req.headers.authorization);
    if (peek === null || peek.kind !== 'voice-app') return;
    const account = registry.getAccount();
    if (!account) return;
    let claims;
    try {
      claims = await verifySurfaceCredential(peek.token, {
        userPublicKey: account.userPublicKey,
        allowExpired: true,
      });
    } catch {
      return;
    }
    if (claims.surface_kind !== 'voice-app' || registry.isRevoked(claims.surface_id)) return;
    const route = req.routeOptions.url;
    if (voiceAppMayCall(req.method, route, req.url)) return;
    req.log.warn(
      { method: req.method, route: routeOf(req), surfaceId: claims.surface_id },
      'voice-only app refused',
    );
    return reply.code(403).send(VOICE_APP_FORBIDDEN);
  });
}
