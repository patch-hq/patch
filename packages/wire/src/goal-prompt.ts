// The goal judge's settings (spec/04 § Goals). The judge's verdicts and what each
// means live in host code (the `give_verdict` tool), so no setting can remove
// them. Settings → Goals holds the judge's model and optional extra guidance.

/** The model that judges every chat's goal, whichever provider the chat itself runs on. */
export const DEFAULT_GOAL_MODEL = 'claude-sonnet-5-5';
