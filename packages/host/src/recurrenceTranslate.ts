// Natural-language → RRULE translator for the job editor (spec/08 § Recurrence).
// It does not check the rule: the server parses and describes it before a
// client sees it, and refuses one it cannot.

import { prompts, type PromptStore } from './promptStore.js';
import type { SdkBackend } from './sdkBackend.js';
import { shortAnswer } from './shortAnswer.js';
import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import { runSmallJob } from './smallJobModels.js';
import type { Logger } from 'pino';

/** Abort a hung translate call so it never leaks a warm SDK query. */
const RECURRENCE_TRANSLATE_TIMEOUT_MS = 20_000;
const MAX_RULE_LEN = 300;

export interface TranslateRecurrenceInput {
  requestId: string;
  phrase: string;
  /** cwd for the one-shot SDK session — no project of its own, so the host's own home. */
  folder: string;
}

export interface MakeRecurrenceTranslatorOptions {
  sdkBackend: SdkBackend;
  /**
   * The host's AI-call gate (spec/10-auth.md § Backend credentials). Runs
   * the one-shot on whichever stored account has credit, walking to the next
   * when the provider says one is spent, and resolving to null when none can
   * answer.
   */
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** The set model and its failovers (smallJobModels.ts). */
  smallJobModels: () => readonly string[];
  logger?: Logger;
}

export function buildPrompt(phrase: string, store: PromptStore = prompts): string {
  return store.render('oneshot.recurrence', { phrase });
}

/** Resolves to null when the phrase cannot be said as a rule, or no account can answer; the caller names the reason. */
export function makeRecurrenceTranslator(
  opts: MakeRecurrenceTranslatorOptions,
): (input: TranslateRecurrenceInput) => Promise<string | null> {
  return (input) =>
    runSmallJob(opts, `recurrence translate ${input.requestId}`, (accessToken, model, bedrock) =>
      shortAnswer({
        what: 'schedule translation',
        maxLength: MAX_RULE_LEN,
        sdkBackend: opts.sdkBackend,
        prompt: buildPrompt(input.phrase),
        cwd: input.folder,
        model,
        accessToken,
        bedrock,
        timeoutMs: RECURRENCE_TRANSLATE_TIMEOUT_MS,
      }),
    );
}
