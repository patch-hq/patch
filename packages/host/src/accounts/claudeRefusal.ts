// Why a turn has nowhere to run (spec/10 § Limits): never the store's default
// account, which nobody chose.

import { bedrockCapResetsAt, type SettingsSnapshotEvent } from '@patch/wire';
import type { readPatchStore } from '@patch/auth';
import {
  spentRefusal,
  type AccountRotation,
  type FailoverAccount,
  type RouteOptions,
} from '../accountFailover.js';
import { AWS_SIGN_IN_EXPIRED, bedrockCapRefusal } from '../bedrockAccounts.js';
import type { OAuthCheckResult } from '../hostOptions.js';

export function refuseTurn(c: {
  store: NonNullable<ReturnType<typeof readPatchStore>>;
  accounts: FailoverAccount[];
  route: RouteOptions;
  rotation: AccountRotation;
  heldElsewhere: NonNullable<SettingsSnapshotEvent['claudeHeldElsewhere']>;
  signInError: (accountId: string) => string | undefined;
}): OAuthCheckResult {
  const { store, accounts, route } = c;
  const elsewhere = c.heldElsewhere.find((a) => a.id === route.preferred);
  if (route.preferredHeldElsewhere === true && elsewhere !== undefined) {
    return {
      ok: false,
      code: 'account_not_found',
      reason: `This chat is set to ${elsewhere.label}, an Amazon Bedrock account on another host, so it cannot run here. Choose another account for the chat.`,
    };
  }
  const locked = store.accounts.find((a) => a.id === route.preferred);
  const ordered = c.rotation.order(accounts, route);
  // Every account this turn may use is recorded spent, at a usage reading's
  // limit, or at a Bedrock cap: it pauses until the earliest reset, or stops
  // and asks when none states one (spec/10 § Limits).
  const now = Date.now();
  const spent = c.rotation
    .spentInRoute(accounts, route)
    .map((s) =>
      s.capped ? { ...s, kind: 'limit' as const, resetsAt: bedrockCapResetsAt(now) } : s,
    );
  if (spent.length > 0) {
    const soonest = spent
      .filter((s) => s.resetsAt !== undefined)
      .sort((x, y) => x.resetsAt! - y.resetsAt!)[0];
    const blame = soonest ?? spent[0]!;
    const label = store.accounts.find((a) => a.id === blame.accountId)?.label ?? 'An account';
    return {
      ok: false,
      reason: blame.capped
        ? bedrockCapRefusal(label, now)
        : spentRefusal(label, blame.kind, blame.resetsAt),
      limit: {
        accountId: blame.accountId,
        ...(blame.resetsAt !== undefined ? { resetsAt: blame.resetsAt } : {}),
        ...(blame.resetsAt === undefined ? { kind: blame.kind } : {}),
        ...(blame.capped ? { rateLimitType: 'monthly_spending_cap' } : {}),
      },
    };
  }
  // A chat locked to a Bedrock account whose profile is signed out.
  if (locked?.bedrock !== undefined) {
    return {
      ok: false,
      code: 'claude_oauth_missing',
      reason: `${locked.label}: ${c.signInError(locked.id) ?? AWS_SIGN_IN_EXPIRED}`,
    };
  }
  // Every account has `auto` off and the chat names none of them.
  if (ordered.length === 0) {
    return {
      ok: false,
      code: 'claude_oauth_missing',
      reason: 'No account is set to switch to automatically',
    };
  }
  // Every account this turn could run on is signed out; named by the first.
  const first = store.accounts.find((a) => a.id === ordered[0]!.id)!;
  return {
    ok: false,
    code: 'claude_oauth_missing',
    reason:
      first.bedrock !== undefined
        ? `${first.label}: ${c.signInError(first.id) ?? AWS_SIGN_IN_EXPIRED}`
        : `${first.label} is signed out. Sign in again in Settings > Usage.`,
  };
}
