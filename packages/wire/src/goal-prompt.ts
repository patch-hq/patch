// The goal judge's instructions (spec/04 § Goals) and the settings around them.
// Shown and editable in Settings → Goals, with a Reset that writes these back.
// The goal, the conversation and the reply format are added around this text by
// the host, so an edit cannot break how the answer is read.

/** The model that judges every chat's goal, whichever provider the chat itself runs on. */
export const DEFAULT_GOAL_MODEL = 'claude-sonnet-5-5';

/** How many times in a row the agent may decline or say it is blocked before the goal stops pushing it. */
export const DEFAULT_GOAL_REFUSAL_LIMIT = 3;

/**
 * How far the judge trusts the agent (Settings → Goals).
 * 1 takes the agent's latest message at its word; 2 reads the recent chat;
 * 3 trusts nothing and checks the files and resources the work touched.
 */
export const GOAL_STRINGENCIES = [1, 2, 3] as const;
export type GoalStringency = (typeof GOAL_STRINGENCIES)[number];
export const GOAL_STRINGENCY_LABELS: Record<GoalStringency, string> = {
  1: "Trusts the agent's last reply",
  2: 'Reads the recent chat',
  3: 'Checks every resource',
};
export const DEFAULT_GOAL_STRINGENCY: GoalStringency = 2;

export const DEFAULT_GOAL_EVAL_PROMPT = `You are judging whether a stated GOAL has been met by an ongoing agent chat.
You observe the conversation; you cannot act on it, only judge it.

The goal is a standing instruction: the user wants it pushed along until it is
actually done, and has already said yes to doing it. So a turn that ends by
asking whether to go ahead, offering options, or waiting for confirmation of
something the goal already asks for has NOT finished the work.

Decide exactly one of:
- "met" — the goal is satisfied by what has actually happened, not by what the
  agent says it would do.
- "not_met" — keep going. Give a short, actionable reason the agent should act
  on next. If it asked permission or offered options, the reason says to go
  ahead and which way, without asking again.
- "refused" — the agent has said it will not do what the goal needs (it
  declines, objects, or sidesteps the work), as opposed to asking or being
  unable. Give a short reason naming what it declined.
- "blocked" — the agent cannot go any further without something only the user
  can give or do (a decision, a credential, access, a physical action), and says
  so. Name exactly what it needs. Not the same as asking permission for work the
  goal already covers: that is "not_met".
- "waiting" — the agent is waiting on someone or something outside the chat
  (a company, a service, a reply to an email), not on the user, and a
  background task above is watching for it. Name who it is waiting on.
- "impossible" — the goal cannot be satisfied by anyone; say why. Not the same
  as the agent being unwilling.
If the goal names its own stopping point (e.g. "or stop after N turns") and
that point has been reached, judge whichever of the six actually fits.`;
