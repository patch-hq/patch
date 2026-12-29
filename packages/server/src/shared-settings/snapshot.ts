import { hostSecrets } from '../provider-refresh.js';
import { claudeEnvHeld, heldCredentials, heldMcpServers, splitClaudeEnv } from './held.js';
import {
  EMPTY_SHARED_SECRETS,
  PROVIDER_KEY_MIN_LENGTH,
  PROVIDER_KEYS,
  accountDisplayLabel,
  type HostSettingsState,
  type SettingsChangedEvent,
  type SharedClaudeAccount,
  type SharedCodexAccount,
  type SharedSecretsSummary,
  type AccountState,
  type AccountUsage,
  type WireEvent,
  isAnthropicApiKey,
  type SharedAcpAccount,
  type ClaudeBedrock,
  bedrockAtCap,
  bedrockCapResetsAt,
  SESSION_HISTORY_PROTOCOL,
} from '@patch/wire';
import { type SettingsStore } from './store.js';

/** A Bedrock account as surfaces see it: the applied spend ids are for its host only. */
function withoutSpendIds({ spendIds: _forHost, ...bedrock }: ClaudeBedrock): ClaudeBedrock {
  return bedrock;
}

/** The first protocol on which a host asks for each credential as it uses it. */
const HELD_PROTOCOL = 21;
/**
 * The first protocol on which every host names the chat an agent's request comes from. A request from an
 * older one cannot be told from the host's own, so its agents are kept to their own chats by the switch it knows.
 */
const NAMES_ASKING_CHAT_PROTOCOL = 22;

export class Snapshots {
  private readonly changeListeners = new Set<() => void>();
  private readonly accountStateListeners = new Set<() => void>();
  /** States as last sent, to tell surfaces only when one changed. */
  sentStates: Map<string, string>;
  /** Hosts whose provider keys (settings and environment) are in the account's store. */
  readonly applied = new Map<string, { version?: number; error?: string }>();

  constructor(private readonly store: SettingsStore) {
    this.sentStates = this.stateKeys();
  }

  /** An account's label as surfaces show it, whichever backend it signs in to. */
  accountName(accountId: string): string | undefined {
    const { claude, codex, acp } = this.store.secrets;
    const found = [...claude, ...codex, ...(acp ?? [])].find((a) => a.id === accountId);
    return found && accountDisplayLabel(found.label);
  }

  secretsSummary(): SharedSecretsSummary {
    return {
      claude: this.store.secrets.claude.map((a) => ({
        id: a.id,
        label: a.label,
        // A Bedrock account holds no credential; it is connected while its profile is signed in.
        connected: a.bedrock ? !this.store.bedrockSignedOut.has(a.id) : a.credential !== null,
        ...(a.credential?.email ? { email: a.credential.email } : {}),
        ...(a.credential && isAnthropicApiKey(a.credential.accessToken)
          ? { kind: 'apiKey' as const }
          : {}),
        ...(a.credential?.organizationId ? { organizationId: a.credential.organizationId } : {}),
        state: this.stateOf(a),
        ...this.usageOf(a.id),
        ...(a.auto !== undefined ? { auto: a.auto } : {}),
        ...(a.bedrock ? { bedrock: withoutSpendIds(a.bedrock) } : {}),
      })),
      codex: this.store.secrets.codex.map((a) => ({
        id: a.id,
        label: a.label,
        kind: a.kind,
        connected: a.authJson !== null,
        ...(a.email ? { email: a.email } : {}),
        state: this.stateOf(a),
        ...this.usageOf(a.id),
        ...(a.auto !== undefined ? { auto: a.auto } : {}),
      })),
      providerKeys: PROVIDER_KEYS.map(({ id }) => {
        const value = this.store.secrets.providerKeys[id];
        if (!value) return { id, set: false };
        const check = this.store.keyChecks.get(id);
        const workspaceId =
          id === 'anthropic' ? this.store.secrets.anthropicWorkspaceId : undefined;
        return {
          id,
          set: true,
          last4: value.slice(-4),
          ...(workspaceId ? { workspaceId } : {}),
          ...(check ? { check } : {}),
        };
      }),
      ...(this.store.secrets.acp
        ? {
            acp: this.store.secrets.acp.map((a) => ({
              id: a.id,
              agentId: a.agentId,
              label: a.label,
              ...(a.apiKey.length >= PROVIDER_KEY_MIN_LENGTH ? { last4: a.apiKey.slice(-4) } : {}),
              state: this.acpStateOf(a),
              ...(a.auto !== undefined ? { auto: a.auto } : {}),
            })),
          }
        : {}),
      ...(this.store.secrets.mcpOAuth
        ? {
            mcpOAuth: Object.entries(this.store.secrets.mcpOAuth).map(([url, c]) => {
              const error = this.store.mcpOAuthErrors.get(url);
              return {
                url,
                ...(c.expiresAt !== undefined ? { expiresAt: c.expiresAt } : {}),
                ...(error ? { error } : {}),
              };
            }),
          }
        : {}),
      ...(this.store.secrets.mcpTokens
        ? { mcpTokens: Object.keys(this.store.secrets.mcpTokens) }
        : {}),
      ...(this.store.secrets.endpointKeys
        ? {
            endpointKeys: Object.entries(this.store.secrets.endpointKeys).map(([id, value]) => ({
              id,
              ...(value.length >= PROVIDER_KEY_MIN_LENGTH ? { last4: value.slice(-4) } : {}),
            })),
          }
        : {}),
    };
  }

