import type { SensitiveActionsMode } from '@patch/wire';

export type Verdict = 'allow' | 'ask' | 'off';

export interface Facts {
  mode: SensitiveActionsMode;
  /** It asks whatever is always allowed. */
  everyTime: boolean;
  /** The asking turn was started by outside content. */
  restricted: boolean;
  /** A person always allowed this area in the asking chat. */
  allowed: boolean;
  /** It reaches only chats the asking chat always reaches. */
  inLineage: boolean;
}

/** Whether an agent may do one sensitive thing (spec/10 § Callers). */
export function decide({ mode, everyTime, restricted, allowed, inLineage }: Facts): Verdict {
  if (inLineage) return 'allow';
  if (mode === 'off') return 'off';
  if (everyTime || restricted) return 'ask';
  return allowed || mode === 'always' ? 'allow' : 'ask';
}

const STRICTEST: readonly Verdict[] = ['off', 'ask', 'allow'];

/** A request that needs several things is one question, answered as its strictest part. */
export const decideAll = (parts: readonly Facts[]): Verdict => {
  const verdicts = parts.map(decide);
  return STRICTEST.find((v) => verdicts.includes(v)) ?? 'allow';
};
