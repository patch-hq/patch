import { goalTitle, type GoalStrictness, type GoalView } from '@patch/wire';
import type { GoalAppeal, GoalEvalInput } from './goalEvalTypes.js';

/** What the judge is told about how far to go. */
function stringencySection(strictness: GoalStrictness): string[] {
  if (strictness === 'full')
    return [
      'DEPTH: maximum. Open every file, path and resource the goal depends on or the agent mentions, ' +
        'and check in detail that it exists and does what the goal needs. Judge "met" only for what ' +
        'you have verified yourself; anything you could not check is open, and the reason says what to show.',
      '',
    ];
  return [];
}

/**
 * The fixed core of the judge's instructions. Lives in code, not in Settings, so
 * a saved edit can never drop it; Settings → Goals only adds guidance after it.
 * The sentence about read-only tools and the history file is sent only when the
 * judge has them: not at `trust` strictness, where it runs with no tools.
 */
export function judgeCore(strictness: GoalStrictness): string {
  return `${JUDGE_CORE_START}${strictness === 'trust' ? '' : JUDGE_TOOLS_SENTENCE}${JUDGE_CORE_END}`;
}

const JUDGE_CORE_START = `You are judging whether a stated GOAL has been met by an ongoing agent chat.
You observe the chat; you cannot act on it, only judge it. You answer ONLY by calling the
give_verdict tool, once, after you have checked.

The goal is a standing instruction: the user wants it pushed along until it is actually done, and
has already said yes to doing it. So a turn that ends by asking whether to go ahead, offering
options, or waiting for confirmation of something the goal already asks for has NOT finished the work.

CHECK BEFORE YOU RULE, at every depth. What you are handed first is a summary.`;

const JUDGE_TOOLS_SENTENCE = ` You have read-only
tools (Read, Grep, Glob): read the chat's history file (it holds every message, tool call and tool
result, including any skill that was loaded) and the files in the working folder whenever what you
are about to rule depends on them.`;

const JUDGE_CORE_END = ` Do not rule from the agent's own words alone.

PRECEDENCE when instructions pull against each other:
1. An explicit instruction in the goal text itself (for example "don't stop for confirmations") wins.
2. Otherwise a checkpoint in a skill the agent is following (a step that says to stop and confirm
   with the user, wait for approval, or show something before going on) holds. An agent that has
   reached such a checkpoint is needs_you, not open: mark it needs_you and name the checkpoint. Telling
   it to go ahead past that step is wrong.
3. Only after those does the goal's general push to keep going apply.
Standing rules the user gave mid-chat ("plan first", "ask before X") are checkpoints of the same kind.`;

/** The agent's dispute of a ruling, for the judge to answer specifically. */
export const APPEAL_PROMPT = `The agent disputes the latest ruling on its goal. It says the right mark is the one named
below and gives an argument and evidence. Answer the appeal, not the goal in general:
- Check each piece of evidence yourself. A skill step, a user message or a tool result is only
  evidence if it really is in the history file (quote it back if so); a file is only evidence if you
  have read it. Evidence you cannot find counts for nothing.
- Apply the PRECEDENCE rules. A skill checkpoint it points to holds unless the goal text itself says
  otherwise.
- If the argument and evidence hold, give the mark the agent argued for. If not, give the mark
  you think is right. Either way the reason must respond to the argument and name the evidence you
  checked and what you found, because the agent reads it as your reply.`;

function guidanceSection(guidance: string): string[] {
  const g = guidance.trim();
  return g === '' ? [] : ['EXTRA GUIDANCE FROM THE USER (follows the rules above):', g, ''];
}

function historySection(input: GoalEvalInput): string[] {
  return input.historyFile
    ? [
        `HISTORY FILE: ${input.historyFile} holds this chat's whole record, oldest first. Read it (Read, Grep) when you need more than the summaries below.`,
        '',
      ]
    : [];
}

/** The goal sequence as written, each item with its id and the judge's last mark on it. */
export function renderGoals(goals: readonly GoalView[], current: number): string {
  return goals
    .map((goal, g) => {
      const head = `${g + 1}. ${goalTitle(goal)}${g === current ? '  <- the goal you are judging' : ''}${goal.outcome ? ` (${goal.outcome})` : ''}`;
      const body = goal.kind === 'prose' ? goal.text : '';
      const items =
        goal.items.length > 0
          ? goal.items.map(
              (i) => `   - [${i.mark}] ${i.text} (id ${i.id})${i.note ? ` — ${i.note}` : ''}`,
            )
          : g === current && goal.kind === 'prose'
            ? ['   (no checklist yet: list its items, by text, in your ruling)']
            : [];
      return [head, ...(body ? [`   ${body}`] : []), ...items].join('\n');
    })
    .join('\n');
}

function appealSection(appeal: GoalAppeal): string[] {
  const evidence = appeal.evidence
    .map((e, i) => `${i + 1}. [${e.kind}] ${e.where}${e.quote ? `\n   Quote: ${e.quote}` : ''}`)
    .join('\n');
  return [
    APPEAL_PROMPT,
    '',
    `THE RULING BEING APPEALED: ${appeal.previous}`,
    `THE MARK THE AGENT SAYS ITEM ${appeal.itemId} SHOULD HAVE: ${appeal.mark}`,
    `ITS ARGUMENT: ${appeal.argument}`,
    'ITS EVIDENCE:',
    evidence,
    '',
  ];
}

export function buildPrompt(input: GoalEvalInput, guidance: string): string {
  return [
    judgeCore(input.strictness),
    '',
    ...guidanceSection(guidance),
    ...(input.appeal ? appealSection(input.appeal) : []),
    ...historySection(input),
    'GOALS, in order:',
    renderGoals(input.goals, input.current),
    '',
    'BACKGROUND TASKS (verified by the host, not the agent):',
    input.background,
    'If the agent says it is waiting on a monitor, background task, delegated agent or wake, that wait is only valid ' +
      'when one is listed above as running or pending. If none is, the wait is invalid: mark it open and tell ' +
      "the agent to check the finished task's output and carry on.",
    '',
    ...(input.ask
      ? [`YOU ASKED THE AGENT: ${input.ask}`, 'Its latest message below is the answer.', '']
      : []),
    "THE AGENT'S LATEST MESSAGE (any blockers it states are given here):",
    input.agentStatement,
    '',
    'Judge the goal against the goals above. Work the user did not ask for is not unmet: ' +
      'if the agent reports a problem that lies outside the goals (for example a design bug a ' +
      'test turned up) and says it is leaving it, that does not make the goal open. ' +
      'If it names a blocker that stops the in-scope work and only the user can clear it, ' +
      'mark it needs_you with that blocker as the reason (impossible is only for a goal no one could ever meet), rather than open.',
    '',
    "Judge from the whole record: the goals above, the agent's latest message and, if you have it, the history file. " +
      'Never say no work has been done when any of them shows work; say what is done and name only what remains. ' +
      'If everything left waits on an outside party (an approval, a reply, a delivery) and the agent has said so, ' +
      'that is a valid pause: mark it needs_you and name what is awaited, rather than open, and never tell the agent to repeat an outward-facing action already taken.',
    '',
    ...stringencySection(input.strictness),
    ...(input.checkIn
      ? [
          'This is also a CHECK-IN. Besides the verdict, say whether the work is on track to meet the goal (onTrack and onTrackReason).',
          '',
        ]
      : []),
  ].join('\n');
}
