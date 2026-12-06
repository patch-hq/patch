// AI goal evaluator (spec/04 § Goals).
//
// After a turn settles on a chat with an active goal, a one-shot query judges
// the goal's condition against the chat and ANSWERS BY CALLING A TOOL,
// `give_verdict`, whose schema holds the verdicts and what each means:
// `not_met` (another turn follows, guided by the reason), `refused` (the agent
// declined; another turn follows, until it has declined too often), `blocked`
// (it cannot go on without the user), `waiting` (an outside party has to act
// and a watch is running), `met` (the goal clears) or `impossible` (the goal
// clears, the chat needs the user). The definitions live here in code, so no
// edit to Settings can remove them; Settings → Goals adds optional guidance on
// top. The judge always checks before it rules: it is handed the usual context
// and may read the chat's full history file and the chat's folder. The agent
// can appeal a ruling (`appeal`); the judge answers it specifically.
//
// One model judges every chat, whichever provider the chat itself runs on: the
// judge reads a transcript, so it has nothing to do with the chat's model, and
// it is chosen in Settings → Goals.
//
// NO FALLBACK: any failure — no credential, SDK error, timeout, no verdict
// given — resolves to null and the host leaves the goal exactly as it was,
// logged; the next turn's settle tries again.

import {
  DEFAULT_GOAL_MODEL,
  DEFAULT_GOAL_STRINGENCY,
  isEndpointModel,
  tailCodePoints,
} from '@patch/wire';
import type { GoalStringency } from '@patch/wire';
import { sdkCredential, type AnswerTool, type SdkBackend } from './sdkBackend.js';
import type { OAuthCheckResult } from './hostOptions.js';
import type { Logger } from 'pino';
import { cutAt } from './textClean.js';

/** The judge model until Settings names another. */
export const GOAL_EVAL_MODEL = DEFAULT_GOAL_MODEL;

/** Abort a hung evaluator call so it never leaks a warm SDK query. The judge reads files over several steps, so it gets minutes. */
const GOAL_EVAL_TIMEOUT_MS = 180_000;

/** The in-process tool server the verdict tool is offered through. */
const JUDGE_SERVER = 'goaljudge';

/** Hard cap on the returned reason — a safety bound only; the chat shows the whole reason. */
const MAX_REASON_LEN = 2000;

export type GoalVerdict = 'met' | 'not_met' | 'refused' | 'blocked' | 'waiting' | 'impossible';

export type GoalOnTrack = 'on_track' | 'off_track';

export interface GoalEvalResult {
  verdict: GoalVerdict;
  reason: string;
  /** Present only when the evaluation was a check-in (`GoalEvalInput.checkIn`). */
  onTrack?: GoalOnTrack;
  /** Why the goal is on or off track; present with `onTrack`. */
  onTrackReason?: string;
}

export interface GoalEvalInput {
  chatId: string;
  condition: string;
  /** Rendered `role: content` transcript, oldest first, already bounded by the caller. */
  transcript: string;
  turnsEvaluated: number;
  folder: string;
  /** Host-verified state of this chat's background tasks/monitors (never the agent's own claim). */
  background: string;
  /** The latest tool calls and their results, rendered by `renderToolActivity`: the evidence the text transcript lacks. */
  recentTools?: string;
  /** Everything the user has asked for in this chat, so the scope survives the transcript being cut. */
  userScope: string;
  /** The agent's latest message, verbatim: where it states what is done and what blocks it. */
  agentStatement: string;
  /** This evaluation is also a check-in: the reply must say whether the goal is on track. */
  checkIn?: boolean;
  /**
   * The chat's own model. A chat on a model endpoint is judged on that model,
   * never on a paid one the user did not choose (spec/02 § Provider adapters).
   */
  chatModel?: string;
  /**
   * Second opinion on an "impossible" verdict: the reason it was given. The
   * reply is `blocked` when the only obstacle is something the user must do or
   * supply (or time passing), `impossible` when no one could ever meet the goal.
   */
  reviewImpossible?: { reason: string };
  /**
   * The agent disputes the latest ruling (`patch_goal_appeal`). The judge
   * checks the evidence itself and rules again; the host compares the ruling
   * with the verdict the agent argued for.
   */
  appeal?: GoalAppeal;
  /** A text file holding the chat's whole record (messages, tool calls and results, loaded skills) for the judge to read. */
  historyFile?: string;
}

