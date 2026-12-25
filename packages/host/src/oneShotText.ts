import { sdkCredential, type BedrockRun } from './providers/claude/env.js';
import { type SdkBackend, type SdkEnvelope, type SdkRunOptions } from './sdkBackend.js';

export interface OneShotCall {
  sdkBackend: SdkBackend;
  prompt: string;
  cwd: string;
  model: string;
  accessToken: string;
  bedrock?: BedrockRun | undefined;
  /** The account the credential is of; a ChatGPT call runs in that account's own process. */
  accountId?: string | undefined;
  /** Abort the call after this long. */
  timeoutMs: number;
  /** The error text when the backend reports a failure without saying why. */
  errorFallback: string;
  profile?: 'classifier' | 'research';
  images?: SdkRunOptions['images'];
  answerSchema?: SdkRunOptions['answerSchema'];
  /** Aborted on timeout; pass one to tell a timeout from another failure afterwards. */
  abortController?: AbortController;
}

/**
 * One prompt on a bare profile, as the envelopes it answers with. A backend
 * failure throws with the provider's own words: the caller's account runner
 * reads them to tell a spent account from a real error, so nothing here
 * swallows one.
 */
export async function* oneShotRun(call: OneShotCall): AsyncGenerator<SdkEnvelope> {
  const abortController = call.abortController ?? new AbortController();
  const timer = setTimeout(() => abortController.abort(), call.timeoutMs);
  try {
    for await (const env of call.sdkBackend.run({
      prompt: call.prompt,
      inferenceProfile: call.profile ?? 'classifier',
      ...(call.images !== undefined ? { images: call.images } : {}),
      ...(call.answerSchema !== undefined ? { answerSchema: call.answerSchema } : {}),
      cwd: call.cwd,
      resumeSessionId: undefined,
      abortController,
      ...sdkCredential(call),
      model: call.model,
      permissionMode: 'bypassPermissions',
    })) {
      if (env.type === 'error') throw new Error(env.errorMessage ?? call.errorFallback);
      yield env;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The free text a one-shot answers with. A real backend streams a turn twice
 * (deltas, then the final message), so the final text wins and the assembled
 * deltas stand in for a delta-only backend; a `research` run searches over
 * several turns and answers in the last message.
 */
export async function oneShotText(call: OneShotCall): Promise<string> {
  const research = call.profile === 'research';
  let finalText = '';
  let deltaText = '';
  for await (const env of oneShotRun(call)) {
    if (env.type === 'assistant' && env.content) {
      finalText = research ? env.content : finalText + env.content;
    } else if (env.type === 'assistant_delta' && env.content && !research) {
      deltaText += env.content;
    }
  }
  return finalText !== '' ? finalText : deltaText;
}
