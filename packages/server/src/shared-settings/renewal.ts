import { realMcpOAuthOps } from '../mcp-oauth.js';
import { tokenExpiry, refreshOpenAI, refreshClaude } from '../provider-refresh.js';
import { PROVIDER_KEYS, type ProviderKeyCheck, ProviderKeyId } from '@patch/wire';
import { checkProviderKey } from '../provider-key-check.js';
import { type SettingsStore } from './store.js';
import { type Snapshots } from './snapshot.js';

/** How often saved provider keys are checked again. */
const KEY_RECHECK_MS = 60 * 60_000;

export class Renewal {
  private renewal: Promise<void> | undefined;
  private renewalTimer: ReturnType<typeof setInterval> | undefined;
  private keyCheckTimer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly store: SettingsStore,
    private readonly snapshots: Snapshots,
  ) {}

  startCredentialRefresh(): void {
    void this.refreshCredentials();
    this.renewalTimer = setInterval(() => {
      void this.refreshCredentials();
      // A stated reset passing changes an account's state with no new fact.
      this.snapshots.accountStatesChanged();
    }, 60_000);
    this.renewalTimer.unref();
    void this.recheckProviderKeys();
    this.keyCheckTimer = setInterval(() => void this.recheckProviderKeys(), KEY_RECHECK_MS);
    this.keyCheckTimer.unref();
  }

  close(): void {
    if (this.renewalTimer) clearInterval(this.renewalTimer);
    if (this.keyCheckTimer) clearInterval(this.keyCheckTimer);
  }

  /**
   * Ask the provider whether the saved `id` key works and what it can power,
   * keep the answer and tell every surface. Returns null when no key is saved.
   * An unreachable provider says nothing about the key, so it never replaces a
   * previous verdict on it; the first check of a key records it either way.
   */
  async checkProviderKey(id: ProviderKeyId): Promise<ProviderKeyCheck | null> {
    const value = this.store.secrets.providerKeys[id];
    if (!value) return null;
    const workspaceId = id === 'anthropic' ? this.store.secrets.anthropicWorkspaceId : undefined;
    const check = await checkProviderKey(
      id,
      value,
      this.store.opts.keyCheckFetch,
      undefined,
      workspaceId,
    );
    // Replaced, revoked or moved to another workspace while the request was
    // out: the answer is for a setting that is gone.
    if (this.store.secrets.providerKeys[id] !== value) return null;
    if (id === 'anthropic' && this.store.secrets.anthropicWorkspaceId !== workspaceId) return null;
    const before = this.store.keyChecks.get(id);
    if (check.status === 'unreachable' && before && before.status !== 'unreachable') {
      this.store.opts.logger?.warn({ id }, 'Provider key check could not reach the provider');
      return before;
    }
    this.store.keyChecks.set(id, check);
    if (
      before?.status !== check.status &&
      (check.status === 'rejected' || check.status === 'limited')
    ) {
      this.store.opts.logger?.warn({ id, status: check.status }, 'Provider key check failed');
    }
    this.snapshots.broadcastChanged();
    return check;
  }

  /** Recheck every saved key, so a revoked or expired one is flagged. */
  async recheckProviderKeys(): Promise<void> {
    for (const { id } of PROVIDER_KEYS) await this.checkProviderKey(id);
  }

  refreshCredentials(): Promise<void> {
    if (this.renewal) return this.renewal;
    this.renewal = this.renewCredentials().finally(() => {
      this.renewal = undefined;
    });
    return this.renewal;
  }

  /** Renew each MCP sign-in close to expiry; a failure is shown on its row, never silent. */
  async renewMcpOAuth(): Promise<void> {
    for (const [url, before] of Object.entries(this.store.secrets.mcpOAuth ?? {})) {
      if (before.expiresAt === undefined || before.expiresAt > Date.now() + 300_000) continue;
      try {
        const next = await (this.store.opts.renewMcpOAuth ?? realMcpOAuthOps.renew)(before);
        if (this.store.secrets.mcpOAuth?.[url] !== before) continue;
        this.store.secrets.mcpOAuth = { ...this.store.secrets.mcpOAuth, [url]: next };
        this.store.mcpOAuthErrors.delete(url);
        this.store.commit({ secrets: true });
      } catch (error) {
        const message = (error as Error).message;
        if (this.store.mcpOAuthErrors.get(url) !== message) {
          this.store.mcpOAuthErrors.set(url, message);
          this.store.opts.logger?.warn({ url, err: message }, 'MCP sign-in renewal failed');
          this.snapshots.broadcastChanged();
        }
      }
    }
  }

  async renewCredentials(): Promise<void> {
    if (!this.store.syncing) return;
    await this.renewMcpOAuth();
    for (const account of [...this.store.secrets.claude, ...this.store.secrets.codex]) {
      try {
        if ('credential' in account) {
          const before = account.credential;
          if (!before?.refreshToken || !before.expiresAt || before.expiresAt > Date.now() + 300_000)
            continue;
          const next = await (this.store.opts.refreshClaude ?? refreshClaude)(before.refreshToken);
          if (account.credential !== before || !this.store.secrets.claude.includes(account))
            continue;
          account.credential = { ...before, ...next };
        } else {
          const before = account.authJson;
          if (account.kind !== 'chatgpt' || !before) continue;
          const auth = JSON.parse(before);
          const expiry = tokenExpiry(auth.tokens?.access_token ?? '');
          if (!expiry || expiry > Date.now() + 300_000) continue;
          const next = await (this.store.opts.refreshOpenAI ?? refreshOpenAI)(before);
          if (account.authJson !== before || !this.store.secrets.codex.includes(account)) continue;
          account.authJson = next;
        }
        this.store.renewalErrors.delete(account.id);
        this.store.commit({ secrets: true });
      } catch (error) {
        this.store.renewalErrors.set(account.id, (error as Error).message);
        this.store.opts.logger?.warn({ accountId: account.id }, 'Provider sign-in renewal failed');
        this.snapshots.sentStates = this.snapshots.stateKeys();
        this.snapshots.broadcastChanged();
      }
    }
  }
}