export type AppealVerdict = 'met' | 'blocked' | 'waiting' | 'impossible';

export interface GoalAppeal {
  /** The verdict the agent says is right. */
  verdict: AppealVerdict;
  argument: string;
  evidence: ReadonlyArray<{
    kind: 'skill_step' | 'user_message' | 'file' | 'tool_result';
    /** Where to look: the skill and step, the message, the file path, the tool call. */
    where: string;
    quote?: string | undefined;
  }>;
  /** The ruling being disputed, when there is one. */
  previous: { verdict: string; reason: string } | null;
}

export interface GoalJudgeSettings {
  /** Optional extra guidance (Settings → Goals), added on top of the fixed instructions. Empty adds nothing. */
  guidance: string;
  /** The model that judges every chat, whichever provider the chat runs on. */
  model: string;
  /** How far the judge trusts the agent (Settings → Goals); absent means the default. */
  stringency?: GoalStringency;
}

export interface MakeGoalEvaluatorOptions {
  /** Read per evaluation, so an edit in Settings applies to the next turn. Absent means the defaults. */
  settings?: () => GoalJudgeSettings;
  sdkBackend: SdkBackend;
  /** The host's own model-aware OAuth gate (mirrors chatRunner's `resolveOAuth`). */
  resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  logger?: Logger;
}

/** What each verdict means. This is the judge's schema, so a settings edit cannot remove it. */
export const VERDICT_DEFINITIONS: Record<GoalVerdict, string> = {
  met: 'The goal is satisfied by what has actually happened, not by what the agent says it would do.',
  not_met:
    'Keep going. Give a short, actionable reason the agent should act on next. If it asked permission ' +
    'or offered options for work the goal already covers, say to go ahead and which way, without asking again.',
  refused:
    'The agent has said it will not do what the goal needs (it declines, objects, or sidesteps the ' +
    'work), as opposed to asking or being unable. Name what it declined.',
  blocked:
    'The agent cannot go any further without something only the user can give or do (a decision, a ' +
    'credential, access, a physical action), or has reached a point where a skill or standing rule ' +
    'says to stop and confirm with the user. Name exactly what it needs. Not the same as asking ' +
    'permission for work the goal already covers: that is not_met.',
  waiting:
    'The agent is waiting on someone or something outside the chat (a company, a service, a reply to an ' +
    'email), not on the user, and a background task, delegated agent or wake listed as running is ' +
    'watching for it. Name who it is waiting on.',
  impossible:
    'The goal cannot be satisfied by anyone; say why. Not the same as the agent being unwilling.',
};

const ALL_VERDICTS = Object.keys(VERDICT_DEFINITIONS) as GoalVerdict[];

/** The tool the judge answers through. `verdicts` narrows the enum for a second-opinion call. */
export function verdictTool(
  opts: { verdicts?: readonly GoalVerdict[]; checkIn?: boolean } = {},
): AnswerTool {
  const verdicts = opts.verdicts ?? ALL_VERDICTS;
  const properties: Record<string, unknown> = {
    verdict: {
      type: 'string',
      enum: [...verdicts],
      description: verdicts.map((v) => `"${v}": ${VERDICT_DEFINITIONS[v]}`).join('\n'),
    },
    reason: {
      type: 'string',
      description:
        'Why, in one or two sentences, addressed to the agent: for not_met what to do next, for blocked ' +
        'exactly what the user must supply, for waiting who it waits on.',
    },
  };
  const required = ['verdict', 'reason'];
  if (opts.checkIn) {
    properties['onTrack'] = {
      type: 'string',
      enum: ['on_track', 'off_track'],
      description:
        '"on_track" when the work is making real progress towards the goal, "off_track" when it has drifted, is going in circles or is stuck.',
    };
    properties['onTrackReason'] = { type: 'string', description: 'Why it is on or off track.' };
    required.push('onTrack', 'onTrackReason');
  }
  return {
    server: JUDGE_SERVER,
    name: 'give_verdict',
    description:
      'Give your ruling on the goal. Call this exactly once, after you have checked, and only then.',
    inputSchema: { properties, required, additionalProperties: false },
  };
}

