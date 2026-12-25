// AI branch send-back summariser (spec/04 § Send back).
//
// When a side branch sends its conclusion back to its parent track, the quiet
// `From <branch name>:` row carries a short summary of what the branch did —
// generated the same way a tool-run row is (toolRunGen.ts): a cheap one-shot
// Claude query (Haiku) reads what the branch was asked and what it last said,
// and writes one line.
//
// NO FALLBACK: a failure — no account with credit, SDK error, timeout, no
// conclusion — THROWS; the caller decides what a failed send-back means (it still
// records the attempt, with the failure as the text, rather than silently
// saying nothing — principles.md § no invisible injection applies here too).

import { prompts, type PromptStore } from './promptStore.js';
import type { SdkBackend } from './sdkBackend.js';
import { shortAnswer } from './shortAnswer.js';
import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import { runSmallJob } from './smallJobModels.js';
import type { Logger } from 'pino';
import { cutAt } from './textClean.js';

const SEND_BACK_TIMEOUT_MS = 30_000;
/** The row is one line. */
const MAX_SUMMARY_LEN = 240;
const PROSE_SNIPPET_LEN = 1200;

export interface GenerateBranchSendBackInput {
  chatId: string;
  branchId: string;
  folder: string;
  /** What the side branch was asked (its first message). */
  firstMessage: string;
  /** The side branch's own last words, if any. */
  lastAssistantText: string;
}

export interface MakeBranchSendBackSummarizerOptions {
  sdkBackend: SdkBackend;
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** The set model and its failovers (smallJobModels.ts). */
  smallJobModels: () => readonly string[];
  logger?: Logger;
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${cutAt(t, max - 1)}…` : t;
}

export function buildBranchSendBackPrompt(
  input: GenerateBranchSendBackInput,
  store: PromptStore = prompts,
): string {
  return store.render('oneshot.branch-send-back', {
    asked: clip(input.firstMessage, PROSE_SNIPPET_LEN) || '(unknown)',
    said: clip(input.lastAssistantText, PROSE_SNIPPET_LEN) || '(nothing)',
  });
}

export function makeBranchSendBackSummarizer(
  opts: MakeBranchSendBackSummarizerOptions,
): (input: GenerateBranchSendBackInput) => Promise<string> {
  return async function summarizeBranchSendBack(
    input: GenerateBranchSendBackInput,
  ): Promise<string> {
    const summary = await runSmallJob(
      opts,
      `branch send-back ${input.chatId}/${input.branchId}`,
      async (accessToken, model, bedrock) => {
        const answer = await shortAnswer({
          what: 'branch summary',
          maxLength: MAX_SUMMARY_LEN,
          sdkBackend: opts.sdkBackend,
          prompt: buildBranchSendBackPrompt(input),
          cwd: input.folder,
          model,
          accessToken,
          bedrock,
          timeoutMs: SEND_BACK_TIMEOUT_MS,
        });
        if (answer === null) throw new Error('the model found no conclusion to report');
        return answer;
      },
    );
    if (summary === null) throw new Error('no Claude account with credit could answer');
    return summary;
  };
}
