import type { FastifyRequest } from 'fastify';
import {
  CHECK_HEADER,
  CheckProof,
  PROTECTED_SETTING_PATHS,
  type CheckRefusal,
  type SharedSettings,
} from '@patch/wire';
import type { SignedCaller } from '../caller/caller.js';
import type { CheckGate } from './gate.js';
import { CHECK_WORDS } from './words.js';

/** When a marked route needs the check: every call, or only a write that changes what agents may do. */
export type CheckWhen = 'always' | 'protected-settings';

export type CheckGuard = (
  req: FastifyRequest,
  caller: SignedCaller,
  when: CheckWhen,
  route: string,
) => Promise<CheckRefusal | undefined>;

const changesProtected = (body: unknown, now: SharedSettings): boolean => {
  if (body === null || typeof body !== 'object') return false;
  const asked = body as Record<string, unknown>;
  const held = now as Record<string, unknown>;
  return PROTECTED_SETTING_PATHS.some((path) => path in asked && asked[path] !== held[path]);
};

/** What stands between a person's app and a route marked `checked` in the route table (`caller/routes.ts`). */
export function checkGuard(gate: CheckGate, settings: () => SharedSettings): CheckGuard {
  return async (req, caller, when, route) => {
    if (!gate.required()) return undefined;
    if (when === 'protected-settings' && !changesProtected(req.body, settings())) {
      return undefined;
    }
    const header = req.headers[CHECK_HEADER];
    let proof;
    if (typeof header === 'string') {
      try {
        proof = CheckProof.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')));
      } catch {
        return { error: 'check_failed', message: CHECK_WORDS.check_failed };
      }
    }
    const checked = await gate.verify(
      caller.surfaceId,
      {
        for: 'route',
        value: {
          method: req.method,
          route,
          params: req.params ?? {},
          query: req.query ?? {},
          body: req.body ?? null,
        },
      },
      proof,
    );
    return checked === 'ok' ? undefined : checked;
  };
}
