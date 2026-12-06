// The message-link Summarise button (spec/14 § Message links): one cheap
// one-shot Claude query (Haiku) that summarises a page's text using the
// account's `linkSummaryPrompt`. Same one-shot shape as recurrenceTranslate.ts
// (SDK backend + the account-failover credit gate).
//
// NO FALLBACK: an OAuth miss, SDK error, timeout or empty reply is a thrown
// error / null the handler turns into `ok:false` — never an empty summary.

import type { SdkBackend } from './sdkBackend.js';
import { oneShotText } from './oneShotText.js';
import type { RunOnAccountWithCredit } from './accountFailover.js';
import { runSmallJob } from './smallJobModels.js';

const LINK_SUMMARY_TIMEOUT_MS = 45_000;

export interface SummariseLinkInput {
  requestId: string;
  prompt: string;
  url: string;
  text: string;
  /** cwd for the one-shot SDK session — the host's own home. */
  folder: string;
}

export function buildLinkSummaryPrompt(input: Pick<SummariseLinkInput, 'prompt' | 'url' | 'text'>) {
  return [input.prompt, '', `URL: ${input.url}`, '', 'Page text:', input.text].join('\n');
}

export function makeLinkSummariser(opts: {
  sdkBackend: SdkBackend;
  runOnAccountWithCredit: RunOnAccountWithCredit;
  /** The set model and its failovers (smallJobModels.ts). */
  smallJobModels: () => readonly string[];
}): (input: SummariseLinkInput) => Promise<string | null> {
  return async function summariseLink(input) {
    return await runSmallJob(
      opts,
      `link summary ${input.requestId}`,
      async (accessToken, model, bedrock) => {
        const text = (
          await oneShotText({
            sdkBackend: opts.sdkBackend,
            prompt: buildLinkSummaryPrompt(input),
            cwd: input.folder,
            model,
            accessToken,
            bedrock,
            timeoutMs: LINK_SUMMARY_TIMEOUT_MS,
            errorFallback: 'link summary: SDK error envelope',
          })
        ).trim();
        return text === '' ? null : text;
      },
    );
  };
}
