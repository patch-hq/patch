import type { Logger } from 'pino';
import {
  adapterForModel,
  type AccountRouting,
  type AccountService,
  type ChatAccountAsk,
  type ProviderAdapters,
} from '../providerAdapters.js';
import type { CodexAccounts } from '../codexAccounts.js';
import type { AccountState } from './accountState.js';
import type { ClaudeAccounts } from './claudeAccounts.js';
import { recordRefusal } from './refusal.js';

export function createAccountService(o: {
  adapters: ProviderAdapters;
  state: AccountState;
  claude: Pick<ClaudeAccounts, 'limitInfo'>;
  codex: Pick<CodexAccounts, 'limitInfo'>;
  logger: Logger;
}): AccountService {
  const { directory, ledger, chooser } = o.state;
  const adapter = (model: string | undefined) => adapterForModel(o.adapters, model);
  const choose = (chat: ChatAccountAsk, starting = false) =>
    chooser.choose({
      scope: adapter(chat.model).accountScope(chat.model),
      pin: chat.preferredAccountId,
      sessionAccount: chat.sessionAccountId,
      starting,
    });
  return {
    heldAccounts: (model) =>
      directory.held(adapter(model).accountScope(model)).map((a) => ({ id: a.id, label: a.label })),
    label: (accountId) => directory.find(accountId)?.label,
    spent: (accountId) => {
      const entry = ledger.get(accountId);
      return {
        spent: entry !== undefined,
        ...(entry?.until !== undefined ? { until: entry.until } : {}),
      };
    },
    routing: (model): AccountRouting | undefined => {
      const scope = adapter(model).accountScope(model);
      const held = directory.held(scope);
      if (held.length === 0) return undefined;
      const out = held.flatMap((a) => {
        const entry = ledger.get(a.id);
        return entry === undefined ? [] : [{ label: a.label, until: entry.until }];
      });
      const next = out
        .filter((e): e is { label: string; until: number } => e.until !== undefined)
        .sort((x, y) => x.until - y.until)[0];
      return {
        strategy: directory.source(scope).strategy(scope),
        accounts: held.length,
        exhausted: out.length,
        ...(next !== undefined
          ? { nextResetsAt: next.until, ...(next.label ? { nextLabel: next.label } : {}) }
          : {}),
      };
    },
    resolveCredential: (model, turn) => adapter(model).resolveCredential(model, turn),
    // Codex's own reading first; otherwise the Claude probe.
    limitInfo: (accountId) =>
      accountId === undefined
        ? undefined
        : (o.codex.limitInfo(accountId) ?? o.claude.limitInfo(accountId)),
  };
}
