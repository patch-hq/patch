// Goal drafter for the goal editor's "Draft from chat". A goal is written from
// the conversation for the user to accept or edit. One cheap one-shot call on
// the chat's own provider, shaped like `titleGen.ts`. NO FALLBACK: a failed
// draft resolves to null and the caller says why.

import { shortAnswer } from './shortAnswer.js';
import { prompts, type PromptStore } from './promptStore.js';
import { makeChatSmallJob, type ChatSmallJobOptions } from './chatSmallJob.js';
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

export function buildPrompt(input: DraftGoalInput, store: PromptStore = prompts): string {
  return store.render('goal.draft', { transcript: input.transcript });
}

export function makeGoalDrafter(
  opts: MakeGoalDrafterOptions,
): (input: DraftGoalInput) => Promise<string | null> {
  // `null`: the provider's chats get no drafted goal (an ACP agent would run it as a turn of its own).
  return makeChatSmallJob(opts, 'goal draft', (sdkBackend, accessToken, bedrock, model, input) =>
    shortAnswer({
      what: 'goal draft',
      maxLength: MAX_GOAL_LEN,
      sdkBackend,
      prompt: buildPrompt(input),
      cwd: input.folder,
      model,
      accessToken,
      bedrock,
      timeoutMs: DRAFT_TIMEOUT_MS,
    }),
  );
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