function clean(text: string): string {
  const flat = text.trim().replace(/\s+/g, ' ');
  return flat.length > MAX_REASON_LEN ? `${cutAt(flat, MAX_REASON_LEN - 1).trimEnd()}…` : flat;
}

/**
 * Coerce the arguments of a `give_verdict` call into `{ verdict, reason }`, or
 * null when nothing usable remains (a verdict not in the schema, no reason).
 */
export function parseGoalVerdict(args: unknown): GoalEvalResult | null {
  if (typeof args !== 'object' || args === null) return null;
  const obj = args as Record<string, unknown>;
  const verdict = obj['verdict'];
  if (typeof verdict !== 'string' || !(ALL_VERDICTS as string[]).includes(verdict)) return null;
  const rawReason = obj['reason'];
  if (typeof rawReason !== 'string' || rawReason.trim() === '') return null;
  const reason = clean(rawReason);
  const onTrack = obj['onTrack'];
  if (onTrack === undefined) return { verdict: verdict as GoalVerdict, reason };
  if (onTrack !== 'on_track' && onTrack !== 'off_track') return null;
  const rawOnTrackReason = obj['onTrackReason'];
  if (typeof rawOnTrackReason !== 'string' || rawOnTrackReason.trim() === '') return null;
  return {
    verdict: verdict as GoalVerdict,
    reason,
    onTrack,
    onTrackReason: clean(rawOnTrackReason),
  };
}

/** What the judge is told about how far to go, per stringency level. */
function stringencySection(level: GoalStringency): string[] {
  if (level === 3)
    return [
      'DEPTH: maximum. Open every file, path and resource the goal depends on or the agent mentions, ' +
        'and check in detail that it exists and does what the goal needs. Judge "met" only for what ' +
        'you have verified yourself; anything you could not check is not_met, and the reason says what to show.',
      '',
    ];
  return [];
}

/**
 * The fixed core of the judge's instructions. Lives in code, not in Settings, so
 * a saved edit can never drop it; Settings → Goals only adds guidance after it.
 */
export const JUDGE_CORE = `You are judging whether a stated GOAL has been met by an ongoing agent chat.
You observe the chat; you cannot act on it, only judge it. You answer ONLY by calling the
give_verdict tool, once, after you have checked.

The goal is a standing instruction: the user wants it pushed along until it is actually done, and
has already said yes to doing it. So a turn that ends by asking whether to go ahead, offering
options, or waiting for confirmation of something the goal already asks for has NOT finished the work.

CHECK BEFORE YOU RULE, at every depth. What you are handed first is a summary. You have read-only
tools (Read, Grep, Glob): read the chat's history file (it holds every message, tool call and tool
result, including any skill that was loaded) and the files in the working folder whenever what you
are about to rule depends on them. Do not rule from the agent's own words alone.

PRECEDENCE when instructions pull against each other:
1. An explicit instruction in the goal text itself (for example "don't stop for confirmations") wins.
2. Otherwise a checkpoint in a skill the agent is following (a step that says to stop and confirm
   with the user, wait for approval, or show something before going on) holds. An agent that has
   reached such a checkpoint is blocked, not not_met: rule blocked and name the checkpoint. Telling
   it to go ahead past that step is wrong.
3. Only after those does the goal's general push to keep going apply.
Standing rules the user gave mid-chat ("plan first", "ask before X") are checkpoints of the same kind.`;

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

