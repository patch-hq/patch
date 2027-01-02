import type { AccessSetting } from '@patch/wire/access';

export type Verdict = 'allow' | 'ask' | 'off';

export interface Facts {
  /** What the request's group is set to. */
  setting: AccessSetting;
  /** The asking chat's own work: its lineage, or what a turn outside content still does unasked there. */
  own: boolean;
  /** The asking turn was started by outside content. */
  restricted: boolean;
  /** It asks whatever the group is set to. */
  every: boolean;
  /** A person allowed this group to the asking chat, in a turn of this kind. */
  level: boolean;
}

/** Whether an agent may do one thing (spec/10 § Agent access). */
export function decide({ setting, own, restricted, every, level }: Facts): Verdict {
  if (own) return 'allow';
  if (setting === 'off') return 'off';
  if (every) return 'ask';
  return level || (setting === 'allow' && !restricted) ? 'allow' : 'ask';
}

const STRICTEST: readonly Verdict[] = ['off', 'ask', 'allow'];

/** A request that needs several things is one question, answered as its strictest part. */
export const decideAll = (parts: readonly Facts[]): Verdict => {
  const verdicts = parts.map(decide);
  return STRICTEST.find((v) => verdicts.includes(v)) ?? 'allow';
};
