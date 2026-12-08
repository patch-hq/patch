// Everything running in this chat, as the host publishes it (spec/14 § Main
// chat panel — Status list). One live item is one row; two or more fold into
// a single "Running" row whose pill opens one nested row per item.

import { useState, type JSX } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { RunningItem } from '@patch/wire';
import { getActiveWs } from '../../api/ws.js';
import { formatElapsed } from '../../lib/elapsed.js';
import { countSummary, isLive, useRunningItems, watchTailCommand } from '../../lib/running.js';
import { useNow } from '../../lib/useNow.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useExperimental } from '../../stores/preferencesStore.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useTerminalStore } from '../../stores/terminalStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { DelegateTranscript } from '../DelegateTranscript.js';
import { StatusPill, StatusRow } from '../StatusRow.js';
import { CheckInForm } from './CheckInForm.js';
import { RunningRow } from './RunningRow.js';

const PROBLEM_TEXT = { process: "Can't list background processes" } as const;
const SUMMARY_LABELS = 3;

export function RunningList({ chatId }: { chatId: string }): JSX.Element | null {
  const items = useRunningItems(chatId);
  const problems = useChatStore((s) => s.running[chatId]?.problems);
  const open = useUiStore((s) => s.runningListOpen);
  const setOpen = useUiStore((s) => s.setRunningListOpen);
  const showEnded = useUiStore((s) => s.runningListShowEnded);
  const setShowEnded = useUiStore((s) => s.setRunningListShowEnded);
  const queuePending = useTerminalStore((s) => s.queuePending);
  const experimental = useExperimental('experimentalTerminal');
  const [shownId, setShownId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const live = items.filter(isLive);
  const ended = items.filter((i) => !isLive(i));
  const now = useNow(live.length > 0);

  const stop = (item: RunningItem): void =>
    getActiveWs()?.send({ type: 'chat.running_stop', chatId, itemId: item.id });

  const opener = (item: RunningItem): (() => void) | undefined => {
    if (item.kind === 'agent') return () => setShownId(shownId === item.id ? null : item.id);
    if (item.kind === 'watch' && experimental) {
      return () => {
        queuePending(chatId, { kind: 'command', text: watchTailCommand(item.outputFile) });
        useLayoutStore.getState().openTab({ kind: 'terminal', chatId });
      };
    }
    return undefined;
  };

  const row = (item: RunningItem, nested: boolean): JSX.Element => (
    <div key={item.id} data-testid="running-entry">
      <RunningRow
        item={item}
        now={now}
        nested={nested}
        onOpen={opener(item)}
        onStop={() => stop(item)}
        onEditCheckIn={() => setEditingId(item.id)}
      />
      {editingId === item.id && item.kind === 'watch' ? (
        <CheckInForm chatId={chatId} watch={item} onDone={() => setEditingId(null)} />
      ) : null}
      {shownId === item.id && item.kind === 'agent' ? (
        <StatusRow nested>
          <DelegateTranscript
            parentId={chatId}
            delegateId={item.id}
            activity={`${item.status}:${item.lastActivityAt ?? ''}`}
          />
        </StatusRow>
      ) : null}
    </div>
  );

  const problemRows = (problems ?? []).map((p) => (
    <StatusRow key={p.kind} label="Process" testId="running-problem">
      <span className="status-grow">{`${PROBLEM_TEXT[p.kind]}: ${p.message}`}</span>
    </StatusRow>
  ));

  if (live.length === 0 && problemRows.length === 0) return null;

  const showEndedLink = (
    <button
      type="button"
      className="status-link status-link-underline status-muted"
      data-testid="running-show-ended"
      aria-pressed={showEnded}
      onClick={() => setShowEnded(!showEnded)}
    >
      {showEnded ? 'hide ended' : `show ended (${ended.length})`}
    </button>
  );

  if (live.length < 2) {
    return (
      <div data-testid="running-list" role="status">
        {live.map((i) => row(i, false))}
        {live.length > 0 && ended.length > 0 ? <StatusRow nested>{showEndedLink}</StatusRow> : null}
        {showEnded ? ended.map((i) => row(i, true)) : null}
        {problemRows}
      </div>
    );
  }

  const oldest = Math.min(...live.map((i) => i.startedAt));
  const names = live
    .slice(0, SUMMARY_LABELS)
    .map((i) => i.label)
    .join(', ');
  const summary = `${countSummary(live)} · ${names}${live.length > SUMMARY_LABELS ? '…' : ''}`;
  return (
    <div data-testid="running-list" data-open={open ? 'true' : 'false'} role="status">
      <StatusRow
        icon={<LoaderCircle className="status-spinner" size={16} aria-hidden />}
        label="Running"
        meta={formatElapsed(oldest, now)}
      >
        <StatusPill
          open={open}
          onToggle={() => setOpen(!open)}
          testId="running-toggle"
          label={`${open ? 'Collapse' : 'Expand'} ${live.length} running`}
        >
          <span data-testid="running-count">{live.length}</span>
        </StatusPill>
        {open && ended.length > 0 ? (
          showEndedLink
        ) : open ? null : (
          <span className="status-grow status-names" data-testid="running-summary">
            {summary}
          </span>
        )}
      </StatusRow>
      {open ? live.map((i) => row(i, true)) : null}
      {open && showEnded ? ended.map((i) => row(i, true)) : null}
      {problemRows}
    </div>
  );
}
