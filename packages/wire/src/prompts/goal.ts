// Goal judge prompts (BUILD-PLAN § 1, group "Goal judge"): the judge's instructions, the pieces the
// host adds around them, the `give_verdict` tool's text, and the nudge lines the goal runner sends
// the agent. Wording is carried across unchanged from `host/src/goalPrompt.ts`,
// `goalVerdictTool.ts`, `goalDraft.ts` and `chat/goalRunner.ts`; the golden prompts prove it.

import { sentToAll, sentToJudge } from './sent.js';
import type { PromptEntry } from './types.js';

const judge = (
  e: Pick<PromptEntry, 'id' | 'title' | 'default'> & Partial<PromptEntry>,
): PromptEntry => ({
  group: 'Goal judge',
  readBy: 'Read by the goal judge each time a chat with a goal stops',
  slots: [],
  sentTo: sentToJudge(),
  owner: 'patch',
  ...e,
});

export const GOAL_ENTRIES: readonly PromptEntry[] = [
  judge({
    id: 'goal.judge.core',
    title: 'Judge instructions',
    default: `You are judging whether a stated GOAL has been met by an ongoing agent chat.
You observe the chat; you cannot act on it, only judge it. You answer ONLY by calling the
give_verdict tool, once, after you have checked.

The goal is a standing instruction: the user wants it pushed along until it is actually done, and
has already said yes to doing it. So a turn that ends by asking whether to go ahead, offering
options, or waiting for confirmation of something the goal already asks for has NOT finished the work.

CHECK BEFORE YOU RULE, at every depth. What you are handed first is a summary.{tools} Do not rule from the agent's own words alone.

PRECEDENCE when instructions pull against each other:
1. An explicit instruction in the goal text itself (for example "don't stop for confirmations") wins.
2. Otherwise a checkpoint in a skill the agent is following (a step that says to stop and confirm
   with the user, wait for approval, or show something before going on) holds. An agent that has
   reached such a checkpoint is needs_you, not open: mark it needs_you and name the checkpoint. Telling
   it to go ahead past that step is wrong.
3. Only after those does the goal's general push to keep going apply.
Standing rules the user gave mid-chat ("plan first", "ask before X") are checkpoints of the same kind.`,
    slots: [
      {
        name: 'tools',
        meaning: 'the sentence about the read-only tools, when the judge has them',
        required: false,
      },
    ],
  }),
  judge({
    id: 'goal.judge.guidance',
    title: 'Judge: your extra guidance',
    default: '',
    allowEmpty: true,
    sentTo: sentToJudge('Only when you have written guidance'),
  }),
  judge({
    id: 'goal.judge.guidance-header',
    title: 'Judge: heading above your guidance',
    default: 'EXTRA GUIDANCE FROM THE USER (follows the rules above):',
    sentTo: sentToJudge('Only when you have written guidance'),
  }),
  judge({
    id: 'goal.judge.goals',
    title: 'Judge: the goals',
    default: `GOALS, in order:
{goals}`,
    slots: [
      {
        name: 'goals',
        meaning: 'the goal sequence, with the one being judged marked',
        required: true,
      },
    ],
  }),
  judge({
    id: 'goal.judge.statement',
    title: "Judge: the agent's last message",
    default: `THE AGENT'S LATEST MESSAGE (any blockers it states are given here):
{statement}`,
    slots: [{ name: 'statement', meaning: "the agent's latest message", required: true }],
  }),
  judge({
    id: 'goal.judge.scope',
    title: 'Judge: work outside the goals',
    default: `Judge the goal against the goals above. Work the user did not ask for is not unmet: if the agent reports a problem that lies outside the goals (for example a design bug a test turned up) and says it is leaving it, that does not make the goal open. If it names a blocker that stops the in-scope work and only the user can clear it, mark it needs_you with that blocker as the reason (impossible is only for a goal no one could ever meet), rather than open.`,
  }),
  judge({
    id: 'goal.judge.record',
    title: 'Judge: judge from the whole record',
    default: `Judge from the whole record: the goals above, the agent's latest message and, if you have it, the history file. Never say no work has been done when any of them shows work; say what is done and name only what remains. If everything left waits on an outside party (an approval, a reply, a delivery) and the agent has said so, that is a valid pause: mark it needs_you and name what is awaited, rather than open, and never tell the agent to repeat an outward-facing action already taken.`,
  }),

  // The `give_verdict` tool the judge answers through.
  judge({
    id: 'goal.verdict.tool',
    title: 'Verdict tool: description',
    default:
      'Give your ruling on the goal. Call this exactly once, after you have checked, and only then.',
  }),
  judge({
    id: 'goal.verdict.met',
    title: 'Verdict: met',
    default:
      'The goal is satisfied by what has actually happened, not by what the agent says it would do.',
  }),
  judge({
    id: 'goal.verdict.not-met',
    title: 'Verdict: not met',
    default: `Keep going. Give a short, actionable reason the agent should act on next. If it asked permission or offered options for work the goal already covers, say to go ahead and which way, without asking again.`,
  }),
  judge({
    id: 'goal.verdict.waiting',
    title: 'Verdict: waiting',
    default:
      'Nothing for the agent to do now: the work is waiting on something set up outside this chat (a wake, a watch, an agent, a build). Say what it is waiting for.',
  }),
  judge({
    id: 'goal.verdict.needs-you',
    title: 'Verdict: needs the user',
    default:
      'Nothing for the agent to do until the user acts: what is left is something only they can do, decide or approve. List each thing in asks.',
  }),
  judge({
    id: 'goal.verdict.asks',
    title: 'Verdict tool: what the user must do',
    default:
      'needs_you only: what the user must do, one short line each, clear to someone who has not read the chat.',
  }),
  judge({
    id: 'goal.judge.budget',
    title: 'Judge: its reading allowance is used up',
    default: 'You have read as much of this chat as one check allows. Rule on what you have.',
    readBy: 'Returned to the goal judge when a check has used its reading allowance',
  }),
  judge({
    id: 'goal.verdict.items',
    title: 'Verdict tool: the checklist',
    default:
      "The current goal's checklist. Name an item by its id; on a prose goal with no checklist yet, list its items by text.",
  }),
  judge({
    id: 'goal.verdict.item-id',
    title: 'Verdict tool: item id',
    default: "The item's id, as given.",
  }),
  judge({
    id: 'goal.verdict.item-mark',
    title: 'Verdict tool: item mark',
    default: `"done": {met}
"needs_you": {blocked}
"open": work remains that the agent can do.`,
    slots: [
      { name: 'met', meaning: 'what a met verdict means', required: false },
      { name: 'blocked', meaning: 'what a blocked verdict means', required: false },
    ],
  }),
  judge({
    id: 'goal.verdict.item-note',
    title: 'Verdict tool: item note',
    default: 'One short sentence on why the item has this mark.',
  }),
  judge({
    id: 'goal.verdict.ack',
    title: 'Verdict: reply to the judge',
    default: 'Recorded. Your answer is complete; stop now.',
    readBy: 'Returned to the goal judge when it has given its ruling',
  }),
  judge({
    id: 'goal.verdict.refused',
    title: 'Verdict: reply to a verdict that could not be read',
    default: 'Not recorded: {problem}. Call give_verdict again with that fixed.',
    slots: [{ name: 'problem', meaning: 'what was wrong with the call', required: true }],
    readBy: 'Returned to the goal judge when its give_verdict call could not be read',
  }),

  // Goal text the chat agent is sent, and the drafting one-shot.
  {
    id: 'goal.draft',
    group: 'Goal judge',
    title: 'Drafting a goal',
    readBy: 'Read by the small-job model when you ask Patch to write a goal from a chat',
    default: `The user has set this chat aside until its work is finished. Write the goal that says when that is: the outcome the user is waiting for, judged from the conversation below.

The goal is one sentence naming what must be true for the user to want the chat back, including what is handed to them at the end, e.g. "Get the supplier's quote and bring the user the buy/don't-buy decision". It covers the whole job, not just the step the agent is on now. No quotes, no markdown, no preamble.

Conversation:
{transcript}

Reply with ONLY the goal.`,
    slots: [{ name: 'transcript', meaning: 'the chat so far', required: true }],
    sentTo: sentToAll(),
    owner: 'patch',
  },
  {
    id: 'goal.nudge.not-met',
    group: 'Goal judge',
    title: 'Nudge: the goal is not met',
    readBy: 'Sent to the agent as its next turn when the judge rules the goal is not met',
    default: `[goal: not met]
Goal: {goal}

{reason}{check-in}`,
    slots: [
      { name: 'goal', meaning: 'the goal being judged', required: true },
      { name: 'reason', meaning: "the judge's reason", required: true },
      {
        name: 'check-in',
        meaning: 'the off-track line, on a check-in that found the work off track',
        required: false,
      },
    ],
    sentTo: sentToAll(),
    owner: 'patch',
  },
  {
    id: 'goal.nudge.next',
    group: 'Goal judge',
    title: 'Nudge: the next goal',
    readBy:
      'Sent to the agent as its next turn when the judge finds a goal complete and another follows',
    default: `[goal: complete]
Next goal: {goal}`,
    slots: [{ name: 'goal', meaning: 'the next goal, with its checklist', required: true }],
    sentTo: sentToAll(),
    owner: 'patch',
  },
];
