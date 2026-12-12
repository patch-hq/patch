import { useState, type JSX } from 'react';
import { CalendarClock, Globe } from 'lucide-react';
import { isLive, watchTailCommand, type LiveKind, type RunningItem } from '@patch/wire';
import { getActiveWs } from '../../api/ws.js';
import { useOffListLive } from '../../chat/useChatStatus.js';
import { tickSchedule } from '../../lib/jobTicks.js';
import { openRef } from '../../lib/open.js';
import { useRunningItems } from '../../lib/running.js';
import { useNow } from '../../lib/useNow.js';
import { useExperimental } from '../../stores/preferencesStore.js';
import { useTerminalStore } from '../../stores/terminalStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { DelegateTranscript } from '../DelegateTranscript.js';
import { CheckInForm } from '../running/CheckInForm.js';
import { RunningRow } from '../running/RunningRow.js';
import { Paged } from './Paged.js';

/** Which of the chat's live things the popover is about: one thing, one kind of thing, or all. */
const sameItem = (scope: { itemId?: string }, id: string): boolean =>
  scope.itemId === undefined || scope.itemId === id;

export type RunningScope = { kind: LiveKind; itemId?: string } | null;

/**
 * What is running in the chat: stop it, read an agent's transcript, or change a watch's check-in.
 * Given a scope it lists only that thing or kind; a single agent opens with its transcript showing.
 */
export function RunningPopover({
  chatId,
  scope,
}: {
  chatId: string;
  scope: RunningScope;
}): JSX.Element {
  const all = useRunningItems(chatId);
  const items = all.filter((i) => !scope || (i.kind === scope.kind && sameItem(scope, i.id)));
  const showEnded = useUiStore((s) => s.runningListShowEnded);
  const setShowEnded = useUiStore((s) => s.setRunningListShowEnded);
  const queuePending = useTerminalStore((s) => s.queuePending);
  const terminalOn = useExperimental('experimentalTerminal');
  const [shownId, setShownId] = useState<string | null>(
    scope?.kind === 'agent' ? (scope.itemId ?? null) : null,
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const off = useOffListLive(chatId);
  const browsing = off.browsing && (!scope || scope.kind === 'browser');
  const jobs = off.jobs.filter(
    (j) => !scope || (scope.kind === 'tick' && sameItem(scope, j.jobId)),
  );
  const focused = scope?.itemId !== undefined;
  const live = items.filter(isLive);
  const ended = items.filter((i) => !isLive(i));
  const now = useNow(live.length > 0);

  const stop = (item: RunningItem): void =>
    getActiveWs()?.send({ type: 'chat.running_stop', chatId, itemId: item.id });

  const opener = (item: RunningItem): (() => void) | undefined => {
    if (item.kind === 'agent') return () => setShownId(shownId === item.id ? null : item.id);
    if (item.kind !== 'watch' || !terminalOn) return undefined;
    return () => {
      queuePending(chatId, { kind: 'command', text: watchTailCommand(item.outputFile) });
      openRef({ kind: 'terminal', chatId }, 'add');
    };
  };

  const entry = (item: RunningItem): JSX.Element => (
    <div key={item.id} data-testid="running-entry">
      <RunningRow
        item={item}
        now={now}
        showKind={mixed}
        onOpen={opener(item)}
        onStop={() => stop(item)}
        onEditCheckIn={() => setEditingId(item.id)}
      />
      {editingId === item.id && item.kind === 'watch' ? (
        <CheckInForm chatId={chatId} watch={item} onDone={() => setEditingId(null)} />
      ) : null}
      {shownId === item.id && item.kind === 'agent' ? (
        <DelegateTranscript
          parentId={chatId}
          delegateId={item.id}
          activity={`${item.status}:${item.lastActivityAt ?? ''}`}
        />
      ) : null}
    </div>
  );

  const kinds = new Set<string>(live.map((i) => i.kind));
  if (browsing) kinds.add('browser');
  if (jobs.length > 0) kinds.add('job');
  const mixed = kinds.size > 1;
  const stoppable = live.filter((i) => i.canStop);
  return (
    <>
      <div className="chip-popover-head">
        {!focused && ended.length > 0 ? (
          <button
            type="button"
            data-testid="running-show-ended"
            aria-pressed={showEnded}
            onClick={() => setShowEnded(!showEnded)}
          >
            {showEnded ? 'Hide ended' : `Show ended (${ended.length})`}
          </button>
        ) : null}
        {!focused && stoppable.length > 1 ? (
          <button
            type="button"
            data-testid="running-stop-all"
            onClick={() => stoppable.forEach(stop)}
          >
            Stop all
          </button>
        ) : null}
      </div>
      <Paged items={showEnded && !focused ? [...live, ...ended] : live} render={entry} />
      {browsing ? (
        <div className="prow" data-testid="browser-row">
          <Globe size={14} aria-hidden />
          {mixed ? <span className="muted">Browser</span> : null}
          <span className="pn">In-chat browser</span>
        </div>
      ) : null}
      {jobs.map((job) => (
        <div key={job.jobId} className="prow" data-testid="job-row">
          <CalendarClock size={14} aria-hidden />
          {mixed ? <span className="muted">Job</span> : null}
          <span className="pn">{job.name}</span>
          <span className="pt">{tickSchedule(job)}</span>
        </div>
      ))}
    </>
  );
}
