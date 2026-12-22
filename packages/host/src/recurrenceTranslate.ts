// Natural-language → RRULE translator for the recurrence trigger's job
// editor (spec/08 § Recurrence). A cheap, fast one-shot Claude query (Haiku)
// reads a phrase like "every 3rd Sunday between May and August" and returns
// a bare RRULE value string — same one-shot pattern as `titleGen.ts` and
// `statusGen.ts` next door (SDK backend + the account-failover credit gate),
// reused here rather than inventing a second way to run a cheap Claude call.
//
// NO FALLBACK: any failure — OAuth miss, SDK error, timeout, an empty or
// unusable reply — resolves to null. This module does NOT itself validate
// RRULE syntax or confirm the result describes cleanly in English; the
// SERVER does both (`packages/server/src/jobs/routes` — `RRule.fromString`
// then `describeRecurrence`) before ever handing a translated rule back to a
// client, because a rule this module cannot confidently produce is exactly
// the case that must fail loudly rather than save something unconfirmed.

import { prompts, type PromptStore } from './promptStore.js';
import type { SdkBackend } from './sdkBackend.js';
import { oneShotText } from './oneShotText.js';
import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import { runSmallJob } from './smallJobModels.js';
import type { Logger } from 'pino';

/** Abort a hung translate call so it never leaks a warm SDK query. */
const RECURRENCE_TRANSLATE_TIMEOUT_MS = 20_000;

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

/**
 * Coerce a raw model reply into a candidate bare RRULE value string, or null
 * when nothing usable remains. Takes the first non-empty line that is not a
 * markdown code fence, strips a defensive leading `RRULE:` label and
 * surrounding quotes/backticks the model sometimes adds despite being told
 * not to, and collapses whitespace.
 *
 * This is cleanup only, NOT validation — syntax/semantic checking is the
 * server's job (see this file's header). A garbage reply that survives this
 * function still fails loudly at the server's `RRule.fromString` gate.
 */
export function sanitizeRecurrenceRule(raw: string): string | null {
  if (raw.trim() === '') return null;
  // A markdown fence line (```, ```text) is wrapping, not the rule: skip it.
  const first = (
    raw.split(/\r?\n/).find((l) => l.trim() !== '' && !/^```\w*$/.test(l.trim())) ?? ''
  ).trim();
  let t = first.replace(/^["'`“”‘’]+/, '').replace(/["'`“”‘’]+$/, '');
  t = t.replace(/^RRULE:\s*/i, '');
  t = t.replace(/\s+/g, '').trim();
  return t === '' ? null : t;
}

export function buildPrompt(phrase: string, store: PromptStore = prompts): string {
  return store.render('oneshot.recurrence', { phrase });
}

/**
 * Build the host's recurrence-translate handler from the SDK backend +
 * OAuth gate. The returned function is resilient: it wraps the whole
 * one-shot in try/catch, aborts after `RECURRENCE_TRANSLATE_TIMEOUT_MS`, and
 * always resolves to a sanitized candidate RRULE string or null (never
 * throws, never hangs) — the caller (the host's `patch.recurrence.translate.request`
 * handler) turns null into an `ok:false` response naming the reason.
 */
export function makeRecurrenceTranslator(
  opts: MakeRecurrenceTranslatorOptions,
): (input: TranslateRecurrenceInput) => Promise<string | null> {
  return async function translateRecurrence(
    input: TranslateRecurrenceInput,
  ): Promise<string | null> {
    return await runSmallJob(
      opts,
      `recurrence translate ${input.requestId}`,
      async (accessToken, model, bedrock) => {
        // A failure belongs to the runner, which decides from the provider's
        // message whether another account is worth trying. Swallowing it here is
        // what made a spent account look like an empty answer (see titleGen.ts).
        const text = await oneShotText({
          sdkBackend: opts.sdkBackend,
          prompt: buildPrompt(input.phrase),
          cwd: input.folder,
          model,
          accessToken,
          bedrock,
          timeoutMs: RECURRENCE_TRANSLATE_TIMEOUT_MS,
          errorFallback: 'recurrence translate: SDK error envelope',
        });
        // The model's own escape hatch for a phrase it can't confidently
        // express in the narrow field set — NO FALLBACK means honouring
        // its refusal, not stripping "UNSURE" down to something shorter
        // and treating that as an answer.
        if (text.trim().toUpperCase() === 'UNSURE') return null;
        return sanitizeRecurrenceRule(text);
      },
    );
  };
}
