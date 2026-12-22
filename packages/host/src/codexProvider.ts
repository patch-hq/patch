// The Codex provider adapter (spec/02 § Provider adapters), over `CodexAccounts`.

import { join } from 'node:path';
import { isEndpointModel, providerAccountKind, providerForBackendId } from '@patch/wire';
import type { AccountState } from './accounts/accountState.js';
import { credentialOutcome } from './accounts/credentialOutcome.js';
import { CODEX_BACKEND_ID, NO_API_KEY_MESSAGE, type CodexAccounts } from './codexAccounts.js';
import type { SdkBackend } from './sdkBackend.js';
import type { ProviderAdapter } from './providerAdapters.js';
import { ownConfigFile } from './providerSettings.js';

const kindOf = (model: string | undefined) =>
  providerAccountKind(providerForBackendId(CODEX_BACKEND_ID), model);

export function codexProvider(o: {
  codexAccounts: CodexAccounts;
  codexBackend: Required<SdkBackend>;
  state: AccountState;
}): ProviderAdapter {
  const { codexAccounts } = o;
  const noAccounts = (model: string | undefined): string =>
    kindOf(model) === 'apiKey'
      ? NO_API_KEY_MESSAGE
      : 'Your ChatGPT sign-in has expired or is missing. Sign in again in Settings > Providers.';
  return {
    run: (opts) => o.codexBackend.run(opts),
    openChatSession: (opts) => o.codexBackend.openChatSession(opts),
    resolveCredential: async (model, turn) => {
      // An endpoint model uses no Codex login; an endpoint that is not set up is
      // refused by the turn itself, naming it.
      if (isEndpointModel(model)) return { ok: true, accessToken: '' };
      const kind = kindOf(model);
      const scope = `codex:${kind}`;
      await codexAccounts.ensureConnected(kind);
      if (o.state.directory.held(scope).length === 0) {
        return { ok: false, reason: noAccounts(model) };
      }
      return credentialOutcome(
        o.state.chooser.choose({
          scope,
          model,
          chosen: turn?.chosenAccountId,
          pin: turn?.preferredAccountId,
          sessionAccount: turn?.sessionAccountId,
          starting: turn !== undefined && turn.check !== true,
        }),
        async (account) => ({ ok: true, accessToken: '', accountId: account.id }),
      );
    },
    accountScope: (model) => `codex:${kindOf(model)}`,
    noAccounts,
    // Each CODEX_HOME's config.toml: every account's, and the endpoints'.
    ownConfigs: () => codexAccounts.homes().map((home) => ownConfigFile(join(home, 'config.toml'))),
  };
}