export const IMPOSSIBLE_REVIEW_PROMPT = `A previous judge ruled a stated GOAL impossible and gave a reason. Check that reason.
Rule exactly one of:
- "blocked" — the only thing stopping the goal is something the user must do or supply
  (a decision, a credential, access, a physical action, a change to their own
  settings or hours) or a point in time that will pass. The goal is achievable once
  they act or the time comes. Name exactly what the user needs to do or supply.
- "impossible" — no one could ever satisfy the goal: it contradicts itself, depends on
  something that no longer exists, or is out of reach even with the user's help.
When in doubt between the two, answer "blocked": a goal must never be ended just
because it was waiting on the user.`;

function buildReviewPrompt(input: GoalEvalInput, reason: string): string {
  return [
    IMPOSSIBLE_REVIEW_PROMPT,
    '',
    ...historySection(input),
    `GOAL: ${input.condition}`,
    '',
    `REASON GIVEN FOR "impossible": ${reason}`,
    '',
    'WHAT THE USER ASKED FOR:',
    input.userScope,
    '',
    "THE AGENT'S LATEST MESSAGE:",
    input.agentStatement,
    '',
    'CONVERSATION SO FAR (oldest first):',
    input.transcript,
  ].join('\n');
}

/** The agent's dispute of a ruling, for the judge to answer specifically. */
export const APPEAL_PROMPT = `The agent disputes the latest ruling on its goal. It says the right verdict is the one named
below and gives an argument and evidence. Answer the appeal, not the goal in general:
- Check each piece of evidence yourself. A skill step, a user message or a tool result is only
  evidence if it really is in the history file (quote it back if so); a file is only evidence if you
  have read it. Evidence you cannot find counts for nothing.
- Apply the PRECEDENCE rules. A skill checkpoint it points to holds unless the goal text itself says
  otherwise.
- If the argument and evidence hold, give the verdict the agent argued for. If not, give the verdict
  you think is right. Either way the reason must respond to the argument and name the evidence you
  checked and what you found, because the agent reads it as your reply.`;

function buildAppealPrompt(input: GoalEvalInput, appeal: GoalAppeal, guidance: string): string {
  const evidence = appeal.evidence
    .map((e, i) => `${i + 1}. [${e.kind}] ${e.where}${e.quote ? `\n   Quote: ${e.quote}` : ''}`)
    .join('\n');
  return [
    JUDGE_CORE,
    '',
    ...guidanceSection(guidance),
    APPEAL_PROMPT,
    '',
    ...historySection(input),
    `GOAL: ${input.condition}`,
    '',
    appeal.previous
      ? `THE RULING BEING APPEALED: ${appeal.previous.verdict} — ${appeal.previous.reason}`
      : 'There is no earlier ruling on record.',
    `THE VERDICT THE AGENT SAYS IS RIGHT: ${appeal.verdict}`,
    `ITS ARGUMENT: ${appeal.argument}`,
    'ITS EVIDENCE:',
    evidence,
    '',
    'BACKGROUND TASKS (verified by the host, not the agent):',
    input.background,
    '',
    'WHAT THE USER ASKED FOR AND SAID (oldest first):',
    input.userScope,
    '',
    "THE AGENT'S LATEST MESSAGE:",
    input.agentStatement,
    '',
    ...(input.recentTools ? ['RECENT TOOL ACTIVITY:', input.recentTools, ''] : []),
    'CONVERSATION SO FAR (oldest first):',
    input.transcript,
  ].join('\n');
}

