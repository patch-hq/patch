import { isEndpointModel, providerForModel, type HarnessId } from '@patch/wire';
import type { Logger } from 'pino';
import type { RunOnAccountWithCredit } from './accounts/oneShots.js';
import type { OAuthCheckResult } from './hostOptions.js';
import type { OneShotCall } from './oneShotText.js';
import type { SdkBackend } from './sdkBackend.js';
import { runSmallJob } from './smallJobModels.js';

/** What a one-shot runs on. */
type OneShotRoute = Pick<
  OneShotCall,
  'sdkBackend' | 'model' | 'accessToken' | 'bedrock' | 'accountId'
>;

/** A route to a chat's own model, through its backend and the model-aware credential gate. */
interface OwnRoute {
  sdkBackend: SdkBackend;
  resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
}

export interface ChatSmallJobOptions {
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
   * How a Codex (ChatGPT) chat is served: on ITS OWN model through the routed
   * backend and the model-aware credential gate, because a Codex-only host has
   * no Claude account for `runOnAccountWithCredit` to find.
   */
  codex?: OwnRoute;
  /** The same for a chat on a model endpoint, whichever harness it runs in: served by its own model. */
  endpoint?: OwnRoute;
  logger?: Logger;
}

/**
 * A one-shot about one chat, run on the chat's own model when its provider has
 * a route of its own and on the host's small-job models otherwise. A provider
 * that would run the job as a turn of its own (an ACP agent) gets none: `null`.
 * An endpoint model never borrows a Claude small-job model the user did not choose.
 */
export function makeChatSmallJob<I extends { chatId: string; chatModel?: string }, R>(
  opts: ChatSmallJobOptions,
  label: string,
  run: (route: OneShotRoute, input: I) => Promise<R>,
): (input: I) => Promise<R | null> {
  const ownByProvider: Record<
    HarnessId,
    { dep: OwnRoute | undefined; name: string } | undefined | null
  > = {
    claude: undefined,
    codex: { dep: opts.codex, name: 'ChatGPT' },
    acp: null,
  };
  return async (input) => {
    const own = isEndpointModel(input.chatModel)
      ? { dep: opts.endpoint, name: 'model endpoint' }
      : ownByProvider[providerForModel(input.chatModel)];
    if (own === null) return null;
    if (own) {
      const model = input.chatModel!;
      if (!own.dep) {
        opts.logger?.warn({ chatId: input.chatId }, `${label}: no ${own.name} backend configured`);
        return null;
      }
      const auth = await own.dep.resolveOAuth(model);
      if (!auth.ok) {
        opts.logger?.warn(
          { chatId: input.chatId, reason: auth.reason },
          `${label}: no ${own.name} credential available`,
        );
        return null;
      }
      const { accessToken, bedrock, accountId } = auth;
      return await run(
        { sdkBackend: own.dep.sdkBackend, model, accessToken, bedrock, accountId },
        input,
      );
    }
    return await runSmallJob(opts, `${label} ${input.chatId}`, (accessToken, model, bedrock) =>
      run({ sdkBackend: opts.sdkBackend, model, accessToken, bedrock }, input),
    );
  };
}