  problemText(): string {
    if (this.store.problem !== undefined) return this.store.problem;
    const renewals = [...this.store.renewalErrors].map(([id, message]) => {
      const label = [...this.store.secrets.claude, ...this.store.secrets.codex].find(
        (a) => a.id === id,
      )?.label;
      return `${label ?? id}: ${message}`;
    });
    return [...renewals, ...this.refusedHosts()].join('; ');
  }

  /** Online computers that went back to a version which is never sent sign-ins (deploy.md § Going back). */
  private refusedHosts(): string[] {
    return this.store.opts
      .onlineHostIds()
      .filter((id) => {
        const protocol = this.store.opts.hostProtocol(id);
        return protocol !== undefined && protocol < HELD_PROTOCOL && this.store.heldHosts.has(id);
      })
      .map(
        (id) =>
          `${this.store.opts.hostName(id)} runs an older version of Patch than it did, so it is not sent sign-ins and its chats cannot sign in. Update Patch on that computer.`,
      );
  }

  /** The usage field of an account's summary: absent until a host has read one. */
  usageOf(accountId: string): { usage?: AccountUsage } {
    const usage = this.store.accountStates.usageFor(accountId);
    return usage ? { usage } : {};
  }

  stateOf(a: SharedClaudeAccount | SharedCodexAccount): AccountState {
    if ('bedrock' in a && a.bedrock) return this.bedrockStateOf(a.id, a.bedrock);
    const hasCredential = 'credential' in a ? a.credential !== null : a.authJson !== null;
    const apiKey =
      'credential' in a
        ? a.credential !== null && isAnthropicApiKey(a.credential.accessToken)
        : a.kind === 'apiKey';
    const renewalError = this.store.renewalErrors.get(a.id);
    return this.store.accountStates.stateFor(a.id, {
      hasCredential,
      renewalError,
      apiKey,
    });
  }

  /**
   * A Bedrock account's state (spec/10 § Spending caps): signed out when its
   * host says the profile is, limited until the first of next month (UTC) once
   * the month's spend reaches the cap, otherwise what its host reported.
   */
  bedrockStateOf(id: string, bedrock: ClaudeBedrock): AccountState {
    const reported = this.store.accountStates.stateFor(id, {
      hasCredential: !this.store.bedrockSignedOut.has(id),
      // Like an API key it has no subscription windows: no reading is about it.
      apiKey: true,
    });
    if (reported.state === 'signed_out' || reported.state === 'out') return reported;
    const now = (this.store.opts.now ?? Date.now)();
    if (bedrockAtCap(bedrock, now)) return { state: 'limited', until: bedrockCapResetsAt(now) };
    return reported;
  }

  /**
   * An ACP account's state, from what its agent said on each host (decision
   * 24): a refused key or missing sign-in is signed out, a limit is limited.
   * ACP carries no usage windows; the host reports a turn the agent completed
   * on the account as a reading taken then, which is what shows credit again
   * after a limit that stated no reset.
   */
  acpStateOf(a: SharedAcpAccount): AccountState {
    return this.store.accountStates.stateFor(a.id, { hasCredential: true });
  }

  stateKeys(): Map<string, string> {
    const out = new Map<string, string>();
    for (const a of [...this.store.secrets.claude, ...this.store.secrets.codex]) {
      out.set(a.id, JSON.stringify(this.stateOf(a)));
    }
    for (const a of this.store.secrets.acp ?? []) out.set(a.id, JSON.stringify(this.acpStateOf(a)));
    return out;
  }

  /** The state of one account, or undefined for an id the server does not hold. */
  accountState(accountId: string): AccountState | undefined {
    const account = [...this.store.secrets.claude, ...this.store.secrets.codex].find(
      (a) => a.id === accountId,
    );
    if (account) return this.stateOf(account);
    const acp = (this.store.secrets.acp ?? []).find((a) => a.id === accountId);
    if (acp) return this.acpStateOf(acp);
    return undefined;
  }

  /** Hear every time the settings change, after surfaces have been told. */
  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  broadcastChanged(): void {
    this.store.opts.broadcast(this.changedEvent());
    for (const listener of this.changeListeners) listener();
  }

  /** Hear when a fact behind any account's state moved, so what rests on it is worked out again. */
  onAccountStates(listener: () => void): () => void {
    this.accountStateListeners.add(listener);
    return () => this.accountStateListeners.delete(listener);
  }

