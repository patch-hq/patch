// A settled permission request, drawn where it was asked as a decision's record (spec/14 § Main chat panel).
import type { JSX } from 'react';
import { Link } from 'react-router-dom';
import {
  RECORD_KIND,
  requestRecord,
  useChatLevels,
  useChatStore,
  useHostName,
  useScreenWait,
  type ChatEventEntry,
} from '@patch/client';
import { errorCopy } from '@patch/wire';
import { isSettingGroup } from '@patch/wire/access';
import { formatClock } from '../../lib/formatDateTime.js';
import { sendBrowser } from '../../lib/browserView.js';
import { useUiStore } from '../../stores/uiStore.js';
import { DecisionRecordCard } from './DecisionRecordCard.js';

const SETTINGS = '/settings/agent-access';

// Only a chat-level record reads the server's levels, so a long chat does not fetch once per record.
function Undoable({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): JSX.Element | null {
  const { inForce, undo } = useChatLevels(chatId, entry.permissionLevel);
  const record = requestRecord(entry, inForce);
  const action = record?.action;
  if (action?.kind !== 'undo' || !isSettingGroup(action.group)) return null;
  const { group } = action;
  return (
    <button
      type="button"
      className="r-action"
      data-testid="record-undo"
      onClick={() => void undo(group)}
    >
      Undo
    </button>
  );
}

// A screen request that was allowed can still wait on the computer's own permission.
function ScreenWaitNote({
  chatId,
  entry,
}: {
  chatId: string;
  entry: ChatEventEntry;
}): JSX.Element | null {
  const id = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const name = useHostName(id);
  const pushError = useUiStore((s) => s.pushError);
  const wait = useScreenWait(chatId, entry, { id, name }, sendBrowser);
  if (!wait?.note) return null;
  const { openAgain, cancel } = wait;
  return (
    <span className="r-wait" data-testid="screen-control-note" data-state={wait.state}>
      {wait.note}
      {openAgain ? (
        <button
          type="button"
          className="r-action"
          data-testid="screen-control-open-again"
          onClick={() =>
            void openAgain().catch((e: unknown) =>
              pushError(errorCopy.failed('permission'), { detail: e as Error }),
            )
          }
        >
          Open again
        </button>
      ) : null}
      {cancel ? (
        <button
          type="button"
          className="r-action"
          data-testid="screen-control-cancel"
          onClick={cancel}
        >
          Cancel
        </button>
      ) : null}
    </span>
  );
}

export function RequestRecordCard({
  entry,
  chatId,
}: {
  entry: ChatEventEntry;
  chatId: string;
}): JSX.Element | null {
  const record = requestRecord(entry);
  if (!record) return null;
  const { action } = record;
  const chatLevel = action === undefined && entry.permissionLevel === 'chat';
  return (
    <DecisionRecordCard
      kindLabel={RECORD_KIND}
      record={{
        kind: 'decision',
        title: record.title,
        answer:
          record.at === undefined
            ? record.outcome
            : `${record.outcome} · ${formatClock(record.at)}`,
        draft: null,
        note: record.note ?? null,
      }}
      sent={record.sent}
      action={
        <>
          {entry.permissionAccess?.group === 'screen' ? (
            <ScreenWaitNote chatId={chatId} entry={entry} />
          ) : null}
          {action?.kind === 'change' ? (
            <Link
              className="r-action"
              data-testid="record-change"
              to={action.level === 'job' ? '/jobs' : SETTINGS}
            >
              Change
            </Link>
          ) : chatLevel ? (
            <Undoable chatId={chatId} entry={entry} />
          ) : null}
        </>
      }
    />
  );
}
