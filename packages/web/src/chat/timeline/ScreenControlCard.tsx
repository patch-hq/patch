// The Screen control permission card's own parts (design/screen-first-use): a one-line head with
// the host and what the operating system still needs, then — once approved — the wait for
// someone at the computer to allow it, and Ready when it has. Read from the host's own status,
// so it needs no event of its own.

import type { JSX } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  errorCopy,
  runningScreenCall,
  screenPermissionSteps,
  type ScreenUseStatus,
} from '@patch/wire';
import { loggedOf } from '@patch/wire/rows';
import { api } from '../../api/rest.js';
import { type ChatEventEntry, useChatStore } from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { EMPTY_TIMELINE } from './timelineShared.js';
import { Tag } from '../../components/Tag.js';

/** The host's SCREEN_CONTROL_TOOL: the card this file draws. */
export const SCREEN_CONTROL_TOOL = 'Screen control';

const POLL_MS = 2_000;

/** One host's Screen control status; polled while the card waits on the computer. */
export function useHostScreen(hostId: string, poll: boolean): ScreenUseStatus | undefined {
  const { data } = useQuery({
    queryKey: ['computer-use'],
    queryFn: () => api.computerUse(),
    enabled: hostId !== '',
    refetchInterval: poll ? POLL_MS : false,
  });
  return data?.hosts.find((h) => h.hostId === hostId)?.screen;
}

/** Waiting on the computer: this chat's screen call is held up by a permission it is waiting for. */
export function waitingOnComputer(screen: ScreenUseStatus | undefined, chatId: string): boolean {
  return (
    screen?.blocked !== undefined &&
    screen.active &&
    screen.chatId === chatId &&
    screen.actionLabel?.startsWith('Waiting for') === true
  );
}

export function ScreenControlCardBody({
  entry,
  chatId,
  hostId,
  hostName,
}: {
  entry: ChatEventEntry;
  chatId: string;
  hostId: string;
  hostName: string | null;
}): JSX.Element {
  const resolved = entry.permissionResolved;
  const { seq } = entry;
  const approved = resolved === 'approve' && !entry.permissionCancelled;
  const turnRunning = useChatStore((s) => s.chats[chatId]?.chatStatus?.state === 'running');
  const callRunning = useChatStore(
    (s) =>
      approved &&
      seq !== undefined &&
      turnRunning &&
      runningScreenCall(
        loggedOf(s.timelines[chatId] ?? EMPTY_TIMELINE).filter((e) => e.seq > seq),
      ) !== undefined,
  );
  const screen = useHostScreen(hostId, callRunning);
  const waiting = callRunning && waitingOnComputer(screen, chatId);
  const pushError = useUiStore((s) => s.pushError);
  const openAgain = useMutation({
    mutationFn: () => api.openScreenPermission(hostId),
    onError: (e) => pushError(errorCopy.failed('permission'), { detail: e as Error }),
  });
  const cancel = useMutation({
    mutationFn: () => api.stopComputerUse(hostId),
    onError: (e) => pushError(errorCopy.failed('stop'), { detail: e as Error }),
  });
  const on = hostName === null ? '' : ` on ${hostName}`;
  const blocked = screen?.blocked;

  let tag: JSX.Element | null = null;
  let note: string | null = null;
  if (!resolved) {
    tag = blocked ? (
      <Tag tone="waiting" data-testid="screen-control-tag">
        Needs {blocked.label}
      </Tag>
    ) : null;
    note = `Lets the agent use apps, mouse and keyboard.${blocked?.canOpenSettings ? ` You allow it once${on}.` : ''}`;
  } else if (waiting && blocked) {
    tag = (
      <Tag tone="waiting" data-testid="screen-control-tag">
        <span className="sc-dot" aria-hidden />
        Waiting{hostName === null ? '' : ` for ${hostName}`}
      </Tag>
    );
    note = blocked.canOpenSettings
      ? `${hostName === null ? '' : `On ${hostName}: `}${screenPermissionSteps(blocked.label)}`
      : `${hostName === null ? 'Someone' : `Someone at ${hostName}`} has to allow ${blocked.label}.`;
  } else if (approved) {
    tag = (
      <Tag tone="accent" data-testid="screen-control-tag">
        {callRunning ? 'Ready' : 'Approved'}
      </Tag>
    );
    note = callRunning ? 'The agent is carrying on.' : null;
  } else if (resolved) {
    tag = (
      <Tag tone="waiting" data-testid="screen-control-tag">
        Denied
      </Tag>
    );
  }

  return (
    <>
      <div className="sc-head">
        <p>
          <strong>{entry.tool}</strong>
          {on}
        </p>
        {tag}
      </div>
      {note ? (
        <p className="sc-note" data-testid="screen-control-note">
          {note}
        </p>
      ) : null}
      {waiting ? (
        <div className="permission-buttons sc-waiting">
          <button
            type="button"
            data-testid="screen-control-open-again"
            disabled={openAgain.isPending}
            onClick={() => openAgain.mutate()}
          >
            Open again
          </button>
          <button
            type="button"
            data-testid="screen-control-cancel"
            disabled={cancel.isPending}
            onClick={() => cancel.mutate()}
          >
            Cancel
          </button>
        </div>
      ) : null}
    </>
  );
}
