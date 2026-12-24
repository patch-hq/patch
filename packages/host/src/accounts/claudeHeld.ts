import type { ClaudeStoredAccount } from '@patch/auth';
import { isAnthropicApiKey, refusingRateLimitScope } from '@patch/wire';
import type { AccountUsageTracker } from '../accountUsage.js';
import { AWS_SIGN_IN_EXPIRED } from '../bedrockAccounts.js';
import type { AccountLimitInfo } from '../providerAdapters.js';
import type { HeldAccount } from './accountChoice.js';

/** The Claude organisation an account draws its credit from, where known. */
export function organizationOf(a: ClaudeStoredAccount): string | undefined {
  return a.held?.organizationId ?? a.credential?.organizationId;
}

/** The stored Claude accounts as the chooser sees them. */
export function claudeHeldAccounts(
  stored: readonly ClaudeStoredAccount[],
  usage: Pick<AccountUsageTracker, 'get'>,
  bedrock: { signedOut(id: string): boolean; error(id: string): string | undefined },
): HeldAccount[] {
  return stored.map((a) => {
    const windows = usage.get(a.id)?.reading.windows;
    const used = [windows?.session?.utilization, windows?.week?.utilization].filter(
      (v): v is number => v !== undefined,
    );
    const isBedrock = a.bedrock !== undefined;
    return {
      id: a.id,
      label: a.label,
      connected: isBedrock
        ? !bedrock.signedOut(a.id)
        : a.credential !== null || a.held !== undefined,
      signedOut: isBedrock
        ? `${a.label}: ${bedrock.error(a.id) ?? AWS_SIGN_IN_EXPIRED}`
        : `${a.label} is signed out. Sign in again in Settings > Usage.`,
      ...(a.auto !== undefined ? { auto: a.auto } : {}),
      ...(organizationOf(a) !== undefined ? { pool: organizationOf(a)! } : {}),
      ...(!isBedrock && a.held !== undefined ? { server: true as const } : {}),
      billsDollars:
        isBedrock || (a.held?.apiKey ?? isAnthropicApiKey(a.credential?.accessToken ?? '')),
      ...(windows?.week?.resetsAt !== undefined ? { weekResetsAt: windows.week.resetsAt } : {}),
      ...(used.length > 0 ? { utilization: Math.max(...used) } : {}),
    };
  });
}

/**
 * What is true of the account a blocked turn ran on: the probe first. Absent
 * stays absent; overage is never the limit named, it is the overflow that
 * covers for the other two and has a different remedy.
 */
export function claudeLimitInfo(
  usage: Pick<AccountUsageTracker, 'get'>,
  label: string | undefined,
  accountId: string,
): AccountLimitInfo {
  const windows = usage.get(accountId)?.reading.windows;
  const refusing = refusingRateLimitScope(windows);
  const window = refusing ? windows?.[refusing] : undefined;
  const overage = windows?.overage;
  return {
    ...(label !== undefined ? { label } : {}),
    ...(refusing !== undefined ? { scope: refusing } : {}),
    ...(window?.utilization !== undefined ? { utilization: window.utilization } : {}),
    ...(window?.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
    ...(overage?.status === 'rejected' ? { overageBlocked: true } : {}),
    ...(overage?.disabledReason !== undefined ? { overageReason: overage.disabledReason } : {}),
  };
}
