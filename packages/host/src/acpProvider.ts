// The ACP provider adapter (spec/02 § Provider adapters). An agent's credential
// is its provider key or its own sign-in, which only the agent can judge: a turn
// is refused here only for an agent that is not installed, or one the agent
// itself last said was signed out.

import { parseAcpModel } from '@patch/wire';
import type { AcpBackend } from './acpBackend.js';
import type { AcpAccounts, AcpRoute } from './acpAccounts.js';
import type { AcpRegistry } from './acpRegistry.js';
import type { ProviderAdapter } from './providerAdapters.js';

export function acpProvider(o: {
  acpBackend: AcpBackend;
  acpRegistry: AcpRegistry;
  acpAccounts: AcpAccounts;
  route: (preferredAccountId?: string) => AcpRoute;
}): ProviderAdapter {
  const { acpRegistry, acpAccounts } = o;
  return {
    run: (opts) => o.acpBackend.run(opts),
    resolveCredential: async (model, turn) => {
      const agentId = parseAcpModel(model)?.agentId;
      const agent = agentId !== undefined ? acpRegistry.agent(agentId) : undefined;
      if (!agent)
        return {
          ok: false,
          reason: `${model ?? 'This model'} is not an ACP agent this account has.`,
        };
      if (!acpRegistry.command(agent))
        return { ok: false, reason: `${agent.label} is not installed on this host.` };
      // An agent with accounts runs on one (the API key is the default); one
      // without runs on its own sign-in on this host, which is an account of
      // this host's alone, or on a provider key.
      const account =
        agent.apiKeyEnv !== undefined
          ? acpAccounts.resolve(agent.id, o.route(turn?.preferredAccountId), turn !== undefined)
          : undefined;
      const accountId = account?.id ?? acpAccounts.hostLogin(agent.id)?.id;
      return { ok: true, accessToken: '', ...(accountId ? { accountId } : {}) };
    },
    // A chat on an agent runs on, and can be locked to, that agent's accounts only.
    heldAccounts: (model) => {
      const agentId = parseAcpModel(model)?.agentId;
      return agentId !== undefined
        ? acpAccounts.forAgent(agentId).map((x) => ({ id: x.id, label: x.label }))
        : [];
    },
    accountLabel: (accountId) =>
      acpAccounts.get(accountId)?.label ??
      acpRegistry
        .agents()
        .map((a) => acpAccounts.hostLogin(a.id))
        .find((l) => l?.id === accountId)?.label,
    accountSpent: (accountId) => ({ spent: acpAccounts.isSkipped(accountId) }),
    // The agent refused this account with a limit: the turn runs again on the
    // next of the agent's accounts that has not been refused, if any.
    nextAccountAfterExhausted: (chat, id, message) =>
      id !== undefined
        ? acpAccounts.markLimited(id, message, o.route(chat.preferredAccountId))
        : undefined,
    accountRouting: () => undefined,
    // An ACP agent's own files are its own (`AcpAgentConfig.ownSettings`).
    ownConfigs: () => [],
  };
}
