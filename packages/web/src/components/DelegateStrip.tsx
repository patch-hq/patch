import type { JSX } from 'react';
import { Fragment, useState } from 'react';
import { useUiStore } from '../stores/uiStore.js';
import { StatusPill, StatusRow } from './StatusRow.js';
import type { DelegateUpdateInfo } from '../stores/chatStore.js';
import { formatElapsed } from '../lib/backgroundTasks.js';
import { LoaderCircle } from 'lucide-react';
import { DelegateTranscript } from '../chat/timeline/tools/DelegateToolCall.js';
import { isLiveDelegate, useDelegates } from '../lib/delegates.js';

/**
 * spec/14 § Main chat panel — Status list, Agents: the chat's `patch_delegate`
 * subagents. One running agent is one row; more fold into a single "Agents"
 * row (pill, first names, longest time, "· N done") that opens to one row per
 * agent. Each row opens the subagent's read-only transcript.
 */
export function DelegateStrip({ chatId }: { chatId: string }): JSX.Element | null {
  const open = useUiStore((s) => s.delegatesOpen);
  const setOpen = useUiStore((s) => s.setDelegatesOpen);
  const showDone = useUiStore((s) => s.delegatesShowDone);
  const setShowDone = useUiStore((s) => s.setDelegatesShowDone);
  const [openId, setOpenId] = useState<string | null>(null);
  const { all, running, now } = useDelegates(chatId);
  const doneCount = all.length - running.length;
  if (running.length === 0) return null;

  const agentRow = (id: string, d: DelegateUpdateInfo, nested: boolean): JSX.Element => {
    const live = isLiveDelegate(d);
    return (
      <Fragment key={id}>
        <StatusRow
          nested={nested}
          icon={
            live && !nested ? (
              <LoaderCircle className="status-spinner" size={16} aria-hidden />
            ) : null
          }
          label={nested ? undefined : 'Agent'}
          className={live ? '' : 'status-row-ended'}
          testId="delegate-strip-open"
          data-expanded={openId === id ? 'true' : 'false'}
          onActivate={() => setOpenId(openId === id ? null : id)}
          activateLabel={`Open transcript of "${d.label}"`}
          meta={
            live ? (
              <>
                {d.followUp ? <span data-testid="delegate-strip-followup">follow-up</span> : null}{' '}
                <span data-testid="delegate-strip-time">{formatElapsed(d.since, now)}</span>
              </>
            ) : null
          }
        >
          <span className="status-grow">{d.label}</span>
        </StatusRow>
        {openId === id ? (
          <DelegateTranscript parentId={chatId} delegateId={id} status={d.status} />
        ) : null}
      </Fragment>
    );
  };

  if (running.length === 1 && doneCount === 0) {
    const [id, d] = running[0] as [string, DelegateUpdateInfo];
    return (
      <div data-testid="delegate-strip" data-grouped="false">
        {agentRow(id, d, false)}
      </div>
    );
  }

  const listed = showDone ? [...running, ...all.filter(([, d]) => !isLiveDelegate(d))] : running;
  const oldest = running.reduce((min, [, d]) => Math.min(min, d.since), Infinity);
  const summary = `${running.length} running`;
  return (
    <div data-testid="delegate-strip" data-grouped="true">
      <StatusRow
        icon={<LoaderCircle className="status-spinner" size={16} aria-hidden />}
        label="Agents"
        meta={<span data-testid="delegate-strip-time">{formatElapsed(oldest, now)}</span>}
      >
        <StatusPill
          open={open}
          onToggle={() => setOpen(!open)}
          testId="delegate-strip-toggle"
          label={open ? `Collapse ${summary}` : `Expand ${summary}`}
        >
          {summary}
        </StatusPill>
        {doneCount > 0 ? <span className="status-muted">{`· ${doneCount} done`}</span> : null}
        {open ? (
          doneCount > 0 ? (
            <button
              type="button"
              className="status-link status-link-underline status-muted"
              data-testid="delegate-strip-show-done"
              aria-pressed={showDone}
              onClick={() => setShowDone(!showDone)}
            >
              {showDone ? 'hide done' : 'show done'}
            </button>
          ) : null
        ) : (
          <span className="status-grow status-names">
            {running.map(([, d]) => d.label).join(', ')}
          </span>
        )}
      </StatusRow>
      {open ? listed.map(([id, d]) => agentRow(id, d, true)) : null}
    </div>
  );
}
