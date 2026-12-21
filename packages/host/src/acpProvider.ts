// The ACP provider adapter (spec/02 § Provider adapters). An agent's credential
// is its provider key or its own sign-in, which only the agent can judge: a turn
// is refused here only for an agent that is not installed, or one the agent
// itself last said was signed out.

import { parseAcpModel } from '@patch/wire';
import type { AccountState } from './accounts/accountState.js';
import { credentialOutcome } from './accounts/credentialOutcome.js';
import type { AcpBackend } from './acpBackend.js';
import type { AcpAccounts } from './acpAccounts.js';
import type { AcpRegistry } from './acpRegistry.js';
import type { ProviderAdapter } from './providerAdapters.js';

/** ACP states no reset and has no usage reading, so a refused account is tried again after this. */
export const ACP_REFUSAL_HOLD_MS = 60 * 60_000;

export function acpProvider(o: {
  acpBackend: AcpBackend;
  acpRegistry: AcpRegistry;
  acpAccounts: AcpAccounts;
  state: AccountState;
}): ProviderAdapter {
  const { acpRegistry, acpAccounts } = o;
  return {
    run: () => {
      throw new Error('An ACP agent runs a chat on its session, not as a turn of its own');
    },
    openChatSession: (opts) => o.acpBackend.openChatSession(opts),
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
      // without runs on a provider key.
      if (agent.apiKeyEnv === undefined || acpAccounts.forAgent(agent.id).length === 0) {
        return { ok: true, accessToken: '' };
      }
      return credentialOutcome(
        o.state.chooser.choose({
          scope: `acp:${agent.id}`,
          model,
          chosen: turn?.chosenAccountId,
          pin: turn?.preferredAccountId,
          sessionAccount: turn?.sessionAccountId,
          starting: turn !== undefined && turn.check !== true,
        }),
        async (account) => ({ ok: true, accessToken: '', accountId: account.id }),
      );
    },
    accountScope: (model) => {
      const agentId = parseAcpModel(model)?.agentId;
      if (agentId === undefined) throw new Error(`${model ?? 'This model'} is not an ACP model`);
      return `acp:${agentId}`;
    },
    unstatedResetHoldMs: ACP_REFUSAL_HOLD_MS,
    ownConfigs: () => [],
  };
}
