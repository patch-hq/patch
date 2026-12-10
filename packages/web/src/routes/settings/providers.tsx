// The providers Settings → Providers and the welcome step draw (spec/10 §
// Backend credentials).
//
// Each provider is one entry: what it is called, which limit windows it
// reports, how its accounts are read and written, and the choices that add one.
// Claude and ChatGPT come from the provider table in @patch/wire; every ACP
// agent that takes an API key is one more, from the configured agent list. The
// page walks `useProviderEntries()` and draws each the same way, so a
// twentieth provider is a twentieth entry — not a twentieth branch.

import type { JSX } from 'react';
import { useMemo } from 'react';
import {
  accountsForBackend,
  resolveAcpAgents,
  type AccountState,
  type AccountStrategy,
  type AcpAgentConfig,
  type ClaudeBedrock,
  type HostAccountSummary,
} from '@patch/wire';
import { api, type SharedBackendId, type SharedState } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { ChatGPTSignIn } from '../../components/ChatGPTSignIn.js';
import { ClaudeSignIn } from '../../components/ClaudeSignIn.js';
import type { UsageScope } from '../../lib/usage.js';
import { writeShared } from './sharedWrite.js';
import { acpChoices, chatgptChoices, claudeChoices, type AddChoice } from './addChoices.js';
import { editBedrock, BedrockForm, type BedrockFormValues } from './BedrockForm.js';
import { AddChatGPTAccount, WelcomeClaudeControls } from './addChoices.js';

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
  /** A Claude on Amazon Bedrock account. */
  bedrock?: ClaudeBedrock;
}

/** What an account can be changed to; the entry says how each reaches the server. */
export interface AccountChange {
  label?: string;
  auto?: boolean;
  /** A new key or token, for a provider whose accounts take one. */
  key?: string;
}

export interface AccountOps {
  setStrategy: (strategy: AccountStrategy) => Promise<boolean>;
  order: (ids: string[]) => Promise<boolean>;
  update: (id: string, change: AccountChange) => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
}

/** What a provider's accounts let a person do beyond rename and remove. */
export interface AccountCaps {
  /** Replacing the key of an API-key account, as the prompt words it. */
  replaceKey?: { detail: string; placeholder: string };
  /** Signing an account in again, drawn under its row. */
  signIn?: {
    detail: string;
    Flow: (props: { accountId: string; onDone: () => void }) => JSX.Element;
  };
  /** Asking the hosts to read usage now. */
  refreshUsage?: boolean;
  /** The form that edits an account, for an account that has one. */
  editForm?: (row: SharedRow, onDone: () => void) => JSX.Element | null;
}

