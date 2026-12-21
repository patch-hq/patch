import { randomUUID } from 'node:crypto';
import {
  PROVIDER_KEY_MIN_LENGTH,
  type AccountStrategy,
  ProviderKeyId,
  resolveAcpAgents,
  type AcpAgentConfig,
  type SharedAcpAccount,
} from '@patch/wire';
import { checkProviderKey } from '../provider-key-check.js';
import { SettingsError } from './types.js';
import { type SettingsStore } from './store.js';
import { update } from './update.js';
import { placeByAuto } from './accounts.js';

/** The agent an account can be added for: known, and taking an API key. */
function acpAgentFor(
  store: SettingsStore,
  agentId: string,
): AcpAgentConfig & { apiKeyEnv: string } {
  const agent = resolveAcpAgents(store.settings.acpAgents).find((a) => a.id === agentId);
  if (!agent) throw new SettingsError(404, 'unknown_agent', `No ACP agent ${agentId}`);
  if (agent.apiKeyEnv === undefined) {
    throw new SettingsError(
      400,
      'no_api_key',
      `${agent.label} takes no API key; it runs on its own sign-in on each host`,
    );
  }
  return agent as AcpAgentConfig & { apiKeyEnv: string };
}

/**
 * A key fit to store for `agent`: well formed, not already connected, and
 * accepted by the provider where the agent names a check. A refusal stores
 * nothing; so does a check that could not reach the provider, since neither
 * says the key works.
 */
async function validAcpKey(
  store: SettingsStore,
  agent: AcpAgentConfig,
  value: string,
  replacing?: string,
): Promise<string> {
  const key = value.trim();
  if (key.length < PROVIDER_KEY_MIN_LENGTH || /\s/.test(key)) {
    throw new SettingsError(
      400,
      'invalid_value',
      `A key must be at least ${PROVIDER_KEY_MIN_LENGTH} characters with no whitespace`,
    );
  }
  const clash = (store.secrets.acp ?? []).find(
    (a) => a.agentId === agent.id && a.apiKey === key && a.id !== replacing,
  );
  if (clash) {
    throw new SettingsError(
      409,
      'account_exists',
      `That key is already connected as ${clash.label}`,
    );
  }
  if (agent.apiKeyCheck !== undefined) {
    if (!ProviderKeyId.isKnown(agent.apiKeyCheck)) {
      throw new SettingsError(
        400,
        'unknown_provider',
        `This server cannot check a ${agent.apiKeyCheck} key: it is older than the app that set the agent up. Update the server.`,
      );
    }
    const check = await checkProviderKey(agent.apiKeyCheck, key, store.opts.keyCheckFetch);
    if (check.status === 'rejected') {
      throw new SettingsError(400, 'credential_rejected', 'The provider refused this key');
    }
    if (check.status === 'unreachable') {
      throw new SettingsError(
        502,
        'credential_unreachable',
        'Could not reach the provider to check the key',
      );
    }
  }
  return key;
}

/** Sign an ACP agent in with an API key: a new account, last in its order. */
export async function addAcpAccount(
  store: SettingsStore,
  agentId: string,
  apiKey: string,
  label?: string,
): Promise<SharedAcpAccount> {
  store.requireSecrets();
  const agent = acpAgentFor(store, agentId);
  const key = await validAcpKey(store, agent, apiKey);
  const held = (store.secrets.acp ?? []).filter((a) => a.agentId === agentId);
  const account: SharedAcpAccount = {
    id: randomUUID(),
    agentId,
    label: label?.trim() || (held.length === 0 ? agent.label : `${agent.label} ${held.length + 1}`),
    apiKey: key,
  };
  store.secrets.acp = [...(store.secrets.acp ?? []), account];
  store.opts.logger?.info({ accountId: account.id, agentId }, 'shared settings: ACP account added');
  store.commit({ secrets: true });
  return account;
}

function findAcp(store: SettingsStore, agentId: string, accountId: string): SharedAcpAccount {
  const account = (store.secrets.acp ?? []).find(
    (a) => a.id === accountId && a.agentId === agentId,
  );
  if (!account) {
    throw new SettingsError(404, 'account_not_found', `No ${agentId} account ${accountId}`);
  }
  return account;
}

/** Sign in again: a new key on the same account, keeping its id, label and position. */
export async function replaceAcpKey(
  store: SettingsStore,
  agentId: string,
  accountId: string,
  apiKey: string,
): Promise<void> {
  store.requireSecrets();
  findAcp(store, agentId, accountId);
  const key = await validAcpKey(store, acpAgentFor(store, agentId), apiKey, accountId);
  // Looked up again: the account may have gone while the check was out.
  findAcp(store, agentId, accountId).apiKey = key;
  store.accountStates.credentialReplaced(accountId);
  store.commit({ secrets: true });
}

/** One agent's accounts in a new order: every account, each once. The order is the priority. */
export function orderAcp(store: SettingsStore, agentId: string, accountIds: string[]): void {
  store.requireSecrets();
  const all = store.secrets.acp ?? [];
  const held = all.filter((a) => a.agentId === agentId).map((a) => a.id);
  const unknown = accountIds.filter((id) => !held.includes(id));
  const missing = held.filter((id) => !accountIds.includes(id));
  if (unknown.length || missing.length || new Set(accountIds).size !== accountIds.length) {
    throw new SettingsError(
      400,
      'invalid_order',
      `The order must name each ${agentId} account exactly once (holds: ${held.join(', ') || 'none'})`,
    );
  }
  const ordered = accountIds.map((id) => all.find((a) => a.id === id)!);
  // The agent's accounts take the places its accounts held; other agents' stay put.
  let next = 0;
  store.secrets.acp = all.map((a) => (a.agentId === agentId ? ordered[next++]! : a));
  store.commit({ secrets: true });
}

/** How a turn picks among one ACP agent's accounts (spec/10 § Choosing an account). */
export function setAcpStrategy(
  store: SettingsStore,
  agentId: string,
  strategy: AccountStrategy,
): void {
  acpAgentFor(store, agentId);
  const acp = { ...store.settings.accountStrategy.acp, [agentId]: strategy };
  update(store, { accountStrategy: { ...store.settings.accountStrategy, acp } });
}

/** Rename an ACP account, or put it in the order or take it out. */
export function updateAcpAccount(
  store: SettingsStore,
  agentId: string,
  accountId: string,
  edit: { label?: string | undefined; auto?: boolean | undefined },
): void {
  store.requireSecrets();
  const account = findAcp(store, agentId, accountId);
  if (edit.label !== undefined) {
    if (!edit.label.trim())
      throw new SettingsError(400, 'invalid_input', 'A label cannot be empty');
    account.label = edit.label.trim();
  }
  if (edit.auto !== undefined && edit.auto !== (account.auto ?? true)) {
    account.auto = edit.auto;
    store.secrets.acp = placeByAuto(store.secrets.acp ?? [], account, (a) => a.agentId === agentId);
  }
  store.commit({ secrets: true });
}

export function removeAcpAccount(store: SettingsStore, agentId: string, accountId: string): void {
  store.requireSecrets();
  findAcp(store, agentId, accountId);
  const rest = (store.secrets.acp ?? []).filter((a) => a.id !== accountId);
  // Absent rather than empty, so a snapshot with none is unchanged for older hosts.
  if (rest.length === 0) delete store.secrets.acp;
  else store.secrets.acp = rest;
  store.accountStates.forget(accountId);
  store.commit({ secrets: true });
}
