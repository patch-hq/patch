import type { FastifyRequest } from 'fastify';
import { CHECK_HEADER, CheckProof, type CheckRefusal } from '@patch/wire';
import type { SignedCaller } from '../caller/caller.js';
import type { CheckGate } from './gate.js';
import { CHECK_WORDS } from './words.js';

/** When a marked route needs the check: every call, or only a write that changes Sensitive actions. */
export type CheckWhen = 'always' | 'sensitive-actions';

export type CheckGuard = (
  req: FastifyRequest,
  caller: SignedCaller,
  when: CheckWhen,
  route: string,
) => Promise<CheckRefusal | undefined>;

const changesSensitiveActions = (body: unknown, now: string): boolean =>
  body !== null &&
  typeof body === 'object' &&
  'sensitiveActions' in body &&
  (body as { sensitiveActions: unknown }).sensitiveActions !== now;

/** What stands between a person's app and a route marked `checked` in the route table (`caller/routes.ts`). */
export function checkGuard(gate: CheckGate, sensitiveActions: () => string): CheckGuard {
  return async (req, caller, when, route) => {
    if (!gate.required()) return undefined;
    if (when === 'sensitive-actions' && !changesSensitiveActions(req.body, sensitiveActions())) {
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
