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
    id: 'goal.judge.core-tools',
    title: 'Judge: the tools it has',
    default: ` You have read-only
tools (Read, Grep, Glob): read the chat's history file (it holds every message, tool call and tool
result, including any skill that was loaded) and the files in the working folder whenever what you
are about to rule depends on them.`,
    sentTo: sentToJudge('Not at trust strictness, where the judge has no tools'),
  }),
  judge({
    id: 'goal.judge.depth-full',
    title: 'Judge: how deep to check',
    default: `DEPTH: maximum. Open every file, path and resource the goal depends on or the agent mentions, and check in detail that it exists and does what the goal needs. Judge "met" only for what you have verified yourself; anything you could not check is open, and the reason says what to show.`,
    sentTo: sentToJudge('Only at full strictness'),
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
    id: 'goal.judge.appeal',
    title: 'Judge: answering an appeal',
    default: `The agent disputes the latest ruling on its goal. It says the right mark is the one named
below and gives an argument and evidence. Answer the appeal, not the goal in general:
- Check each piece of evidence yourself. A skill step, a user message or a tool result is only
  evidence if it really is in the history file (quote it back if so); a file is only evidence if you
  have read it. Evidence you cannot find counts for nothing.
- Apply the PRECEDENCE rules. A skill checkpoint it points to holds unless the goal text itself says
  otherwise.
- If the argument and evidence hold, give the mark the agent argued for. If not, give the mark
  you think is right. Either way the reason must respond to the argument and name the evidence you
  checked and what you found, because the agent reads it as your reply.`,
    readBy: 'Read by the goal judge when the agent appeals a ruling',
    sentTo: sentToJudge('Only when the agent appeals a ruling'),
  }),
  judge({
    id: 'goal.judge.appeal-record',
    title: 'Judge: the appeal in front of it',
    default: `THE RULING BEING APPEALED: {previous}
THE MARK THE AGENT SAYS ITEM {item} SHOULD HAVE: {mark}
ITS ARGUMENT: {argument}
ITS EVIDENCE:
{evidence}`,
    slots: [
      { name: 'previous', meaning: 'the ruling being appealed', required: true },
      { name: 'item', meaning: 'the id of the checklist item', required: true },
      { name: 'mark', meaning: 'the mark the agent argues for', required: true },
      { name: 'argument', meaning: "the agent's argument", required: true },
      { name: 'evidence', meaning: 'the evidence the agent cites, numbered', required: true },
    ],
    readBy: 'Read by the goal judge when the agent appeals a ruling',
    sentTo: sentToJudge('Only when the agent appeals a ruling'),
  }),
  judge({
    id: 'goal.judge.history-file',
    title: 'Judge: where the chat record is',
    default: `HISTORY FILE: {history file} holds this chat's whole record, oldest first. Read it (Read, Grep) when you need more than the summaries below.`,
    slots: [{ name: 'history file', meaning: 'the path of the chat record', required: true }],
    sentTo: sentToJudge('Not at trust strictness, where the judge has no tools'),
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
    id: 'goal.judge.background',
    title: 'Judge: background tasks',
    default: `BACKGROUND TASKS (verified by the host, not the agent):
{background}
If the agent says it is waiting on a monitor, background task, delegated agent or wake, that wait is only valid when one is listed above as running or pending. If none is, the wait is invalid: mark it open and tell the agent to check the finished task's output and carry on.`,
    slots: [
      {
        name: 'background',
        meaning: 'the tasks the host sees running or recently ended',
        required: true,
      },
    ],
  }),
  judge({
    id: 'goal.judge.ask',
    title: 'Judge: its question to the agent',
    default: `YOU ASKED THE AGENT: {ask}
Its latest message below is the answer.`,
    slots: [{ name: 'ask', meaning: "the judge's earlier question", required: true }],
    sentTo: sentToJudge('Only when the judge asked the agent a question'),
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
  judge({
    id: 'goal.judge.check-in',
    title: 'Judge: a check-in',
    default: `This is also a CHECK-IN. Besides the verdict, say whether the work is on track to meet the goal (onTrack and onTrackReason).`,
    sentTo: sentToJudge('Only on a check-in'),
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
    id: 'goal.verdict.blocked',
    title: 'Verdict: blocked',
    default: `The agent cannot go any further without something only the user can give or do (a decision, a credential, access, a physical action), or has reached a point where a skill or standing rule says to stop and confirm with the user. Name exactly what it needs. Not the same as asking permission for work the goal already covers: that is not_met.`,
  }),
  judge({
    id: 'goal.verdict.impossible',
    title: 'Verdict: impossible',
    default:
      'The goal cannot be satisfied by anyone; say why. Not the same as the agent being unwilling.',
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
    id: 'goal.verdict.item-text',
    title: 'Verdict tool: new item text',
    default: 'A new item, on a prose goal.',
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
    id: 'goal.verdict.title',
    title: 'Verdict tool: title',
    default: 'A short title for a prose goal.',
  }),
  judge({
    id: 'goal.verdict.needs-you',
    title: 'Verdict tool: what the user must do',
    default: 'What the user must do or supply, one line each, for items marked needs_you.',
  }),
  judge({
    id: 'goal.verdict.ask',
    title: 'Verdict tool: a question for the agent',
    default:
      'A question for the agent when you cannot rule without its answer; the next ruling reads its reply.',
    sentTo: sentToJudge('Not at trust strictness, where the judge may not ask'),
  }),
  judge({
    id: 'goal.verdict.on-track',
    title: 'Verdict tool: on or off track',
    default:
      '"on_track" when the work is making real progress towards the goal, "off_track" when it has drifted, is going in circles or is stuck.',
    sentTo: sentToJudge('Only on a check-in'),
  }),
  judge({
    id: 'goal.verdict.on-track-reason',
    title: 'Verdict tool: why on or off track',
    default: 'Why it is on or off track.',
    sentTo: sentToJudge('Only on a check-in'),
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
    id: 'goal.nudge.off-track',
    group: 'Goal judge',
    title: 'Nudge: the work is off track',
    readBy: 'Added to the nudge when a check-in finds the work off track',
    default: `

Check-in: off track. {reason}`,
    slots: [{ name: 'reason', meaning: "the judge's reason it is off track", required: true }],
    sentTo: sentToAll('Only when a check-in finds the work off track'),
    owner: 'patch',
  },
];
