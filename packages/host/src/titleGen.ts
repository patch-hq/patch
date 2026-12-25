// AI chat and side-branch names (spec/04 § Name): the `generateTitle` dependency `ChatTitles` asks.

import { prompts, type PromptStore } from './promptStore.js';
import { shortAnswer } from './shortAnswer.js';
import { makeChatSmallJob, type ChatSmallJobOptions } from './chatSmallJob.js';
import { cutAt } from './textClean.js';

/** Abort a hung title call so it never leaks a warm SDK query. */
const TITLE_TIMEOUT_MS = 60_000;
const MAX_TITLE_LEN = 80;
const REPLY_SNIPPET_LEN = 2000;

export interface GenerateTitleInput {
  chatId: string;
  userMessage: string;
  /** What the agent answered, once it has. */
  reply?: string;
  folder: string;
  /** The chat's own model, if it has one — a Codex chat is titled on its own model. */
  chatModel?: string;
}

export function buildPrompt(
  input: Pick<GenerateTitleInput, 'userMessage' | 'reply'>,
  store: PromptStore = prompts,
): string {
  return store.render('oneshot.title', {
    message: input.reply
      ? `${input.userMessage}\n\nThe agent's reply:\n${cutAt(input.reply, REPLY_SNIPPET_LEN)}`
      : input.userMessage,
  });
}

/** Resolves to null when the conversation does not say what it is about yet, or the provider's chats get no title. */
export function makeTitleGenerator(
  opts: ChatSmallJobOptions,
): (input: GenerateTitleInput) => Promise<string | null> {
  return makeChatSmallJob(opts, 'title gen', (sdkBackend, accessToken, bedrock, model, input) =>
    shortAnswer({
      what: 'chat title',
      maxLength: MAX_TITLE_LEN,
      sdkBackend,
      prompt: buildPrompt(input),
      cwd: input.folder,
      model,
      accessToken,
      bedrock,
      timeoutMs: TITLE_TIMEOUT_MS,
    }),
  );
}
