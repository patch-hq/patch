// After Screen control is allowed, the computer can still be waiting for its own permission (spec/14 § Requests).
// The record of the request carries that wait: its state, what to do at the computer, Open again and Cancel. It is read
// from the chat's screen session, so no event of its own is needed.

import type { WireEvent } from '@patch/wire';
import { screenPermissionSteps } from '@patch/wire';
import { api } from '../rest/endpoints/index.js';
import { useChatStore } from '../chat/store.js';
import type { ChatEventEntry } from '../chat/types.js';
import { sendScreenDrive, useScreenSession } from '../screen/drive.js';

export interface ScreenWait {
  /** `waiting`: the computer needs an allowance; `ready`: the agent is carrying on; `allowed`: neither yet. */
  state: 'waiting' | 'ready' | 'allowed';
  /** What to do at the computer, or what is happening. */
  note: string | null;
  /** Open the computer's settings again. Rejects when the host refuses. */
  openAgain: (() => Promise<unknown>) | null;
  /** End the screen session. */
  cancel: (() => void) | null;
}

/**
 * The wait a settled Screen control record shows, or undefined when it shows none: the request was not allowed, is not
 * the chat's newest for the screen (older ones are history), or the chat has no session.
 */
export function useScreenWait(
  chatId: string,
  entry: ChatEventEntry,
  host: { id: string; name: string | null },
  send: (event: WireEvent) => void,
): ScreenWait | undefined {
  const allowed =
    entry.permissionAccess?.group === 'screen' &&
    entry.permissionResolved === 'approve' &&
    !entry.permissionCancelled;
  const latest = useChatStore((s) => {
    const screens = (s.timelines[chatId] ?? []).filter(
      (e) => e.kind === 'permission' && e.permissionAccess?.group === 'screen',
    );
    return screens.at(-1)?.requestId === entry.requestId;
  });
  const session = useScreenSession(chatId);
  if (!allowed || !latest || !session) return undefined;
  const { waitingFor } = session;
  const at = host.name === null ? '' : `On ${host.name}: `;
  if (waitingFor) {
    return {
      state: 'waiting',
      note: waitingFor.canOpenSettings
        ? `${at}${screenPermissionSteps(waitingFor.label)}`
        : `${host.name === null ? 'Someone' : `Someone at ${host.name}`} has to allow ${waitingFor.label}.`,
      openAgain: () => api.openScreenPermission(host.id),
      cancel: () => sendScreenDrive(send, chatId, 'stop'),
    };
  }
  const driving = session.driver === 'agent';
  return {
    state: driving ? 'ready' : 'allowed',
    note: driving ? 'The agent is carrying on.' : null,
    openAgain: null,
    cancel: null,
  };
}

/**
 * What the computer still needs before screen control can work, said on the request that asks for it, so the person
 * knows before they allow it. `blocked` is what the computer reports for its screen; null when nothing blocks it.
 */
export function screenNeedsLine(
  blocked: { label: string; canOpenSettings: boolean } | null | undefined,
  hostName: string | null,
): string | null {
  if (!blocked) return null;
  const on = hostName === null ? '' : ` on ${hostName}`;
  return `Needs ${blocked.label}.${blocked.canOpenSettings ? ` You allow it once${on}.` : ''}`;
}
