// UsagePopover — every usage figure in one place (spec/14 § Usage popover):
// the open chat's context window, then each connected account's limit windows
// on every host, drawn with the same bars the Usage settings page uses.
//
// Opened from two triggers — the context ring beside Send and the usage crumb
// in the chat header — so it is a `Popover`: the header's crumb zone is
// `overflow: hidden`, and an in-flow pop-up there is clipped.

import { summariseContext, usePresenceStore, usePreferencesStore } from '@patch/client';
import type { JSX, RefObject } from 'react';
import { OpenableLink } from './OpenableLink.js';
import { Popover } from './Popover.js';
import { accountRows, type ChatContextUsage } from '@patch/wire';
import { UsageBars } from '../routes/settings/UsageBars.js';
import { bedrockSpendText } from '../routes/settings/bedrockAccounts.js';
import { formatReadAt } from '../lib/usage.js';

export function UsagePopover({
  anchorRef,
  align,
  context,
  onClose,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  align: 'start' | 'end';
  /** The open chat's reading; omitted where there is no chat. */
  context?: ChatContextUsage | null;
  onClose: () => void;
}): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const shared = usePreferencesStore((s) => s.shared);
  const rows = accountRows(hosts, shared);
  const ctx = summariseContext(context);

  return (
    <Popover
      anchorRef={anchorRef}
      onClose={onClose}
      align={align}
      role="dialog"
      label="Usage"
      testId="usage-popover"
      className="usage-pop"
    >
      {ctx ? (
        <section className="usage-pop-section" data-testid="usage-pop-context">
          <h4>Context</h4>
          <div className="set-bars">
            <div
              className={`set-bar-row${ctx.level === 'ok' || ctx.level === 'unknown' ? '' : ` ${ctx.level === 'blocked' ? 'blocked' : 'warn'}`}`}
            >
              <span className="set-bar-label">Window</span>
              <span className="set-bar" aria-hidden="true">
                <i style={{ width: `${Math.round(ctx.fraction * 100)}%` }} />
              </span>
              <span className="set-bar-value">{ctx.percent}</span>
              <span className="set-bar-reset">{ctx.tokens}</span>
            </div>
          </div>
        </section>
      ) : context !== undefined ? (
        <section className="usage-pop-section" data-testid="usage-pop-context">
          <h4>Context</h4>
          <span className="set-sub">Not measured yet</span>
        </section>
      ) : null}
      {rows.map((r) => {
        const readAt = formatReadAt(r.usage?.at);
        return (
          <section className="usage-pop-section" key={r.key} data-testid="usage-pop-account">
            <h4>{r.title}</h4>
            {r.bedrock ? (
              <span className="set-sub" data-testid={`usage-pop-bedrock-${r.key}`}>
                {bedrockSpendText(r.bedrock)} this month · estimated
              </span>
            ) : (
              <>
                {readAt ? <span className="set-sub usage-pop-read-at">{readAt}</span> : null}
                <UsageBars
                  usage={r.usage}
                  showReadAt={false}
                  testId={`usage-pop-bars-${r.key}`}
                  testIdFor={(scope) => `usage-pop-${scope}-${r.key}`}
                />
              </>
            )}
          </section>
        );
      })}
      <OpenableLink
        className="usage-pop-link"
        opens={{ kind: 'settings', page: 'providers' }}
        onOpen={onClose}
      >
        Settings
      </OpenableLink>
    </Popover>
  );
}
