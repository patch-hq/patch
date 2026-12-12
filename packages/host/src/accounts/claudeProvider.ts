// The Claude provider adapter: run a turn, resolve its credential, report accounts, expose Claude Code's settings file.

import { join } from 'node:path';
import { isEndpointModel } from '@patch/wire';
import type { ModelEndpointRegistry } from '../modelEndpoints.js';
import type { ProviderAdapter } from '../providerAdapters.js';
import { readClaudeSettingsJson, writeClaudeSettingsJson } from '../claudeSettings.js';
import type { SdkBackend, SdkRunOptions } from '../sdkBackend.js';
import type { ClaudeAccounts } from './claudeAccounts.js';

export function claudeProvider(o: {
  claude: ClaudeAccounts;
  sdkBackend: SdkBackend;
  modelEndpoints: Pick<ModelEndpointRegistry, 'claudeLaunch'>;
  claudeHome: string;
}): ProviderAdapter {
  const { claude, claudeHome } = o;
  /** A chat on a model endpoint runs against it, with no Claude account. */
  const onEndpoint = (opts: SdkRunOptions): SdkRunOptions => {
    if (!isEndpointModel(opts.model)) return opts;
    const launch = o.modelEndpoints.claudeLaunch(opts.model);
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
    run: (opts) => o.sdkBackend.run(onEndpoint(opts)),
    openChatSession: (opts) => o.sdkBackend.openChatSession(onEndpoint(opts)),
    resolveCredential: async (model, turn) =>
      isEndpointModel(model) ? { ok: true, accessToken: '' } : claude.resolveCredit(turn),
    heldAccounts: () => claude.heldAccounts(),
    accountLabel: (accountId) => claude.label(accountId),
    accountSpent: (accountId) => claude.spent(accountId),
    nextAccountAfterExhausted: ({ chatId }, id, message, limit) =>
      claude.failover(chatId, id, message, limit),
    accountRouting: () => claude.routing(),
    ownConfigs: () => [
      {
        label: join(claudeHome, 'settings.json'),
        read: () => readClaudeSettingsJson(claudeHome),
        write: (text) => writeClaudeSettingsJson(claudeHome, text),
      },
    ],
  };
}
