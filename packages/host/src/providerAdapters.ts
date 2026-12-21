// The host's per-provider adapters (spec/02 § Provider adapters).
//
// One entry per provider, built where the host is wired together. Everything the
// host does that differs by provider — run a turn, resolve its credential,
// report its accounts — goes through the adapter for the chat's model, so the
// wiring never asks "is this Codex?". Adding a provider is adding an entry here;
// `adapterForModel` is the only lookup.

import type { AccountStrategy, ChatErrorCode, HarnessId } from '@patch/wire';
import { providerForModel } from '@patch/wire';
import type { BedrockRun } from './providers/claude/env.js';
import type { SdkBackend } from './sdkBackend.js';
import type { OwnConfigFile } from './providerSettings.js';

export type CredentialResult =
  /** `bedrock` set: a Claude on Amazon Bedrock account, `accessToken` `''`. */
  | {
      ok: true;
      accessToken: string;
      /** When the token stops working; absent when it never does (an env token). */
      expiresAt?: number;
      accountId?: string;
      bedrock?: BedrockRun;
    }
  /** `code` and `limit`: as `OAuthCheckResult` (chatRunner.ts). */
  | {
      ok: false;
      reason: string;
      code?: ChatErrorCode;
      limit?: {
        accountId: string;
        resetsAt?: number;
        kind?: 'limit' | 'out';
        rateLimitType?: string;
      };
    };

export interface TurnAccountHint {
  chatId: string;
  preferredAccountId?: string;
  sessionAccountId?: string;
  /** The account `canRun` answered `go` with: the turn starts on it and nothing is chosen again. */
  chosenAccountId?: string;
  /** Only asking where this chat would run (a spawn's check): no round-robin moves on. */
  check?: boolean;
}

export interface ProviderAdapter {
  /** Run a turn on this provider. */
  run: SdkBackend['run'];
  /** The chat's long-lived process on this provider. */
  openChatSession: SdkBackend['openChatSession'];
  /** The credential a turn on `model` runs under, or why there is none. */
  resolveCredential(model: string | undefined, turn?: TurnAccountHint): Promise<CredentialResult>;
  /** The accounts a chat on `model` draws from: a chooser scope (`accounts/accountChoice.ts`). */
  accountScope(model: string | undefined): string;
  /** What a chat on `model` waits for when this host holds no account for it; undefined: it runs without one. */
  noAccounts?(model: string | undefined): string | undefined;
  /** A turn was refused on this account for want of credit. */
  refused?(accountId: string): void;
  /** How long a refusal that states no reset holds, where no usage reading can lift it. */
  unstatedResetHoldMs?: number;
  /**
   * The provider's own configuration files on this host that its own settings
   * are written into (spec/10 § Provider settings), in the format its
   * descriptor declares. Empty for a provider with none here.
   */
  ownConfigs(): OwnConfigFile[];
}

/** What the host knows of one account's limits right now. */
export interface AccountLimitInfo {
  label?: string;
  /** The pool that RAN OUT, never the overflow pool that covers for these two. */
  scope?: 'session' | 'week';
  utilization?: number;
  resetsAt?: number;
  /** Extra usage could not cover it: why this is a stop, not a spill. */
  overageBlocked?: boolean;
  overageReason?: string;
}

export interface AccountRouting {
  strategy: AccountStrategy;
  accounts: number;
  exhausted: number;
  nextResetsAt?: number;
  nextLabel?: string;
}

export type ProviderAdapters = Record<HarnessId, ProviderAdapter>;

export function adapterForModel(
  adapters: ProviderAdapters,
  model: string | null | undefined,
): ProviderAdapter {
  return adapters[providerForModel(model)];
}

/** What an account question about one chat needs: its model picks the provider. */
export interface ChatAccountAsk {
  model: string | undefined;
  preferredAccountId?: string;
  sessionAccountId?: string;
}

/** What the chat engine asks about accounts, across providers. */
export interface AccountService {
  /** The accounts a chat on `model` can run on, or be locked to. */
  heldAccounts(model: string | undefined): Array<{ id: string; label: string }>;
  label(accountId: string): string | undefined;
  /** Is the account in the ledger, and until when. */
  spent(accountId: string): { spent: boolean; until?: number };
  /** Record that the account ran out and name the one to retry on, if any. */
  nextAfterExhausted(
    chat: ChatAccountAsk & { chatId: string },
    spentAccountId: string | undefined,
    message: string,
    limit?: { resetsAt?: number; kind?: string },
  ): string | undefined;
  routing(model: string | undefined): AccountRouting | undefined;
  /** The credential a turn on `model` runs under, or why there is none. */
  resolveCredential(model: string | undefined, turn?: TurnAccountHint): Promise<CredentialResult>;
  /** Is the chat waiting for credit: nothing it may use has any? */
  hostOutOfCredit(chat: ChatAccountAsk): boolean;
  /** What is true of the account a blocked turn ran on; undefined for no account. */
  limitInfo(accountId: string | undefined): AccountLimitInfo | undefined;
}
