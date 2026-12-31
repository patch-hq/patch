// The chat's bar while it has the host's screen session (spec/14 § Main chat panel — Screen
// control, design/screen-takeover). It draws only the session the host reports: the agent driving
// (Take over, Watch, Stop), the person in control (Hand back, Stop), or a call waiting on a system
// permission only someone at the computer can give (Open again, Stop). It stays between actions.

import { useState, type JSX } from 'react';
import { Eye, Monitor, X } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import {
  errorCopy,
  isScreenTool,
  screenPermissionSteps,
  type ScreenSessionView,
} from '@patch/wire';
import { api } from '../api/rest.js';
import {
  type ChatEventEntry,
  sendScreenDrive,
  galleryOf,
  imagePreview,
  useChatStore,
  useHostName,
  useNow,
  useScreenSession,
} from '@patch/client';
import { useUiStore } from '../stores/uiStore.js';
import { sendBrowser } from '../lib/browserView.js';
import { HandBackChip, TakeOverChip } from './DriveChips.js';
import { imageDataUri } from '../chat/timeline/tools/blobs.js';
import { PreviewViewer } from './preview/PreviewViewer.js';
import { formatStopwatch } from '../lib/elapsed.js';

const EMPTY: readonly ChatEventEntry[] = [];

/** The newest screenshot a screen tool returned in this chat. */
export function latestScreenImage(
  timeline: readonly ChatEventEntry[],
  chatId: string,
): { src: string } | null {
  const calls = new Map(
    timeline
      .filter((e) => e.kind === 'tool_call' && isScreenTool(e.tool))
      .map((e) => [e.callId, e]),
  );
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]!;
    if (e.kind !== 'tool_result' || !calls.has(e.callId)) continue;
    const blocks = Array.isArray(e.toolResult) ? e.toolResult : [e.toolResult];
    for (const b of blocks) {
      const img = imageDataUri(b, chatId);
      if (img) return img;
    }
  }
  return null;
}

const iconButton = (
  label: string,
  testId: string,
  onClick: () => void,
  icon: JSX.Element,
  disabled = false,
): JSX.Element => (
  <button
    type="button"
    className="icon-btn bv-icon"
    aria-label={label}
    title={label}
    data-testid={testId}
    disabled={disabled}
    onClick={onClick}
  >
    {icon}
  </button>
);

export function ScreenControlBar({ chatId }: { chatId: string }): JSX.Element | null {
  const session = useScreenSession(chatId);
  // One bar per session of one chat: an open Watch picture goes with the session it showed.
  return session ? <SessionBar key={chatId} chatId={chatId} session={session} /> : null;
}

function SessionBar({
  chatId,
  session,
}: {
  chatId: string;
  session: ScreenSessionView;
}): JSX.Element {
  const timeline = useChatStore((s) => s.timelines[chatId] ?? EMPTY);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const hostName = useHostName(hostId);
  const pushError = useUiStore((s) => s.pushError);
  const [watching, setWatching] = useState(false);
  const now = useNow(true);
  const openAgain = useMutation({
    mutationFn: () => api.openScreenPermission(hostId),
    onSuccess: (r) => {
      if (r.error)
        pushError(errorCopy.failed('open System Settings'), { detail: new Error(r.error) });
    },
    onError: (e) => pushError(errorCopy.failed('open System Settings'), { detail: e as Error }),
  });
  const drive = (action: 'take-over' | 'hand-back' | 'stop'): void =>
    sendScreenDrive(sendBrowser, chatId, action);
  const stop = iconButton(
    'Stop',
    'screen-control-stop',
    () => drive('stop'),
    <X size={16} aria-hidden />,
  );
  const tile = (
    <span className="bv-site-tile screen-tile" aria-hidden>
      <Monitor size={14} />
    </span>
  );
  const { waitingFor } = session;
  if (waitingFor) {
    return (
      <div className="browser-bar" data-testid="screen-control-bar">
        {tile}
        <span className="browser-bar-what wraps" data-testid="screen-control-status">
          <b>Waiting for you</b> · {screenPermissionSteps(waitingFor.label)}
        </span>
        <span className="browser-bar-sep" aria-hidden />
        {waitingFor.canOpenSettings ? (
          <button
            type="button"
            className="btn"
            data-testid="screen-control-open-again"
            disabled={openAgain.isPending}
            onClick={() => openAgain.mutate()}
          >
            Open again
          </button>
        ) : null}
        {stop}
      </div>
    );
  }
  const shot = watching ? latestScreenImage(timeline, chatId) : null;
  const person = session.driver === 'user';
  return (
    <div className="browser-bar" data-testid="screen-control-bar" data-driver={session.driver}>
      {tile}
      <span className="browser-bar-what" data-testid="screen-control-status">
        {person ? (
          <>
            <b>You have control</b> · Agent paused
          </>
        ) : (
          <>
            <b>Agent driving</b>
            {session.action ? ` · ${session.action}` : ''}
          </>
        )}
      </span>
      {hostName ? <span className="browser-bar-site">{hostName}</span> : null}
      <span className="browser-bar-time">{formatStopwatch(now - session.since)}</span>
      <span className="browser-bar-sep" aria-hidden />
      {person ? (
        <HandBackChip testId="screen-control-hand-back" onClick={() => drive('hand-back')} />
      ) : (
        <TakeOverChip testId="screen-control-take-over" onClick={() => drive('take-over')} />
      )}
      {iconButton(
        'Watch',
        'screen-control-watch',
        () => setWatching(true),
        <Eye size={16} aria-hidden />,
        latestScreenImage(timeline, chatId) === null,
      )}
      {stop}
      {shot ? (
        <PreviewViewer
          gallery={galleryOf(imagePreview(shot.src, "The agent's latest screenshot"), () =>
            setWatching(false),
          )}
        />
      ) : null}
    </div>
  );
}
