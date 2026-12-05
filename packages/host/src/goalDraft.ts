// Goal drafter for "Snooze until done" (spec/04 § Snooze). A chat snoozed until
// done with no goal of its own gets one written from the conversation, because
// the goal is what decides when the chat comes back. One cheap one-shot call on
// the chat's own provider, shaped like `titleGen.ts`. NO FALLBACK: a failed
// draft resolves to null and the caller refuses the snooze, saying why.

import { sdkCredential, type BedrockRun, type SdkBackend } from './sdkBackend.js';
import type { RunOnAccountWithCredit } from './accountFailover.js';
import { runSmallJob } from './smallJobModels.js';
import type { OAuthCheckResult } from './chatRunner.js';
import { isEndpointModel, providerForModel, type HarnessId } from '@patch/wire';
import type { Logger } from 'pino';
import { cutAt, stripWrappingQuotes } from './textClean.js';

const DRAFT_TIMEOUT_MS = 60_000;
const MAX_GOAL_LEN = 400;

export interface DraftGoalInput {
  chatId: string;
  /** The chat's recent transcript, rendered for a judge (`renderGoalTranscript`). */
  transcript: string;
  folder: string;
  chatModel?: string;
}

export interface MakeGoalDrafterOptions {
  sdkBackend: SdkBackend;
  runOnAccountWithCredit: RunOnAccountWithCredit;
  smallJobModels: () => readonly string[];
  codex?: {
    sdkBackend: SdkBackend;
    resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  };
  endpoint?: {
    sdkBackend: SdkBackend;
    resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  };
  logger?: Logger;
}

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
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), DRAFT_TIMEOUT_MS);
  try {
    let finalText = '';
    let deltaText = '';
    for await (const env of sdkBackend.run({
      prompt: buildPrompt(input),
      inferenceProfile: 'classifier',
      cwd: input.folder,
      resumeSessionId: undefined,
      abortController,
      ...sdkCredential({ accessToken, bedrock }),
      model,
      permissionMode: 'bypassPermissions',
    })) {
      if (env.type === 'assistant' && env.content) finalText += env.content;
      else if (env.type === 'assistant_delta' && env.content) deltaText += env.content;
      else if (env.type === 'error') throw new Error(env.errorMessage ?? 'goal draft: SDK error');
    }
    return sanitizeGoal(finalText !== '' ? finalText : deltaText);
  } finally {
    clearTimeout(timer);
  }
}

export function makeGoalDrafter(
  opts: MakeGoalDrafterOptions,
): (input: DraftGoalInput) => Promise<string | null> {
  return async function draftGoal(input) {
    // `null`: the provider's chats get no drafted goal (an ACP agent would run it as a turn of its own).
    const ownByProvider: Record<
      HarnessId,
      { dep: typeof opts.codex; name: string } | undefined | null
    > = {
      claude: undefined,
      codex: { dep: opts.codex, name: 'ChatGPT' },
      acp: null,
    };
    const own = isEndpointModel(input.chatModel)
      ? { dep: opts.endpoint, name: 'model endpoint' }
      : ownByProvider[providerForModel(input.chatModel)];
    if (own === null) return null;
    if (own) {
      const model = input.chatModel!;
      if (!own.dep) {
        opts.logger?.warn(
          { chatId: input.chatId },
          `goal draft: no ${own.name} backend configured`,
        );
        return null;
      }
      const auth = await own.dep.resolveOAuth(model);
      if (!auth.ok) {
        opts.logger?.warn(
          { chatId: input.chatId, reason: auth.reason },
          `goal draft: no ${own.name} credential available`,
        );
        return null;
      }
      return await runDraftQuery(own.dep.sdkBackend, auth.accessToken, auth.bedrock, model, input);
    }
    return await runSmallJob(opts, `goal draft ${input.chatId}`, (accessToken, model, bedrock) =>
      runDraftQuery(opts.sdkBackend, accessToken, bedrock, model, input),
    );
  };
}
