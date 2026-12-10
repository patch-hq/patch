// A Claude on Amazon Bedrock account's row (spec/10 § Backend credentials, §
// Spending caps; spec/14 § Credit sources): where it runs and the month's
// estimated spend against its cap. The form that adds or edits one is
// BedrockForm.tsx.

import type { JSX } from 'react';
import {
  bedrockAtCap,
  bedrockCapResetsAt,
  bedrockSpentThisMonth,
  type ClaudeBedrock,
} from '@patch/wire';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { hostLabel } from './hostScope.js';

/** Dollars as the row and the new-chat card say them: `$100`, `$18.42`. */
export function formatUsd(n: number): string {
  return Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
}

/** The month's spend against the cap, in words: `$18.42 of $100`. */
export function bedrockSpendText(bedrock: ClaudeBedrock, now: number = Date.now()): string {
  return `${formatUsd(bedrockSpentThisMonth(bedrock, now))} of ${formatUsd(bedrock.monthlyCapUsd)}`;
}

/** The cap's reset as a date: `Dec 1` (the first of next month, UTC). */
function resetDay(now: number): string {
  return new Date(bedrockCapResetsAt(now)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function useHostName(hostId: string): string {
  return usePresenceStore((s) => {
    const h = s.hosts[hostId];
    return h ? hostLabel(h) : hostId;
  });
}

/** A Bedrock row's labelled lines: where it runs, then its spend, or that it is signed out. */
export function BedrockLines({
  bedrock,
  signedOut,
  testid,
  now = Date.now(),
}: {
  bedrock: ClaudeBedrock;
  signedOut: boolean;
  testid: string;
  now?: number;
}): JSX.Element {
  const host = useHostName(bedrock.hostId);
  const spent = bedrockSpentThisMonth(bedrock, now);
  const fraction = Math.min(1, spent / bedrock.monthlyCapUsd);
  const line = (label: string, value: string, id: string, error = false): JSX.Element => (
    <div className="set-bar-row" data-testid={`${testid}-${id}`}>
      <span className="set-bar-label">{label}</span>
      <span className={`acct-val${error ? ' set-error' : ''}`}>{value}</span>
    </div>
  );
  return (
    <div className="set-bars" data-testid={testid}>
      {line('Host', host, 'host')}
      {line('AWS profile', bedrock.awsProfile, 'profile')}
      {line('Region', bedrock.awsRegion, 'region')}
      {signedOut ? (
        line('Status', 'AWS sign-in expired', 'status', true)
      ) : (
        <>
          <div
            className={`set-bar-row${bedrockAtCap(bedrock, now) ? ' blocked' : ''}`}
            data-testid={`${testid}-monthly`}
          >
            <span className="set-bar-label">Monthly</span>
            <span className="set-bar" aria-hidden="true">
              <i style={{ width: `${Math.round(fraction * 100)}%` }} />
            </span>
            <span className="set-bar-value">
              {Math.round((spent / bedrock.monthlyCapUsd) * 100)}%
            </span>
            <span className="set-bar-reset">resets {resetDay(now)}</span>
          </div>
          {line('Spent', `${bedrockSpendText(bedrock, now)} cap · estimated`, 'spent')}
        </>
      )}
    </div>
  );
}