function buildPrompt(input: GoalEvalInput, guidance: string, level: GoalStringency): string {
  if (input.reviewImpossible) return buildReviewPrompt(input, input.reviewImpossible.reason);
  if (input.appeal) return buildAppealPrompt(input, input.appeal, guidance);
  return [
    JUDGE_CORE,
    '',
    ...guidanceSection(guidance),
    `Turns evaluated against this goal so far (including this one): ${input.turnsEvaluated}.`,
    '',
    ...historySection(input),
    `GOAL: ${input.condition}`,
    '',
    'BACKGROUND TASKS (verified by the host, not the agent):',
    input.background,
    'If the agent says it is waiting on a monitor, background task, delegated agent or wake, that wait is only valid ' +
      'when one is listed above as running or pending. If none is, the wait is invalid: judge not_met and tell ' +
      "the agent to check the finished task's output and carry on.",
    '',
    'WHAT THE USER ASKED FOR (this, and only this, is the scope of the work; it is complete even if the conversation below is cut short):',
    input.userScope,
    '',
    "THE AGENT'S LATEST MESSAGE (any blockers it states are given here):",
    input.agentStatement,
    '',
    'Judge the goal against the scope above. Work the user did not ask for is not unmet: ' +
      'if the agent reports a problem that lies outside that scope (for example a design bug a ' +
      'test turned up) and says it is leaving it, that does not make the goal not_met. ' +
      'If it names a blocker that stops the in-scope work and only the user can clear it, ' +
      'judge blocked with that blocker as the reason (impossible is only for a goal no one could ever meet), rather than not_met.',
    '',
    "Judge from the whole record: the conversation, the tool activity and the agent's latest message. " +
      'Never say no work has been done when any of them shows work; say what is done and name only what remains. ' +
      'If everything left waits on an outside party (an approval, a reply, a delivery) and the agent has said so, ' +
      'that is a valid pause: judge waiting or blocked and name what is awaited, rather than not_met, and never tell the agent to repeat an outward-facing action already taken.',
    '',
    ...stringencySection(level),
    ...(level === 1 || !input.recentTools
      ? []
      : [
          'RECENT TOOL ACTIVITY (recorded by the host, oldest first; this is the evidence of work done, and the conversation below holds only the messages):',
          input.recentTools,
          '',
        ]),
    ...(level === 1 ? [] : ['CONVERSATION SO FAR (oldest first):', input.transcript, '']),
    ...(input.checkIn
      ? [
          'This is also a CHECK-IN. Besides the verdict, say whether the work is on track to meet the goal (onTrack and onTrackReason).',
          '',
        ]
      : []),
  ].join('\n');
}

/**
 * Build the host's `evaluateGoal` dependency from the SDK backend + OAuth
 * gate. The returned function is resilient: it wraps the whole one-shot in
 * try/catch, aborts after `GOAL_EVAL_TIMEOUT_MS`, and always resolves to a
 * parsed `{ verdict, reason }` or null (never throws, never hangs).
 */
