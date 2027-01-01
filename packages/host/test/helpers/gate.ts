import { groupOf, type Use } from '@patch/wire/access';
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
export function testGate(
  answer: 'approve' | 'deny' = 'deny',
  /** Requests a person who says no still lets through, as a setting of Allow does. */
  allowed: readonly string[] = [],
  /** What the person set for a group, as the server applies it: Off refuses, Allow runs, Ask puts it to the person. */
  settings: Partial<Record<string, 'off' | 'ask' | 'allow'>> = {},
): ControlDeps['gate'] & {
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
        const set = work.uses.map((u) => settings[groupOf(u)]);
        if (set.includes('off'))
          throw new AccessRefused({ error: 'sensitive_off', message: 'The setting is off.' });
        const questioned = work.uses.filter((u) => (settings[groupOf(u)] ?? 'ask') === 'ask');
        if (answer === 'deny' && !questioned.every((u) => allowed.includes(u.request)))
          throw denied();
      }
      return work.run();
    },
  };
}