export interface ProviderEntry {
  /** The backend id the hosts report accounts under, and what test ids are built from. */
  key: string;
  name: string;
  /** The limit windows the provider reports, in the order they are drawn; none for a provider that reports none. */
  windows: readonly UsageScope[];
  strategy: AccountStrategy;
  accounts: SharedRow[];
  /** The freshest reading of each account any host has taken. */
  readings: ReadonlyMap<string, HostAccountSummary>;
  ops: AccountOps;
  caps: AccountCaps;
  /** The ways to add an account; one choice is added to directly. */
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

/** Writes to one of the two providers whose accounts share the `/api/accounts/<backend>` routes. */
function sharedOps(
  backendId: SharedBackendId,
  name: string,
  strategyOf: (s: AccountStrategy) => Promise<boolean>,
  replaceKeyAs: 'token' | null,
): AccountOps {
  return {
    setStrategy: strategyOf,
    order: (ids) => writeShared(`${name} order`, () => api.orderAccounts(backendId, ids)),
    update: (id, { key, ...change }) =>
      writeShared('save', () =>
        api.updateAccount(backendId, id, {
          ...change,
          ...(key !== undefined && replaceKeyAs ? { [replaceKeyAs]: key } : {}),
        }),
      ),
    remove: (id) => writeShared('remove', () => api.removeAccount(backendId, id)),
  };
}

function claudeEntry(
  secrets: Secrets,
  strategy: AccountStrategy,
  readings: Map<string, HostAccountSummary>,
): ProviderEntry {
  return {
    key: 'claude-code',
    name: 'Claude',
    windows: ['session', 'week', 'overage'],
    strategy,
    accounts: [...accountsForBackend<SharedRow>(secrets, 'claude-code')],
    readings,
    ops: sharedOps(
      'claude-code',
      'Claude',
      (next) => writeShared('Claude strategy', () => api.setAccountStrategy('claude-code', next)),
      'token',
    ),
    caps: {
      replaceKey: {
        detail: 'Use a different Anthropic API key for this account',
        placeholder: 'sk-ant-api03-…',
      },
      signIn: { detail: 'Sign in with Claude in your browser', Flow: ClaudeSignIn },
      refreshUsage: true,
      editForm: (row, onDone) => {
        if (!row.bedrock) return null;
        const before: BedrockFormValues = {
          label: row.label,
          hostId: row.bedrock.hostId,
          awsProfile: row.bedrock.awsProfile,
          awsRegion: row.bedrock.awsRegion,
          regionPrefix: row.bedrock.regionPrefix,
          monthlyCapUsd: row.bedrock.monthlyCapUsd,
          auto: row.auto !== false,
        };
        return (
          <BedrockForm
            key={row.id}
            initial={before}
            onSubmit={(after) => editBedrock(row.id, before, after)}
            onCancel={onDone}
          />
        );
      },
    },
    add: claudeChoices,
  };
}

function chatgptEntry(
  secrets: Secrets,
  strategy: AccountStrategy,
  readings: Map<string, HostAccountSummary>,
): ProviderEntry {
  return {
    key: 'codex',
    name: 'ChatGPT',
    windows: ['session', 'week'],
    strategy,
    accounts: [...accountsForBackend<SharedRow>(secrets, 'codex')],
    readings,
    ops: sharedOps(
      'codex',
      'ChatGPT',
      (next) => writeShared('ChatGPT strategy', () => api.setAccountStrategy('codex', next)),
      null,
    ),
    caps: {
      signIn: {
        detail: 'Sign in with ChatGPT using a code you approve on any device',
        Flow: ChatGPTSignIn,
      },
      refreshUsage: true,
    },
    add: chatgptChoices,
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
    accounts: (secrets.acp ?? [])
      .filter((a) => a.agentId === agent.id)
      .map((a) => ({ ...a, kind: 'apiKey' as const, connected: true })),
    readings,
    ops: {
      setStrategy: (next) =>
        writeShared(`${agent.label} strategy`, () => api.setAcpStrategy(agent.id, next)),
      order: (ids) =>
        writeShared(`${agent.label} order`, () => api.orderAcpAccounts(agent.id, ids)),
      update: (id, { key, ...change }) =>
        writeShared('save', () =>
          key !== undefined
            ? api.replaceAcpKey(agent.id, id, key)
            : api.updateAcpAccount(agent.id, id, change),
        ),
      remove: (id) => writeShared('remove', () => api.removeAcpAccount(agent.id, id)),
    },
    caps: {
      replaceKey: {
        detail: `Use a different ${agent.label} API key`,
        placeholder: 'Paste API key',
      },
    },
    add: acpChoices(agent),
  };
}

/** Claude, ChatGPT, then every ACP agent that takes an API key, as the page draws them. */
export function useProviderEntries(): ProviderEntry[] | null {
  const shared = usePreferencesStore((s) => s.shared);
  const strategies = usePreferencesStore((s) => s.preferences.accountStrategy);
  const configured = usePreferencesStore((s) => s.preferences.acpAgents);
  const hosts = usePresenceStore((s) => s.hosts);
  return useMemo(() => {
    if (shared === null) return null;
    const acpReadings = freshestReadings(hosts, 'acp');
    return [
      claudeEntry(shared.secrets, strategies.claude, freshestReadings(hosts, 'claude-code')),
      chatgptEntry(shared.secrets, strategies.codex, freshestReadings(hosts, 'codex')),
      ...resolveAcpAgents(configured)
        .filter((a) => a.apiKeyEnv !== undefined)
        .map((a) => acpEntry(a, shared.secrets, strategies.acp?.[a.id] ?? 'priority', acpReadings)),
    ];
  }, [shared, strategies, configured, hosts]);
}

/** What the welcome step and Hosts need of Claude and ChatGPT: their accounts, and the welcome card. */
export interface WelcomeProvider {
  id: SharedBackendId;
  /** The provider's card on the welcome step: titled by the company. */
  welcome: {
    name: string;
    testId: string;
    /** The sign-in controls on the card before any account is connected. */
    Controls: () => JSX.Element;
    /** How the provider's CLI is named while it installs on a host. */
    installName: string;
    installTestId: string;
  };
  rows: (secrets: Secrets) => SharedRow[];
}

export const PROVIDERS: readonly WelcomeProvider[] = [
  {
    id: 'claude-code',
    welcome: {
      name: 'Anthropic',
      testId: 'claude',
      Controls: WelcomeClaudeControls,
      installName: 'Claude Code',
      installTestId: 'claude',
    },
    rows: (secrets) => [...accountsForBackend<SharedRow>(secrets, 'claude-code')],
  },
  {
    id: 'codex',
    welcome: {
      name: 'OpenAI',
      testId: 'chatgpt',
      Controls: AddChatGPTAccount,
      installName: 'Codex',
      installTestId: 'codex',
    },
    rows: (secrets) => [...accountsForBackend<SharedRow>(secrets, 'codex')],
  },
];