export function makeGoalEvaluator(
  opts: MakeGoalEvaluatorOptions,
): (input: GoalEvalInput) => Promise<GoalEvalResult | null> {
  return async function evaluateGoal(input: GoalEvalInput): Promise<GoalEvalResult | null> {
    const judge = opts.settings?.() ?? { guidance: '', model: GOAL_EVAL_MODEL };
    const level = judge.stringency ?? DEFAULT_GOAL_STRINGENCY;
    const model = isEndpointModel(input.chatModel) ? input.chatModel! : judge.model;
    const auth = await opts.resolveOAuth(model);
    if (!auth.ok) {
      opts.logger?.warn(
        { chatId: input.chatId, reason: auth.reason },
        'goal eval: no credential available',
      );
      return null;
    }
    const abortController = new AbortController();
    const timer = setTimeout(() => abortController.abort(), GOAL_EVAL_TIMEOUT_MS);
    const tool = verdictTool({
      ...(input.reviewImpossible ? { verdicts: ['blocked', 'impossible'] as GoalVerdict[] } : {}),
      ...(input.checkIn && !input.reviewImpossible && !input.appeal ? { checkIn: true } : {}),
    });
    const toolName = `mcp__${tool.server}__${tool.name}`;
    try {
      let given: GoalEvalResult | null = null;
      let gaveOne = false;
      for await (const env of opts.sdkBackend.run({
        prompt: buildPrompt(input, judge.guidance, level),
        inferenceProfile: 'investigator',
        answerTool: tool,
        cwd: input.folder,
        resumeSessionId: undefined,
        abortController,
        ...sdkCredential(auth),
        model,
        permissionMode: 'bypassPermissions',
      })) {
        if (env.type === 'tool_use' && env.tool?.name === toolName && !gaveOne) {
          gaveOne = true;
          given = parseGoalVerdict(env.tool?.args);
        } else if (env.type === 'error') {
          throw new Error(env.errorMessage ?? 'goal eval: SDK error envelope');
        }
      }
      if (!gaveOne) {
        opts.logger?.warn({ chatId: input.chatId }, 'goal eval: the judge ended without a verdict');
      } else if (given === null) {
        opts.logger?.warn({ chatId: input.chatId }, 'goal eval: the verdict call was not usable');
      }
      return given;
    } catch (err) {
      if (abortController.signal.aborted) {
        opts.logger?.warn(
          { chatId: input.chatId },
          `goal eval: no answer within ${GOAL_EVAL_TIMEOUT_MS}ms`,
        );
        return null;
      }
      opts.logger?.warn({ chatId: input.chatId, err: (err as Error).message }, 'goal eval failed');
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The user's own messages, oldest first, bounded from the front so the latest always survive. */
export function renderUserScope(
  messages: ReadonlyArray<{ role: 'user' | 'assistant' | 'system'; content: string }>,
  maxChars = 8000,
): string {
  const text = messages
    .filter((m) => m.role === 'user')
    .map((m) => m.content)
    .join('\n\n');
  if (text === '') return '(no user messages)';
  return text.length > maxChars ? `…\n${tailCodePoints(text, maxChars)}` : text;
}

/** The agent's most recent message, bounded. */
export function renderAgentStatement(
  messages: ReadonlyArray<{ role: 'user' | 'assistant' | 'system'; content: string }>,
  maxChars = 2000,
): string {
  const last = [...messages].reverse().find((m) => m.role === 'assistant')?.content;
  if (last === undefined || last === '') return '(the agent has not replied yet)';
  return last.length > maxChars ? `…\n${tailCodePoints(last, maxChars)}` : last;
}

/** Render a bounded `role: content` transcript for the evaluator prompt. */
export function renderGoalTranscript(
  messages: ReadonlyArray<{ role: 'user' | 'assistant' | 'system'; content: string }>,
  maxChars = 6000,
): string {
  const lines = messages.map((m) => `${m.role}: ${m.content}`);
  let text = lines.join('\n\n');
  if (text.length > maxChars) text = `…\n${tailCodePoints(text, maxChars)}`;
  return text;
}

export interface ToolActivityEntry {
  name: string;
  args: unknown;
  result: unknown;
  isError: boolean;
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${cutAt(flat, max - 1).trimEnd()}…` : flat;
}

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value
      .map((b) =>
        typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text'
          ? String((b as { text?: unknown }).text ?? '')
          : '',
      )
      .filter((t) => t !== '')
      .join(' ');
  }
  return JSON.stringify(value) ?? '';
}

/** Render the latest tool calls, one line each, bounded; newest last. */
export function renderToolActivity(
  entries: ReadonlyArray<ToolActivityEntry>,
  maxChars = 5000,
): string {
  if (entries.length === 0) return '(no tool calls yet)';
  const lines = entries.map(
    (e) =>
      `- ${e.name}(${clip(textOf(e.args), 160)}) ${e.isError ? 'FAILED' : '->'} ${clip(textOf(e.result), 400)}`,
  );
  const text = lines.join('\n');
  return text.length > maxChars ? `…\n${tailCodePoints(text, maxChars)}` : text;
}
