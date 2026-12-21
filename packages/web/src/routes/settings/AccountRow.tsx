// One account in a provider's card: its name, its limit bars and when they
// were read, and a ⋯ menu. What else it says is decided in @patch/wire
// (accountRowView.ts): a state line only when the account cannot run.

import type { JSX, ReactNode } from 'react';
import { useState } from 'react';
import { accountStateLine } from '@patch/wire';
import { formatResetLocal } from '../../lib/usage.js';
import { ActionMenu } from './ActionMenu.js';
import { accountMenu } from './accountMenu.js';
import { BedrockLines } from './bedrockAccounts.js';
import { UsageBars } from './UsageBars.js';
import type { ProviderEntry, SharedRow } from './providers.js';
import { Tag } from '../../components/Tag.js';

export function AccountRow({
  entry,
  row,
  auto,
  handle,
  rank,
  onEdit,
}: {
  entry: ProviderEntry;
  row: SharedRow;
  /** The Auto checkbox, the handle and the rank: only drawn where there is an order to take part in. */
  auto: ReactNode;
  handle: ReactNode;
  rank: number | null;
  onEdit: () => void;
}): JSX.Element {
  const [signingIn, setSigningIn] = useState(false);
  const reading = entry.readings.get(row.id);
  const id = `${entry.key}-${row.id}`;
  const ordered = auto !== null;
  // Two rows on one Claude organisation are one pool of credit under two
  // labels: failover between them has nowhere to go, so it is said.
  const twin =
    row.organizationId === undefined
      ? undefined
      : entry.accounts.find((r) => r.id !== row.id && r.organizationId === row.organizationId);
  const sub = [
    row.email !== undefined && row.email !== row.label ? row.email : null,
    row.kind === 'apiKey' ? 'API key' : null,
    row.last4 ? `ends ${row.last4}` : null,
  ].filter((x): x is string => x !== null);
  const stateLine = accountStateLine(row.state, formatResetLocal);
  const SignIn = entry.caps.signIn?.Flow;

  return (
    <div className={`set-acct${ordered ? ' with-auto' : ' solo'}`} data-testid={`account-${id}`}>
      {auto}
      {ordered ? (
        rank === null ? (
          <>
            <span />
            <span />
          </>
        ) : (
          <>
            {handle}
            <span className="set-rank" aria-label={`rank ${rank}`}>
              {rank}
            </span>
          </>
        )
      ) : null}
      <div className="set-acct-body">
        <span className="set-row-title">
          {row.label}
          {row.bedrock ? <Tag className="acct-kind">Bedrock</Tag> : null}
        </span>
        {sub.length > 0 ? <span className="set-sub">{sub.join(' · ')}</span> : null}
        {stateLine !== null ? (
          <span
            className="set-sub warn"
            data-testid={`account-state-${id}`}
            data-state={row.state?.state}
          >
            {stateLine}
          </span>
        ) : null}
        {twin ? (
          <span className="set-sub warn" data-testid={`account-twin-${id}`}>
            Same {entry.name} account as {twin.label}
          </span>
        ) : null}
        {reading?.error ? (
          <p className="set-error" role="alert">
            {reading.error}
          </p>
        ) : null}
        {signingIn && SignIn ? (
          <SignIn accountId={row.id} onDone={() => setSigningIn(false)} />
        ) : null}
        {row.bedrock ? (
          // A Bedrock account has no sign-in of Patch's: the host reports its AWS
          // profile signed out, and signing in again is AWS's own.
          <BedrockLines
            bedrock={row.bedrock}
            signedOut={!row.connected || reading?.connected === false}
            testid={`account-bedrock-${id}`}
          />
        ) : entry.windows.length > 0 && row.kind !== 'apiKey' ? (
          <UsageBars
            usage={reading?.usage}
            windows={entry.windows}
            testId={`account-usage-${id}`}
            testIdFor={(scope) => `account-usage-${scope}-${id}`}
          />
        ) : null}
      </div>
      <ActionMenu
        items={accountMenu(entry, row, { signIn: () => setSigningIn(true), edit: onEdit })}
        testid={`account-menu-${id}`}
        ariaLabel={`${row.label} actions`}
        className="btn btn-ghost set-more"
      >
        ⋯
      </ActionMenu>
    </div>
  );
}
