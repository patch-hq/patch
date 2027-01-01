import type { Use } from '@patch/wire/access';
import type { ControlDeps } from '../../src/control/deps.js';
import { ApprovalNeeded, AccessRefused } from '../../src/permission/asking.js';

export interface Asked {
  chatId: string;
  uses: Use[];
}

/**
 * The gate with a person who always gives the same answer, and what they were asked. `test/approval-gate.test.ts`
 * covers the real one.
 */
export function testGate(answer: 'approve' | 'deny' = 'deny'): ControlDeps['gate'] & {
  asked: Asked[];
} {
  const asked: Asked[] = [];
  const denied = () =>
    new AccessRefused({ error: 'approval_denied', message: 'The person said no.' });
  return {
    asked,
    async withApproval(_chatId, attempt) {
      try {
        return await attempt({});
      } catch (err) {
        if (!(err instanceof ApprovalNeeded)) throw err;
        if (answer === 'deny') throw denied();
        return attempt({ approvalId: err.need.approvalId });
      }
    },
    async run(chatId, work) {
      if (work.uses.length > 0) {
        asked.push({ chatId, uses: work.uses });
        if (answer === 'deny') throw denied();
      }
      return work.run();
    },
  };
}
