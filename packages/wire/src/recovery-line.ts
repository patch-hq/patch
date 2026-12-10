// The retired line a host once wrote when it recovered a turn. Records still hold
// it, so it parses; no surface draws it.

import { z } from 'zod';

export const RecoveryLine = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('retrying'),
      reason: z.enum(['error', 'overloaded', 'limit_lifted', 'manual', 'restart']),
      attempt: z.number().int().positive().optional(),
      of: z.number().int().positive().optional(),
    })
    .strict(),
  z.object({ kind: z.literal('interrupted') }).strict(),
]);
export type RecoveryLine = z.infer<typeof RecoveryLine>;

/** Whether a message is one of these retired lines (typed, or the words older records hold). Surfaces draw nothing for it. */
export function isRecoveryNotice(entry: {
  content?: string | undefined;
  recovery?: RecoveryLine | undefined;
}): boolean {
  return entry.recovery !== undefined || entry.content === recoveryLabel({ kind: 'interrupted' });
}

export function recoveryLabel(line: RecoveryLine): string {
  if (line.kind === 'interrupted') return 'Turn interrupted by restart';
  const n = line.attempt;
  switch (line.reason) {
    case 'error':
      return `Provider error, retrying (attempt ${n} of ${line.of})`;
    case 'overloaded':
      return `Provider overloaded, retrying (attempt ${n})`;
    case 'limit_lifted':
      return 'Usage limit lifted, retrying';
    case 'manual':
      return 'Retrying now';
    case 'restart':
      return 'Host restarted, retrying';
  }
}
