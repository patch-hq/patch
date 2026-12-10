// The providers Settings → Providers draws (spec/10 § Backend credentials).
//
// Each provider is one entry: what it is called, which limit windows it
// reports, how its accounts are read and written, and the choices that add
// one. Claude and ChatGPT come from the provider table in @patch/wire; every
// ACP agent that takes an API key is one more, from the configured agent list.
// The page draws every entry the same way, so a twentieth provider is a
// twentieth entry — not a twentieth branch.

import React from 'react';
import {
  accountsForBackend,
  resolveAcpAgents,
  type AccountState,
  type AccountStrategy,
  type AcpAgentConfig,
  type ClaudeBedrock,
  type HostAccountSummary,
} from '@patch/wire';
import { api, type SharedBackendId, type SharedState } from '../../api/rest';
import type { UsageScope } from '../../lib/usage';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { acpChoices, chatgptChoices, claudeChoices, type AddChoice } from './addChoices';
import { ChatGPTSignInFlow, ClaudeSignInFlow } from './SignInFlows';
import { writeShared } from './sharedWrite';

/** One account as the server stores it, whichever provider it is for. */
export interface SharedRow {
  id: string;
  label: string;
  connected: boolean;
  email?: string;
  organizationId?: string;
  kind?: 'chatgpt' | 'apiKey';
  /** The last four characters of a key the server holds for it. */
  last4?: string;
  /** The account's one state, from the server (spec/10 § Account states). */
  state?: AccountState;
  /** In the order (spec/10 § Choosing an account); absent reads as on. */
  auto?: boolean;
  bedrock?: ClaudeBedrock;
}

/** What an account can be changed to; the entry says how each reaches the server. */
export interface AccountChange {
  label?: string;
  auto?: boolean;
  /** A new key, for a provider whose accounts take one. */
  key?: string;
}

export interface ProviderEntry {
  /** The backend id the hosts report accounts under, and what test ids are built from. */
  key: string;
  name: string;
  /** The limit windows the provider reports, in order; none for one that reports none. */
  windows: readonly UsageScope[];
  strategy: AccountStrategy;
  accounts: SharedRow[];
  /** The freshest reading of each account any host has taken. */
  readings: ReadonlyMap<string, HostAccountSummary>;
  setStrategy: (strategy: AccountStrategy) => Promise<boolean>;
  order: (ids: string[]) => Promise<boolean>;
  update: (id: string, change: AccountChange) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  /** Replacing the key of an API-key account, as the field is worded. */
  replaceKey?: { detail: string; placeholder: string };
  /** Signing an account in again, drawn under its row. */
  signIn?: {
    detail: string;
    Flow: (props: { accountId: string; onDone: () => void }) => React.ReactElement;
  };
  /** The ways to add an account. */
  add: AddChoice[];
}

/** The freshest reading of every account of one backend, across the hosts: one pass, however many accounts. */
export function freshestReadings(
  hosts: Readonly<Record<string, HostPresence>>,
  backendKey: string,
): Map<string, HostAccountSummary> {
  const best = new Map<string, HostAccountSummary>();
  for (const host of Object.values(hosts)) {
    for (const summary of host.accounts[backendKey]?.accounts ?? []) {
      const have = best.get(summary.id);
      if (have === undefined || (summary.usage?.at ?? 0) > (have.usage?.at ?? 0)) {
        best.set(summary.id, summary);
      }
    }
  }
  return best;
}

type Secrets = SharedState['secrets'];

/** Claude and ChatGPT share the `/api/accounts/<backend>` routes. */
function sharedEntry(
  backendId: SharedBackendId,
  name: string,
  secrets: Secrets,
  strategy: AccountStrategy,
  readings: Map<string, HostAccountSummary>,
  rest: Pick<ProviderEntry, 'windows' | 'add' | 'replaceKey' | 'signIn'>,
): ProviderEntry {
  return {
    key: backendId,
    name,
    strategy,
    readings,
    accounts: [...accountsForBackend<SharedRow>(secrets, backendId)],
    setStrategy: (next) =>
      writeShared(`${name} strategy`, () => api.setAccountStrategy(backendId, next)),
    order: (ids) => writeShared(`${name} order`, () => api.orderAccounts(backendId, ids)),
    update: (id, { key, ...change }) =>
      writeShared('Save', () =>
        api.updateAccount(backendId, id, {
          ...change,
          ...(key === undefined ? {} : { token: key }),
        }),
      ),
    remove: (id) => writeShared('Remove', () => api.removeAccount(backendId, id)),
    ...rest,
  };
}

function acpEntry(
  agent: AcpAgentConfig,
  secrets: Secrets,
  strategy: AccountStrategy,
  readings: Map<string, HostAccountSummary>,
): ProviderEntry {
  return {
    key: `acp-${agent.id}`,
    name: agent.label,
    windows: [],
    strategy,
    readings,
    accounts: (secrets.acp ?? [])
      .filter((a) => a.agentId === agent.id)
      .map((a) => ({ ...a, kind: 'apiKey' as const, connected: true })),
    setStrategy: (next) =>
      writeShared(`${agent.label} strategy`, () => api.setAcpStrategy(agent.id, next)),
    order: (ids) => writeShared(`${agent.label} order`, () => api.orderAcpAccounts(agent.id, ids)),
    update: (id, { key, ...change }) =>
      writeShared('Save', () =>
        key === undefined
          ? api.updateAcpAccount(agent.id, id, change)
          : api.replaceAcpKey(agent.id, id, key),
      ),
    remove: (id) => writeShared('Remove', () => api.removeAcpAccount(agent.id, id)),
    replaceKey: { detail: `Use a different ${agent.label} API key`, placeholder: 'Paste API key' },
    add: acpChoices(agent),
  };
}

/** Claude, ChatGPT, then every ACP agent that takes an API key, as the page draws them; null until settings load. */
export function useProviderEntries(): ProviderEntry[] | null {
  const shared = useSettingsStore((s) => s.data?.shared ?? null);
  const strategies = useSettingsStore((s) => s.data?.preferences.accountStrategy);
  const configured = useSettingsStore((s) => s.data?.preferences.acpAgents);
  const hosts = usePresenceStore((s) => s.hosts);
  return React.useMemo(() => {
    if (shared === null || strategies === undefined) return null;
    const acpReadings = freshestReadings(hosts, 'acp');
    return [
      sharedEntry(
        'claude-code',
        'Claude',
        shared.secrets,
        strategies.claude,
        freshestReadings(hosts, 'claude-code'),
        {
          windows: ['session', 'week', 'overage'],
          add: claudeChoices,
          replaceKey: {
            detail: 'Use a different Anthropic API key for this account',
            placeholder: 'sk-ant-api03-…',
          },
          signIn: { detail: 'Sign in with Claude in your browser', Flow: ClaudeSignInFlow },
        },
      ),
      sharedEntry(
        'codex',
        'ChatGPT',
        shared.secrets,
        strategies.codex,
        freshestReadings(hosts, 'codex'),
        {
          windows: ['session', 'week'],
          add: chatgptChoices,
          signIn: {
            detail: 'Sign in with ChatGPT using a code you approve on any device',
            Flow: ChatGPTSignInFlow,
          },
        },
      ),
      ...resolveAcpAgents(configured)
        .filter((a) => a.apiKeyEnv !== undefined)
        .map((a) => acpEntry(a, shared.secrets, strategies.acp?.[a.id] ?? 'priority', acpReadings)),
    ];
  }, [shared, strategies, configured, hosts]);
}
