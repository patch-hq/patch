// The Claude provider adapter: run a turn, resolve its credential, expose Claude Code's settings file.

import { join } from 'node:path';
import { isEndpointModel } from '@patch/wire';
import type { ModelEndpointRegistry } from '../modelEndpoints.js';
import type { ProviderAdapter } from '../providerAdapters.js';
import { readClaudeSettingsJson, writeClaudeSettingsJson } from '../claudeSettings.js';
import type { SdkBackend, SdkRunOptions } from '../sdkBackend.js';
import type { AccountState } from './accountState.js';
import type { ClaudeAccounts } from './claudeAccounts.js';
import { credentialOutcome } from './credentialOutcome.js';

export function claudeProvider(o: {
  claude: ClaudeAccounts;
  state: AccountState;
  sdkBackend: SdkBackend;
  modelEndpoints: Pick<ModelEndpointRegistry, 'claudeLaunch'>;
  claudeHome: string;
}): ProviderAdapter {
  const { claude, claudeHome } = o;
  /** A chat on a model endpoint runs against it, with no Claude account. */
  const onEndpoint = async (opts: SdkRunOptions): Promise<SdkRunOptions> => {
    const launch = await o.modelEndpoints.claudeLaunch(opts.model);
    return {
      ...opts,
      model: launch.model,
      oauthAccessToken: '',
      modelEndpoint: {
        baseUrl: launch.baseUrl,
        ...(launch.key !== undefined ? { key: launch.key } : {}),
      },
    };
  };
  return {
    run: (opts) => {
      if (!isEndpointModel(opts.model)) return o.sdkBackend.run(opts);
      // The endpoint's key is asked for first.
      return (async function* () {
        yield* o.sdkBackend.run(await onEndpoint(opts));
      })();
    },
    openChatSession: async (opts) =>
      o.sdkBackend.openChatSession(isEndpointModel(opts.model) ? await onEndpoint(opts) : opts),
    resolveCredential: async (model, turn) => {
      if (isEndpointModel(model)) return { ok: true, accessToken: '' };
      const use = {
        ...(turn?.chatId !== undefined ? { chatId: turn.chatId } : {}),
      };
      if (!claude.hasAccounts) return claude.resolveOAuth();
      return credentialOutcome(
        o.state.chooser.choose({
          scope: 'claude',
          model,
          chosen: turn?.chosenAccountId,
          pin: turn?.preferredAccountId,
          sessionAccount: turn?.sessionAccountId,
          starting: turn !== undefined && turn.check !== true,
        }),
        (account) => claude.credentialOf(account, use),
        'claude_oauth_missing',
      );
    },
    accountScope: () => 'claude',
    refused: (accountId) => claude.refused(accountId),
    ownConfigs: () => [
      {
        label: join(claudeHome, 'settings.json'),
        read: () => readClaudeSettingsJson(claudeHome),
        write: (text) => writeClaudeSettingsJson(claudeHome, text),
      },
    ],
  };
}
