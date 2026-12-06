// The Claude provider adapter (spec/02 § Provider adapters): run a turn, resolve
// its credential from the Claude accounts, report them, and expose Claude Code's
// own settings file.

import { join } from 'node:path';
import { isEndpointModel } from '@patch/wire';
import type { ModelEndpointRegistry } from '../modelEndpoints.js';
import type { ProviderAdapter } from '../providerAdapters.js';
import { readClaudeSettingsJson, writeClaudeSettingsJson } from '../claudeSettings.js';
import type { SdkBackend } from '../sdkBackend.js';
import type { ClaudeAccounts } from './claudeAccounts.js';

export function claudeProvider(o: {
  claude: ClaudeAccounts;
  sdkBackend: SdkBackend;
  modelEndpoints: Pick<ModelEndpointRegistry, 'claudeLaunch'>;
  claudeHome: string;
  /** Claude Code's settings.json was written: surfaces showing it are told. */
  announceSettings: () => void;
}): ProviderAdapter {
  const { claude, claudeHome } = o;
  return {
    // A model on an Anthropic-compatible endpoint runs on Claude Code pointed at
    // that endpoint, with no Claude account.
    run: (opts) => {
      if (!isEndpointModel(opts.model)) return o.sdkBackend.run(opts);
      const launch = o.modelEndpoints.claudeLaunch(opts.model);
      return o.sdkBackend.run({
        ...opts,
        model: launch.model,
        oauthAccessToken: '',
        modelEndpoint: {
          baseUrl: launch.baseUrl,
          ...(launch.key !== undefined ? { key: launch.key } : {}),
        },
      });
    },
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
        write: (text) => {
          writeClaudeSettingsJson(claudeHome, text);
          o.announceSettings();
        },
      },
    ],
  };
}
