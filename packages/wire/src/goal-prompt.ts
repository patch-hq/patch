// The goal judge's settings (spec/04 § Goals). The judge's verdicts and what each
// means live in host code (the `give_verdict` tool), so no setting can remove
// them. Settings → Goals holds only optional extra guidance, empty by default.

/** The model that judges every chat's goal, whichever provider the chat itself runs on. */
export const DEFAULT_GOAL_MODEL = 'claude-sonnet-5-5';

/**
 * How far the judge trusts the agent (Settings → Goals).
 * The judge checks before it rules at every level; the level sets what it is
 * handed up front (1 the latest message, 2 the recent chat) and how far it goes
 * (3 checks every file and resource the work touched).
 */
export const GOAL_STRINGENCIES = [1, 2, 3] as const;
export type GoalStringency = (typeof GOAL_STRINGENCIES)[number];
export const DEFAULT_GOAL_STRINGENCY: GoalStringency = 2;