  /** A fact behind an account's state moved: tell surfaces if a state actually changed. */
  accountStatesChanged(): void {
    const next = this.stateKeys();
    const same =
      next.size === this.sentStates.size &&
      [...next].every(([id, state]) => this.sentStates.get(id) === state);
    this.sentStates = next;
    if (!same) this.broadcastChanged();
    for (const listener of this.accountStateListeners) {
      try {
        listener();
      } catch (err) {
        this.store.opts.logger?.error({ err }, 'shared settings: an account state listener threw');
      }
    }
  }

  hostStates(): HostSettingsState[] {
    return [...this.applied.entries()].map(([hostId, s]) => ({
      hostId,
      ...(s.version !== undefined ? { appliedVersion: s.version } : {}),
      ...(s.error ? { error: s.error } : {}),
    }));
  }

  changedEvent(): SettingsChangedEvent {
    this.sentStates = this.stateKeys();
    return {
      type: 'settings.changed',
      version: this.store.version,
      settings: this.store.current(),
      secrets: this.secretsSummary(),
      hosts: this.hostStates(),
      ...(this.problemText() ? { problem: this.problemText() } : {}),
    };
  }

  snapshotFor(hostId: string): WireEvent {
    const { webBotAuthKey: _serverOnlyIdentity, ...sharedSecrets } = this.store.secrets;
    // A Bedrock account runs on its own host only, and only on a host that
    // says it can run one; no other host ever sees it (spec/10 § Backend credentials).
    const capable = this.store.bedrockHosts.has(hostId);
    const forHost = {
      ...sharedSecrets,
      claude: sharedSecrets.claude.filter(
        (a) => !a.bedrock || (capable && a.bedrock.hostId === hostId),
      ),
    };
    const elsewhere = sharedSecrets.claude.filter((a) => !forHost.claude.includes(a));
    const settings = this.store.current();
    if ((this.store.opts.hostProtocol(hostId) ?? 0) < NAMES_ASKING_CHAT_PROTOCOL) {
      settings.agentsControlChats = false;
    }
    // A host below SESSION_HISTORY_PROTOCOL reads settings strictly and would refuse a key it does not know.
    const settingsForHost: Partial<typeof settings> = settings;
    if ((this.store.opts.hostProtocol(hostId) ?? 0) < SESSION_HISTORY_PROTOCOL) {
      delete settingsForHost.archivedSessionHistoryDays;
    }
    const header = {
      type: 'settings.snapshot' as const,
      hostId,
      version: this.store.version,
      settings,
      ...(elsewhere.length > 0
        ? { claudeHeldElsewhere: elsewhere.map((a) => ({ id: a.id, label: a.label })) }
        : {}),
    };
    if (this.store.heldHosts.has(hostId)) {
      const claude = splitClaudeEnv(header.settings.claudeSettingsJson);
      return {
        ...header,
        settings: {
          ...header.settings,
          claudeSettingsJson: claude.text,
          harnessMcpServers: heldMcpServers(header.settings.harnessMcpServers, sharedSecrets),
        },
        secrets: EMPTY_SHARED_SECRETS,
        held: { ...heldCredentials(forHost), ...claudeEnvHeld(claude.env) },
      };
    }
    // A host below protocol 21 has no way to ask for one credential, so it is
    // still sent them all. This goes when MIN_HOST_PROTOCOL reaches 21.
    return {
      ...header,
      secrets: hostSecrets(forHost, (account) => {
        this.store.renewalErrors.set(
          account.id,
          `${account.label}: stored sign-in is not valid JSON; sign in again`,
        );
        this.store.opts.logger?.error(
          { accountId: account.id, hostId },
          'shared settings: ChatGPT account has malformed authJson and was left out of the snapshot',
        );
      }),
    };
  }

  pushAll(): void {
    if (this.store.syncing) {
      for (const hostId of this.store.opts.onlineHostIds()) {
        this.store.opts.sendToHost(hostId, this.snapshotFor(hostId));
      }
    }
    this.broadcastChanged();
  }

  /** Remember a host that has spoken protocol 21: it is never sent credentials again. */
  private noteProtocol(hostId: string): void {
    const protocol = this.store.opts.hostProtocol(hostId);
    if (protocol === undefined) return;
    if (protocol >= HELD_PROTOCOL) {
      if (this.store.heldHosts.has(hostId)) return;
      this.store.heldHosts.add(hostId);
      this.store.persist({ secrets: false });
    } else if (this.store.heldHosts.has(hostId)) {
      this.store.opts.logger?.error(
        { hostId, protocol },
        'a host that has spoken protocol 21 now claims an older one; it is not sent credentials',
      );
      // Said to the person too: the settings banner carries it.
      this.store.opts.broadcast(this.changedEvent());
    }
  }

  /** A host connected: send it the snapshot. */
  hostOnline(hostId: string): void {
    this.noteProtocol(hostId);
    if (!this.store.syncing) return;
    this.store.opts.sendToHost(hostId, this.snapshotFor(hostId));
  }
}
