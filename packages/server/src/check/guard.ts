import type { FastifyRequest } from 'fastify';
import { CHECK_HEADER, CheckProof, type CheckRefusal } from '@patch/wire';
import type { SignedCaller } from '../caller/caller.js';
import type { CheckGate } from './gate.js';
import type { Now, Widening } from './widens.js';
import { CHECK_WORDS } from './words.js';

/** When a marked route needs the check: every call, or only a write that gives agents more (`check/widens.ts`). */
export type CheckWhen = 'always' | Widening;

export type CheckGuard = (
  req: FastifyRequest,
  caller: SignedCaller,
  when: CheckWhen,
  route: string,
) => Promise<CheckRefusal | undefined>;

/** What stands between a person's app and a route marked `checked` in the route table (`caller/routes.ts`). */
export function checkGuard(gate: CheckGate, now: () => Now): CheckGuard {
  return async (req, caller, when, route) => {
    if (!gate.required()) return undefined;
    if (
      when !== 'always' &&
      !when({ body: req.body, params: req.params as Record<string, string> }, now())
    ) {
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
