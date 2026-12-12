import { sdkCredential, type BedrockRun } from './providers/claude/env.js';
import { type SdkBackend, type SdkRunOptions } from './sdkBackend.js';

export interface OneShotTextCall {
  sdkBackend: SdkBackend;
  prompt: string;
  cwd: string;
  model: string;
  accessToken: string;
  bedrock?: BedrockRun | undefined;
  /** Abort the call after this long. */
  timeoutMs: number;
  /** The error text when the backend reports a failure without saying why. */
  errorFallback: string;
  profile?: 'classifier' | 'research';
  images?: SdkRunOptions['images'];
  /** Aborted on timeout; pass one to tell a timeout from another failure afterwards. */
  abortController?: AbortController;
}

/**
 * One prompt, one answer, on a bare Claude profile. A real backend streams a
 * turn twice (deltas, then the final message), so the final text wins and the
 * assembled deltas stand in for a delta-only backend; a `research` run searches
 * over several turns and answers in the last message. A backend failure throws
 * with the provider's own words: the caller's account runner reads them to tell
 * a spent account from a real error, so nothing here swallows one.
 */
export async function oneShotText(call: OneShotTextCall): Promise<string> {
  const abortController = call.abortController ?? new AbortController();
  const timer = setTimeout(() => abortController.abort(), call.timeoutMs);
  const research = call.profile === 'research';
  try {
    let finalText = '';
    let deltaText = '';
    for await (const env of call.sdkBackend.run({
      prompt: call.prompt,
      inferenceProfile: call.profile ?? 'classifier',
      ...(call.images !== undefined ? { images: call.images } : {}),
      cwd: call.cwd,
      resumeSessionId: undefined,
      abortController,
      ...sdkCredential({ accessToken: call.accessToken, bedrock: call.bedrock }),
      model: call.model,
      permissionMode: 'bypassPermissions',
    })) {
      if (env.type === 'assistant' && env.content) {
        finalText = research ? env.content : finalText + env.content;
      } else if (env.type === 'assistant_delta' && env.content && !research) {
        deltaText += env.content;
      } else if (env.type === 'error') {
        throw new Error(env.errorMessage ?? call.errorFallback);
      }
    }
    return finalText !== '' ? finalText : deltaText;
  } finally {
    clearTimeout(timer);
  }
}
