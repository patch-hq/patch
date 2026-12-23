// Handing a host the one credential it is about to use (spec/10 § Credentials on
// a host). Every answer, given or refused, is logged without the value.
//
// The limit of these checks: a host is believed about its own chats and which
// account each picked (`auto` and pins route turns; they are not enforced here).
// A process that has taken a host's key can ask for any connected account, one
// at a time.

import type { CredentialRequestEvent, CredentialResponseEvent } from '@patch/wire';
import { refreshOpenAI, tokenExpiry, validAuthJson } from '../provider-refresh.js';
import { splitClaudeEnv, urlDigest } from './held.js';
import { type SettingsStore } from './store.js';

/** How often a host saying a token was refused makes the server renew it. */
const FORCED_RENEW_EVERY_MS = 60_000;
/** A token with less than this left is renewed before it is handed out. */
const RENEW_AHEAD_MS = 300_000;

type Granted = { value: string; chatgptAccountId?: string };

class Refused extends Error {}

export class Grants {
  private readonly forcedAt = new Map<string, number>();
  private readonly renewing = new Map<string, Promise<void>>();

  constructor(
    private readonly store: SettingsStore,
    private readonly renewMcp: () => Promise<void>,
  ) {}

  /** `hostId` is the socket the request came in on, never the frame's own claim. */
  async answer(hostId: string, request: CredentialRequestEvent): Promise<CredentialResponseEvent> {
    const what = {
      hostId,
      kind: request.kind,
      id: request.id,
      purpose: request.purpose,
      ...(request.chatId !== undefined ? { chatId: request.chatId } : {}),
    };
    const reply = { type: 'credential.response' as const, requestId: request.requestId };
    try {
      if (this.store.problem !== undefined) throw new Refused(this.store.problem);
      this.checkHost(hostId, request);
      const granted = await this.value(request);
      this.store.opts.logger?.info(what, 'credential handed to a host');
      return { ...reply, ...granted };
    } catch (err) {
      const reason = (err as Error).message;
      this.store.opts.logger?.warn({ ...what, reason }, 'credential refused to a host');
      return { ...reply, error: reason };
    }
  }

  private checkHost(hostId: string, request: CredentialRequestEvent): void {
    if (request.hostId !== hostId) throw new Refused('The request names another host');
    if (request.chatId === undefined) return;
    const owner = this.store.opts.chatHost?.(request.chatId);
    if (owner != null && owner !== hostId) throw new Refused('That chat is on another host');
  }

  private async value(request: CredentialRequestEvent): Promise<Granted> {
    const { secrets } = this.store;
    const missing = () => new Refused('The server holds no such credential');
    switch (request.kind) {
      case 'claude': {
        const account = secrets.claude.find((a) => a.id === request.id);
        if (!account?.credential) throw missing();
        return { value: account.credential.accessToken };
      }
      case 'codex':
        return this.codex(request);
      case 'acp': {
        const account = secrets.acp?.find((a) => a.id === request.id);
        if (!account) throw missing();
        return { value: account.apiKey };
      }
      case 'providerKey': {
        const value = (secrets.providerKeys as Record<string, string>)[request.id];
        if (!value) throw missing();
        return { value };
      }
      case 'endpointKey': {
        const value = secrets.endpointKeys?.[request.id];
        if (!value) throw missing();
        return { value };
      }
      case 'claudeEnv': {
        const { env } = splitClaudeEnv(this.store.current().claudeSettingsJson);
        if (env === undefined) throw missing();
        return { value: env };
      }
      case 'mcpServer': {
        const server = this.store.current().harnessMcpServers.find((s) => s.name === request.id);
        if (!server) throw missing();
        return { value: JSON.stringify(server) };
      }
      case 'mcp': {
        const named = (url: string) => urlDigest(url) === request.id;
        const tokened = Object.keys(secrets.mcpTokens ?? {}).find(named);
        if (tokened !== undefined) return { value: secrets.mcpTokens![tokened]! };
        await this.renewMcp();
        const url = Object.keys(this.store.secrets.mcpOAuth ?? {}).find(named);
        const signIn = url === undefined ? undefined : this.store.secrets.mcpOAuth![url];
        if (!signIn) throw missing();
        if (signIn.expiresAt !== undefined && signIn.expiresAt <= Date.now())
          throw new Refused('The sign-in has expired and could not be renewed; sign in again');
        return { value: signIn.accessToken };
      }
    }
  }

  private async codex(request: CredentialRequestEvent): Promise<Granted> {
    const account = this.store.secrets.codex.find((a) => a.id === request.id);
    if (!account?.authJson) throw new Refused('The server holds no such credential');
    if (!validAuthJson(account.authJson))
      throw new Refused('The stored sign-in is not valid JSON; sign in again');
    if (account.kind === 'chatgpt') await this.renewCodex(request.id, request.renew === true);
    const auth = JSON.parse(account.authJson) as {
      OPENAI_API_KEY?: string;
      tokens?: { access_token?: string; account_id?: string };
    };
    if (account.kind === 'apiKey') {
      if (!auth.OPENAI_API_KEY) throw new Refused('The stored account has no API key');
      return { value: auth.OPENAI_API_KEY };
    }
    if (!auth.tokens?.access_token || !auth.tokens.account_id)
      throw new Refused('ChatGPT sign-in is unavailable. Sign in once in Settings.');
    return { value: auth.tokens.access_token, chatgptAccountId: auth.tokens.account_id };
  }

  /** One renewal at a time per account: the refresh token rotates, so two would spend each other's. */
  private renewCodex(id: string, refused: boolean): Promise<void> {
    const running = this.renewing.get(id);
    if (running) return running;
    const account = this.store.secrets.codex.find((a) => a.id === id);
    const before = account?.authJson;
    if (!account || !before) return Promise.resolve();
    const expiry = tokenExpiry(
      (JSON.parse(before) as { tokens?: { access_token?: string } }).tokens?.access_token ?? '',
    );
    const stale = expiry !== undefined && expiry <= Date.now() + RENEW_AHEAD_MS;
    const forced = refused && Date.now() - (this.forcedAt.get(id) ?? 0) >= FORCED_RENEW_EVERY_MS;
    if (!stale && !forced) return Promise.resolve();
    this.forcedAt.set(id, Date.now());
    const run = (this.store.opts.refreshOpenAI ?? refreshOpenAI)(before)
      .then((next) => {
        if (account.authJson !== before) return;
        account.authJson = next;
        this.store.renewalErrors.delete(id);
        this.store.commit({ secrets: true });
      })
      .finally(() => this.renewing.delete(id));
    this.renewing.set(id, run);
    return run;
  }
}
