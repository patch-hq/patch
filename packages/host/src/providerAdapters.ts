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
  /** Only asking where this chat would run (a spawn's check): no round-robin moves on. */
  check?: boolean;
  /** The user asked this chat to run now: its lock does not hold it to a spent account. */
  anyAccount?: boolean;
}

export interface ProviderAdapter {
  /** Run a turn on this provider. */
  run: SdkBackend['run'];
  /** Open a chat's long-lived process, for a provider that has one; absent, its messages run one at a time. */
  openSession?: NonNullable<SdkBackend['openChatSession']>;
  /** The credential a turn on `model` runs under, or why there is none. */
  resolveCredential(model: string | undefined, turn?: TurnAccountHint): Promise<CredentialResult>;
  /** The accounts this host holds for the provider, in the shared order. */
  /** The accounts a chat on `model` can run on, or be locked to. */
  heldAccounts(model: string | undefined): Array<{ id: string; label: string }>;
  /** An account's label, if the host holds it. */
  accountLabel(accountId: string): string | undefined;
  /** Is a move off `fromAccountId` because it is out of credit, and until when. */
  accountSpent(fromAccountId: string): { spent: boolean; until?: number };
  /** Record an exhausted account and name the one to retry on, if any. */
  nextAccountAfterExhausted(
    chat: { chatId: string; preferredAccountId?: string },
    spentAccountId: string | undefined,
    message: string,
    limit?: { resetsAt?: number; kind?: string },
  ): string | undefined;
  /** How far through its accounts exhaustion has got; undefined when the provider has nothing to say. */
  accountRouting(): AccountRouting | undefined;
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
  /** `scope` is a forecast (a pool at 98%+), not a refusal. */
  estimated?: boolean;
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

/**
 * What the chat engine asks about accounts, across providers. The model picks
 * the provider; a question about one account or chat without a model is
 * Claude's or Codex's by the account's own record.
 */
export interface AccountService {
  /** The accounts a chat on `model` can run on, or be locked to. */
  heldAccounts(model: string | undefined): Array<{ id: string; label: string }>;
  label(model: string | undefined, accountId: string): string | undefined;
  spent(model: string | undefined, accountId: string): { spent: boolean; until?: number };
  /** Record an exhausted account and name the one to retry on, if any. */
  nextAfterExhausted(
    chat: { chatId: string; model: string | undefined; preferredAccountId?: string },
    spentAccountId: string | undefined,
    message: string,
    limit?: { resetsAt?: number; kind?: string },
  ): string | undefined;
  routing(model: string | undefined): AccountRouting | undefined;
  /** The credential a turn on `model` runs under, or why there is none. */
  resolveCredential(model: string | undefined, turn?: TurnAccountHint): Promise<CredentialResult>;
  /** Has this host nowhere to run a turn (for `chatId`, nowhere its lock allows)? */
  hostOutOfCredit(chatId?: string): boolean;
  /** What is true of the account a blocked turn ran on; undefined for no account. */
  limitInfo(accountId: string | undefined): AccountLimitInfo | undefined;
}
