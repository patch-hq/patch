// The line the host writes into a chat when it recovers a turn: retrying it, or
// finding it cut off by a restart (spec/12 § Continue). It is typed so every surface
// words it from the same place; `content` carries the same words for a surface that
// predates the field.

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

/** Whether a message is the line saying a restart cut the turn off: its typed form, or the words older records hold. */
export function isInterruption(entry: {
  content?: string | undefined;
  recovery?: RecoveryLine | undefined;
}): boolean {
  return entry.recovery
    ? entry.recovery.kind === 'interrupted'
    : entry.content === recoveryLabel({ kind: 'interrupted' });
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
