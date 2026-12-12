// The Codex provider adapter (spec/02 § Provider adapters), over `CodexAccounts`.

import { join } from 'node:path';
import {
  isEndpointModel,
  providerAccountKind,
  providerForBackendId,
  type SharedSettings,
} from '@patch/wire';
import { CODEX_BACKEND_ID, type CodexAccounts } from './codexAccounts.js';
import type { SdkBackend } from './sdkBackend.js';
import type { ProviderAdapter } from './providerAdapters.js';
import { ownConfigFile } from './providerSettings.js';

export function codexProvider(o: {
  codexAccounts: CodexAccounts;
  codexBackend: Required<SdkBackend>;
  strategy: () => SharedSettings['accountStrategy']['codex'];
}): ProviderAdapter {
  const { codexAccounts } = o;
  return {
    run: (opts) => o.codexBackend.run(opts),
    openChatSession: (opts) => o.codexBackend.openChatSession(opts),
    resolveCredential: async (model, turn) => {
      // An endpoint model uses no Codex login; an endpoint that is not set up is
      // refused by the turn itself, naming it.
      if (isEndpointModel(model)) return { ok: true, accessToken: '' };
      try {
        const account = await codexAccounts.resolve(
          {
            strategy: o.strategy(),
            ...(turn?.preferredAccountId ? { preferred: turn.preferredAccountId } : {}),
            ...(turn ? { starting: true } : {}),
          },
          true,
          providerAccountKind(providerForBackendId(CODEX_BACKEND_ID), model),
        );
        return { ok: true, accessToken: '', accountId: account.accountId };
      } catch (error) {
        return { ok: false, reason: (error as Error).message };
      }
    },
    heldAccounts: () =>
      (codexAccounts.report().accounts ?? []).map((a) => ({ id: a.id, label: a.label })),
    accountLabel: (accountId) =>
      codexAccounts.report().accounts?.find((a) => a.id === accountId)?.label,
    accountSpent: (accountId) => {
      const info = codexAccounts.limitInfo(accountId);
      const spent = info?.scope !== undefined;
      return { spent, ...(spent && info?.resetsAt !== undefined ? { until: info.resetsAt } : {}) };
    },
    nextAccountAfterExhausted: (_chat, id) => codexAccounts.markExhausted(id),
    accountRouting: () => undefined,
    // Each CODEX_HOME's config.toml: every account's, and the endpoints'.
    ownConfigs: () => codexAccounts.homes().map((home) => ownConfigFile(join(home, 'config.toml'))),
  };
}
