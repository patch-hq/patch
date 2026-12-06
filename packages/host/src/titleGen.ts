// AI chat-title summariser (spec/04 § Name).
//
// Builds the `generateTitle` dependency the host fires once per chat as soon
// as the chat's first user message is accepted — it does not wait for the
// turn to settle, so a long-running first turn never delays the title. A
// cheap, fast one-shot Claude query (Haiku) reads that message and returns a
// short Title-Case label. NO FALLBACK: any failure — OAuth miss, SDK error,
// timeout, empty reply — resolves to null, and the host leaves the chat
// unnamed (client shows folder / "New chat"), logged.

import { sdkCredential, type BedrockRun, type SdkBackend } from './sdkBackend.js';
import type { RunOnAccountWithCredit } from './accountFailover.js';
import { runSmallJob } from './smallJobModels.js';
import type { OAuthCheckResult } from './hostOptions.js';
import { isEndpointModel, providerForModel, type HarnessId } from '@patch/wire';
import type { Logger } from 'pino';
import { cutAt, stripWrappingQuotes } from './textClean.js';

/** Abort a hung title call so it never leaks a warm SDK query. */
const TITLE_TIMEOUT_MS = 60_000;

/** Hard cap on the returned title; only a runaway reply reaches it, so the name stays whole in the window title. */
const MAX_TITLE_LEN = 120;

export interface GenerateTitleInput {
  chatId: string;
  firstUserMessage: string;
  folder: string;
  /** The chat's own model, if it has one — a Codex chat is titled on its own model. */
  chatModel?: string;
}

export interface MakeTitleGeneratorOptions {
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
  /**
   * How a Codex (ChatGPT) chat is titled: on ITS OWN model through the routed
   * backend and the model-aware credential gate, because a Codex-only host has
   * no Claude account for `runOnAccountWithCredit` to find.
   */
  codex?: {
    sdkBackend: SdkBackend;
    resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  };
  /** The same for a chat on a model endpoint, whichever harness it runs in: titled by its own model. */
  endpoint?: {
    sdkBackend: SdkBackend;
    resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  };
  logger?: Logger;
}

/**
 * Coerce a raw model reply into a safe, short chat title, or null when nothing
 * usable remains. Takes the first line, strips surrounding quotes/backticks,
 * collapses whitespace, drops trailing punctuation, and caps the length.
 */
export function sanitizeTitle(raw: string): string | null {
  if (raw.trim() === '') return null;
  // First line only — the model sometimes adds a second explanatory line.
  /* v8 ignore next -- String.split() always returns >=1 element, so [0] is never undefined; the `?? ''` fallback is unreachable defensive code. */
  let t = (raw.split(/\r?\n/)[0] ?? '').trim();
  // Strip surrounding quotes/backticks (straight + smart).
  t = stripWrappingQuotes(t);
  // Collapse internal whitespace.
  t = t.replace(/\s+/g, ' ').trim();
  // Drop trailing punctuation.
  t = t.replace(/[.,;:!?–—-]+$/, '').trim();
  if (t === '') return null;
  if (t.length > MAX_TITLE_LEN) t = `${cutAt(t, MAX_TITLE_LEN - 1).trimEnd()}…`;
  /* v8 ignore next -- `t` is already known non-empty (checked above) and the length-cap branch can only shorten it, never blank it, so the null side of this ternary is unreachable. */
  return t === '' ? null : t;
}

function buildPrompt(input: GenerateTitleInput): string {
  return [
    'Name this chat by what the user wants done: the task and its subject, ' +
      'so it is recognisable in a list of chats.',
    '',
    `First user message: ${input.firstUserMessage}`,
    '',
    'The title is a label for the job, not a quote, opinion or remark taken from ' +
      'the message. If the message asks for help with something ("help me respond", ' +
      '"fix", "plan"), the title names that action and its object, e.g. ' +
      '"Reply To Workday Form", "Fix Login Redirect Bug".',
    'Reply with ONLY a concise title of 2-6 words in sentence case (only the first word and proper nouns capitalised). No ' +
      'surrounding quotes, no trailing punctuation, no file paths or URLs, no markdown.',
  ].join('\n');
}

/**
 * Build the host's `generateTitle` dependency from the SDK backend + OAuth
 * gate. The returned function is resilient: it wraps the whole one-shot in
 * try/catch, aborts after `TITLE_TIMEOUT_MS`, and always resolves to a
 * sanitized title or null (never throws, never hangs).
 */
async function runTitleQuery(
  sdkBackend: SdkBackend,
  accessToken: string,
  bedrock: BedrockRun | undefined,
  model: string,
  input: GenerateTitleInput,
): Promise<string | null> {
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(), TITLE_TIMEOUT_MS);
  try {
    // The real SDK streams a turn twice (deltas + a final assistant message).
    // Prefer the authoritative final message; fall back to assembled deltas
    // for a delta-only backend.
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
      else if (env.type === 'error') {
        // Thrown, not returned: the runner reads the provider's own words to
        // tell "this account is spent" (try the next one) from a real error.
        throw new Error(env.errorMessage ?? 'title gen: SDK error envelope');
      }
    }
    return sanitizeTitle(finalText !== '' ? finalText : deltaText);
    // No catch: a failure belongs to the caller, which decides from the
    // provider's message whether another account is worth trying. Swallowing
    // it here is what made a spent account look like an empty answer.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Build the host's `generateTitle` dependency from the SDK backend + OAuth
 * gate. The returned function aborts after `TITLE_TIMEOUT_MS` and resolves to
 * a sanitized title or null; a provider failure propagates to the host, which
 * retries and logs it.
 */
export function makeTitleGenerator(
  opts: MakeTitleGeneratorOptions,
): (input: GenerateTitleInput) => Promise<string | null> {
  return async function generateTitle(input: GenerateTitleInput): Promise<string | null> {
    // A provider with its own title route runs titles on the chat's own model.
    // `null`: the provider's chats get no generated title. An ACP agent would
    // run the title as a turn of its own, in a session the agent keeps in its
    // own history, with its own tools to hand.
    const ownByProvider: Record<
      HarnessId,
      { dep: typeof opts.codex; name: string } | undefined | null
    > = {
      claude: undefined,
      codex: { dep: opts.codex, name: 'ChatGPT' },
      acp: null,
    };
    // An endpoint model never borrows a Claude small-job model the user did not choose.
    const own = isEndpointModel(input.chatModel)
      ? { dep: opts.endpoint, name: 'model endpoint' }
      : ownByProvider[providerForModel(input.chatModel)];
    if (own === null) return null;
    if (own) {
      const model = input.chatModel!;
      if (!own.dep) {
        opts.logger?.warn({ chatId: input.chatId }, `title gen: no ${own.name} backend configured`);
        return null;
      }
      const auth = await own.dep.resolveOAuth(model);
      if (!auth.ok) {
        opts.logger?.warn(
          { chatId: input.chatId, reason: auth.reason },
          `title gen: no ${own.name} credential available`,
        );
        return null;
      }
      return await runTitleQuery(own.dep.sdkBackend, auth.accessToken, auth.bedrock, model, input);
    }
    return await runSmallJob(opts, `title gen ${input.chatId}`, (accessToken, model, bedrock) =>
      runTitleQuery(opts.sdkBackend, accessToken, bedrock, model, input),
    );
  };
}
