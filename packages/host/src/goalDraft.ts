// Goal drafter for "Snooze until done" (spec/04 § Snooze). A chat snoozed until
// done with no goal of its own gets one written from the conversation, because
// the goal is what decides when the chat comes back. One cheap one-shot call on
// the chat's own provider, shaped like `titleGen.ts`. NO FALLBACK: a failed
// draft resolves to null and the caller refuses the snooze, saying why.

import { type BedrockRun } from './providers/claude/env.js';
import { type SdkBackend } from './sdkBackend.js';
import { oneShotText } from './oneShotText.js';
import { makeChatSmallJob, type ChatSmallJobOptions } from './chatSmallJob.js';
import { cutAt, stripWrappingQuotes } from './textClean.js';
import type { ChatState } from './chatState.js';
import { renderGoalTranscript } from './goalRender.js';

const DRAFT_TIMEOUT_MS = 60_000;
const MAX_GOAL_LEN = 400;

export interface DraftGoalInput {
  chatId: string;
  /** The chat's recent transcript, rendered for a judge (`renderGoalTranscript`). */
  transcript: string;
  folder: string;
  chatModel?: string;
}

export type MakeGoalDrafterOptions = ChatSmallJobOptions;

/** A model declining to write the goal ("I cannot provide a goal because there is no conversation…") is not a goal. */
const REFUSAL =
  /^(i\s+(cannot|can't|can not|am unable to|'m unable to|’m unable to|don't|do not|need)\b|i'm sorry|i’m sorry|sorry\b|unfortunately\b|there is no (conversation|transcript)|no conversation\b|as an ai\b)/i;

/** First line, wrapping quotes and a leading "Goal:" removed, whitespace collapsed, length capped; null when nothing is left or the reply is a refusal. */
export function sanitizeGoal(raw: string): string | null {
  let t = (raw.split(/\r?\n/).find((l) => l.trim() !== '') ?? '').trim();
  t = stripWrappingQuotes(t)
    .replace(/^goal\s*:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t === '') return null;
  if (REFUSAL.test(t)) return null;
  if (t.length > MAX_GOAL_LEN) t = `${cutAt(t, MAX_GOAL_LEN - 1).trimEnd()}…`;
  return t;
}

function buildPrompt(input: DraftGoalInput): string {
  return [
    'The user has set this chat aside until its work is finished. Write the goal that says ' +
      'when that is: the outcome the user is waiting for, judged from the conversation below.',
    '',
    'The goal is one sentence naming what must be true for the user to want the chat back, ' +
      'including what is handed to them at the end, e.g. "Get the supplier\'s quote and bring ' +
      'the user the buy/don\'t-buy decision". It covers the whole job, not just the step the ' +
      'agent is on now. No quotes, no markdown, no preamble.',
    '',
    'Conversation:',
    input.transcript,
    '',
    'Reply with ONLY the goal.',
  ].join('\n');
}

async function runDraftQuery(
  sdkBackend: SdkBackend,
  accessToken: string,
  bedrock: BedrockRun | undefined,
  model: string,
  input: DraftGoalInput,
): Promise<string | null> {
  return sanitizeGoal(
    await oneShotText({
      sdkBackend,
      prompt: buildPrompt(input),
      cwd: input.folder,
      model,
      accessToken,
      bedrock,
      timeoutMs: DRAFT_TIMEOUT_MS,
      errorFallback: 'goal draft: SDK error',
    }),
  );
}

export function makeGoalDrafter(
  opts: MakeGoalDrafterOptions,
): (input: DraftGoalInput) => Promise<string | null> {
  // `null`: the provider's chats get no drafted goal (an ACP agent would run it as a turn of its own).
  return makeChatSmallJob(opts, 'goal draft', runDraftQuery);
}

/** The goal "Snooze until done" offers a chat that has none, written from its conversation. Sets nothing; a failure says why. */
export async function draftGoalFor(
  draft: ((input: DraftGoalInput) => Promise<string | null>) | undefined,
  chatId: string,
  state: Pick<ChatState, 'lastMessages' | 'folder' | 'model'>,
): Promise<string> {
  // After a compaction the window can hold only the summary: nothing to draft from.
  if (!draft || !state.lastMessages.some((m) => m.content.trim() !== '')) {
    throw new Error('this chat has no conversation to draft a goal from');
  }
  const goal = await draft({
    chatId,
    transcript: renderGoalTranscript(state.lastMessages),
    folder: state.folder,
    ...(state.model ? { chatModel: state.model } : {}),
  });
  if (goal === null) throw new Error('could not draft a goal from this chat');
  return goal;
}
