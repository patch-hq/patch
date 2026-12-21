// An account's limit windows as bars: label, fill, percentage, reset. What is
// drawn, and in which colour, is decided in @patch/wire (accountRowView.ts).

import type { JSX } from 'react';
import { barTone, visibleWindows, type RateLimitWindow, type RowWindowScope } from '@patch/wire';
import {
  SCOPE_LABEL,
  SCOPE_ORDER,
  formatUntil,
  formatUtilization,
  type UsageScope,
} from '@patch/client';
import { formatReset, formatResetDetail } from '../../lib/usage.js';

type Usage = Partial<Record<RowWindowScope, RateLimitWindow>> & { at?: number };

/**
 * `windows` is what the provider reports, in order. A window it has not
 * reported draws nothing, except the 5-hour row, which says why it is empty.
 * Extra usage is only drawn when it is on.
 */
export function UsageBars({
  usage,
  windows = SCOPE_ORDER,
  testId,
  testIdFor,
  showReadAt = true,
}: {
  usage: Usage | undefined;
  windows?: readonly UsageScope[];
  testId: string;
  testIdFor: (scope: UsageScope) => string;
  /** Off where the caller already shows when the reading was taken. */
  showReadAt?: boolean;
}): JSX.Element {
  if (usage === undefined) {
    return (
      <div className="set-bars" data-testid={testId}>
        <span className="set-sub set-bars-empty" data-testid={`${testId}-empty`}>
          Usage not read yet
        </span>
      </div>
    );
  }
  return (
    <div className="set-bars" data-testid={testId}>
      {visibleWindows(usage, windows).map(({ scope, window }) =>
        window === undefined ? (
          <div key={scope} className="set-bar-row" data-testid={testIdFor(scope)}>
            <span className="set-bar-label">{SCOPE_LABEL[scope]}</span>
            <span className="set-bar" aria-hidden="true" />
            <span className="set-bar-value">–</span>
            <span className="set-bar-reset">
              {usage.week !== undefined ? 'starts with your first message' : 'not reported'}
            </span>
          </div>
        ) : (
          <WindowRow key={scope} scope={scope} window={window} testid={testIdFor(scope)} />
        ),
      )}
      {showReadAt && usage.at !== undefined && (
        <span className="set-sub set-bars-read-at" data-testid={`${testId}-read-at`}>
          Updated {formatReset(usage.at)}
        </span>
      )}
    </div>
  );
}

function WindowRow({
  scope,
  window,
  testid,
}: {
  scope: UsageScope;
  window: RateLimitWindow;
  testid: string;
}): JSX.Element {
  const tone = barTone(scope, window);
  const blocked = tone === 'blocked';
  return (
    <div
      className={`set-bar-row${tone === 'ok' ? '' : ` ${tone}`}`}
      data-testid={testid}
      title={barTitle(blocked, window)}
    >
      <span className="set-bar-label">{SCOPE_LABEL[scope]}</span>
      <span className="set-bar" aria-hidden="true">
        <i style={{ width: `${Math.round((window.utilization ?? 0) * 100)}%` }} />
      </span>
      <span className="set-bar-value">{formatUtilization(window)}</span>
      <span className="set-bar-reset">
        {window.resetsAt !== undefined
          ? `${blocked ? 'blocked · ' : ''}resets ${formatReset(window.resetsAt)}`
          : blocked
            ? 'blocked'
            : scope === 'week' && (window.utilization ?? 1) < 0.05
              ? // No reset instant on a nearly empty week: the provider's date
                // slides until usage anchors it, so none is shown.
                'resets 7 days after next use'
              : ''}
      </span>
    </div>
  );
}

function barTitle(blocked: boolean, window: RateLimitWindow): string | undefined {
  if (blocked) {
    return window.resetsAt !== undefined
      ? `No usage left until ${formatResetDetail(window.resetsAt)}`
      : 'No usage left';
  }
  return window.resetsAt !== undefined
    ? `Resets ${formatResetDetail(window.resetsAt)} (${formatUntil(window.resetsAt)})`
    : undefined;
}
