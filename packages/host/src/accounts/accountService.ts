// The account questions the chat engine asks, answered by the provider adapter
// for the chat's model (spec/02 § Provider adapters).

import {
  adapterForModel,
  type AccountService,
  type ProviderAdapters,
} from '../providerAdapters.js';
import type { CodexAccounts } from '../codexAccounts.js';
import type { ClaudeAccounts } from './claudeAccounts.js';

export function createAccountService(o: {
  adapters: ProviderAdapters;
  claude: Pick<ClaudeAccounts, 'hostOutOfCredit' | 'limitInfo'>;
  codex: Pick<CodexAccounts, 'limitInfo'>;
}): AccountService {
  const adapter = (model: string | undefined) => adapterForModel(o.adapters, model);
  return {
    heldAccounts: (model) => adapter(model).heldAccounts(model),
    label: (model, accountId) => adapter(model).accountLabel(accountId),
    spent: (model, accountId) => adapter(model).accountSpent(accountId),
    nextAfterExhausted: ({ model, ...chat }, spentAccountId, message, limit) =>
      adapter(model).nextAccountAfterExhausted(chat, spentAccountId, message, limit),
    routing: (model) => adapter(model).accountRouting(),
    resolveCredential: (model, turn) => adapter(model).resolveCredential(model, turn),
    hostOutOfCredit: (chatId) => o.claude.hostOutOfCredit(chatId),
    // Codex's own reading first; otherwise the Claude probe and store.
    limitInfo: (accountId) =>
      accountId === undefined
        ? undefined
        : (o.codex.limitInfo(accountId) ?? o.claude.limitInfo(accountId)),
  };
}
