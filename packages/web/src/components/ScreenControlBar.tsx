// The chat's bar while its agent is using the host's screen (spec/14 § Main chat panel — Screen
// control, design/desktop-computer-use): the host, the action, the elapsed time, Watch (the
// agent's latest screenshot) and Stop. Derived from the chat's own running patch_screen_* call,
// so it needs no event of its own; shown only while the chat's turn is running.

import { useState, type JSX } from 'react';
import { Eye, Monitor, X } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { errorCopy, isScreenTool, runningScreenCall, screenActionLabel } from '@patch/wire';
import { api } from '../api/rest.js';
import { useChatStore, type ChatEventEntry } from '../stores/chatStore.js';
import { hostNameOf, usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { imageDataUri } from '../chat/timeline/tools/blobs.js';
import { ImageLightbox } from './ImageLightbox.js';
import { formatStopwatch } from '../lib/elapsed.js';
import { useNow } from '../lib/browserView.js';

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

export function ScreenControlBar({ chatId }: { chatId: string }): JSX.Element | null {
  const timeline = useChatStore((s) => s.timelines[chatId] ?? EMPTY);
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  // A call left without a result by an interrupted turn is not running; nor is one still
  // waiting on its permission card.
  const turnRunning = useChatStore((s) => s.chats[chatId]?.chatStatus?.state === 'running');
  const hostName = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId).trim());
  const pushError = useUiStore((s) => s.pushError);
  const [watching, setWatching] = useState(false);
  const call = turnRunning ? runningScreenCall(timeline) : undefined;
  const now = useNow(call !== undefined);
  const stop = useMutation({
    mutationFn: () => api.stopComputerUse(hostId),
    onError: (e) => pushError(errorCopy.failed('stop'), { detail: e as Error }),
  });
  if (!call) return null;
  const since = call.startedAt;
  const shot = watching ? latestScreenImage(timeline, chatId) : null;
  return (
    <div className="browser-bar" data-testid="screen-control-bar">
      <span className="bv-site-tile screen-tile" aria-hidden>
        <Monitor size={14} />
      </span>
      <span className="browser-bar-what" data-testid="screen-control-status">
        <b>Agent driving</b> · {screenActionLabel(call.tool ?? '', call.toolArgs)}
      </span>
      {hostName ? <span className="browser-bar-site">{hostName}</span> : null}
      {typeof since === 'number' ? (
        <span className="browser-bar-time">{formatStopwatch(now - since)}</span>
      ) : null}
      <span className="browser-bar-sep" aria-hidden />
      <button
        type="button"
        className="bv-icon"
        aria-label="Watch"
        title="Watch"
        data-testid="screen-control-watch"
        disabled={latestScreenImage(timeline, chatId) === null}
        onClick={() => setWatching(true)}
      >
        <Eye size={16} aria-hidden />
      </button>
      <button
        type="button"
        className="bv-icon"
        aria-label="Stop"
        title="Stop"
        data-testid="screen-control-stop"
        disabled={stop.isPending}
        onClick={() => stop.mutate()}
      >
        <X size={16} aria-hidden />
      </button>
      {shot ? (
        <ImageLightbox
          url={shot.src}
          alt="The agent's latest screenshot"
          onClose={() => setWatching(false)}
        />
      ) : null}
    </div>
  );
}
