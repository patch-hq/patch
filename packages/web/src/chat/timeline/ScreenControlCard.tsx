// The Screen control permission card's own parts (design/screen-first-use): a one-line head with
// the host and what the operating system still needs, then — once approved — the wait for
// someone at the computer to allow it, and Ready when it has. After approval it reads the chat's
// screen session (`waitingFor`), so it needs no event of its own.

import type { JSX } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { errorCopy, screenPermissionSteps, type ScreenUseStatus } from '@patch/wire';
import { api } from '../../api/rest.js';
import {
  type ChatEventEntry,
  sendScreenDrive,
  useChatStore,
  useScreenSession,
  notApprovedWord,
} from '@patch/client';
import { useUiStore } from '../../stores/uiStore.js';
import { sendBrowser } from '../../lib/browserView.js';
import { Tag } from '../../components/Tag.js';

/** The host's SCREEN_CONTROL_TOOL: the card this file draws. */
export const SCREEN_CONTROL_TOOL = 'Screen control';

/** One host's Screen control status, fetched once: what the system still needs before the first approval. */
function useHostScreen(hostId: string): ScreenUseStatus | undefined {
  const { data } = useQuery({
    queryKey: ['computer-use'],
    queryFn: () => api.computerUse(),
    enabled: hostId !== '',
  });
  return data?.hosts.find((h) => h.hostId === hostId)?.screen;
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
  // Only the chat's newest Screen control card follows the session; older ones are history.
  const latest = useChatStore((s) => {
    const cards = (s.timelines[chatId] ?? []).filter(
      (e) => e.kind === 'permission' && e.tool === SCREEN_CONTROL_TOOL && e.seq !== undefined,
    );
    return cards[cards.length - 1]?.seq === seq;
  });
  const session = useScreenSession(chatId);
  const live = approved && latest && session != null;
  const waitingFor = live ? session.waitingFor : undefined;
  const agentDriving = live && session.driver === 'agent';
  const status = useHostScreen(resolved ? '' : hostId);
  const pushError = useUiStore((s) => s.pushError);
  const openAgain = useMutation({
    mutationFn: () => api.openScreenPermission(hostId),
    onError: (e) => pushError(errorCopy.failed('permission'), { detail: e as Error }),
  });
  const on = hostName === null ? '' : ` on ${hostName}`;

  let tag: JSX.Element | null = null;
  let note: string | null = null;
  if (!resolved) {
    const needs = status?.blocked;
    tag = needs ? (
      <Tag tone="waiting" data-testid="screen-control-tag">
        Needs {needs.label}
      </Tag>
    ) : null;
    note = `Lets the agent use apps, mouse and keyboard.${needs?.canOpenSettings ? ` You allow it once${on}.` : ''}`;
  } else if (waitingFor) {
    tag = (
      <Tag tone="waiting" data-testid="screen-control-tag">
        <span className="sc-dot" aria-hidden />
        Waiting{hostName === null ? '' : ` for ${hostName}`}
      </Tag>
    );
    note = waitingFor.canOpenSettings
      ? `${hostName === null ? '' : `On ${hostName}: `}${screenPermissionSteps(waitingFor.label)}`
      : `${hostName === null ? 'Someone' : `Someone at ${hostName}`} has to allow ${waitingFor.label}.`;
  } else if (approved) {
    tag = (
      <Tag tone="accent" data-testid="screen-control-tag">
        {agentDriving ? 'Ready' : 'Approved'}
      </Tag>
    );
    note = agentDriving ? 'The agent is carrying on.' : null;
  } else if (resolved) {
    tag = (
      <Tag tone="waiting" data-testid="screen-control-tag">
        {notApprovedWord(entry)}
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
      {waitingFor ? (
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
            onClick={() => sendScreenDrive(sendBrowser, chatId, 'stop')}
          >
            Cancel
          </button>
        </div>
      ) : null}
    </>
  );
}
