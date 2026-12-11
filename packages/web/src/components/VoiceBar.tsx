// The call bar: the title-bar row of a sustained voice session, call or
// hands-free (spec/07 § Session modes). It says what the line is doing with an
// icon, names the call's chat, counts the time, and keeps the controls; the
// engines and the cost are on the card shown over the timer.

import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { Bot, Mic, MicOff, Pause, PhoneOff, Play, Volume2, WifiOff } from 'lucide-react';
import { callElapsedMs } from '@patch/wire/audio';
import {
  callActivity,
  callBarView,
  callDetailRows,
  costWarningText,
  type CallStatusIcon,
} from '@patch/wire/call-bar';
import { useVoiceStore } from '../stores/voiceStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { focusedChatId } from '../model/select.js';
import { openRef } from '../lib/open.js';
import {
  toggleCallMute,
  endVoiceCall,
  pauseVoiceCall,
  resumeVoiceCall,
} from '../lib/voiceController.js';
import { callChatName } from '../lib/chatTitle.js';
import { formatStopwatch } from '../lib/elapsed.js';
import { CallVideoButtons, CallVideoPreview } from './CallVideoControls.js';

const STATUS_ICONS: Record<Exclude<CallStatusIcon, 'listening' | 'idle'>, JSX.Element> = {
  working: <Bot size={18} aria-hidden />,
  speaking: <Volume2 size={18} aria-hidden />,
  paused: <Pause size={18} aria-hidden />,
  reconnecting: <WifiOff size={18} aria-hidden />,
  lost: <WifiOff size={18} aria-hidden />,
};

const STATUS_LABELS: Record<CallStatusIcon, string> = {
  listening: 'Listening',
  idle: 'Listening',
  working: 'Agent working',
  speaking: 'Speaking',
  paused: 'Paused',
  reconnecting: 'Reconnecting',
  lost: 'Connection lost',
};

function StatusIcon({ icon }: { icon: CallStatusIcon }): JSX.Element {
  const label = STATUS_LABELS[icon];
  if (icon === 'listening' || icon === 'idle') {
    return (
      <span className={`cb-wave${icon === 'idle' ? ' idle' : ''}`} role="img" aria-label={label}>
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  return (
    <span className={`cb-ico ${icon}`} role="img" aria-label={label}>
      {STATUS_ICONS[icon]}
    </span>
  );
}

export function VoiceBar(): JSX.Element | null {
  const call = useVoiceStore((s) => s.call);
  const onCallChat = useLayoutStore((s) => {
    const open = focusedChatId(s);
    return open !== null && open === call?.chatId;
  });
  const chatName = useChatStore((s) => (call ? (s.chats[call.chatId]?.name ?? null) : null));
  const [now, setNow] = useState(() => Date.now());

  // Tick off the stable startedAt, NOT the whole `call` object: `call` mutates
  // on every audio frame, so depending on it would clear and recreate the
  // interval before it reached 1000ms and freeze the timer.
  const startedAt = call?.startedAt;
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  if (!call) return null;

  const view = callBarView({
    connecting: call.phase === 'connecting',
    reconnecting: call.reconnecting,
    paused: call.paused !== null,
    activity: callActivity({
      phase: call.phase,
      speaking: call.agentSpeaking,
      direct: call.direct?.status ?? null,
    }),
    muted: call.muted,
    onCallChat,
  });
  const title = callChatName(call.chatId, chatName);
  const warning = call.costWarning === null ? null : costWarningText(call.costWarning);

  return (
    <div
      className="cb"
      data-testid="voice-bar"
      data-state={view.tint}
      data-mode={call.mode}
      role="status"
    >
      <span className="cb-lead">
        <StatusIcon icon={view.statusIcon} />
      </span>
      {onCallChat ? (
        <span className="cb-chat here" data-testid="voice-bar-chat" title="You are in this chat">
          {title}
        </span>
      ) : (
        <button
          type="button"
          className="cb-chat"
          data-testid="voice-bar-chat"
          title={`Go to ${title}`}
          onClick={() => openRef({ kind: 'chat', chatId: call.chatId })}
        >
          {title}
        </button>
      )}
      <span className="cb-time" data-testid="voice-bar-timer" tabIndex={0}>
        {formatStopwatch(
          callElapsedMs({
            startedAt: call.startedAt,
            now,
            pausedAt: call.pausedAt,
            pausedMs: call.pausedMs,
          }),
        )}
        <div className="cb-detail" role="tooltip" data-testid="voice-bar-detail">
          {callDetailRows({
            mode: call.mode,
            engines: call.direct?.engines ?? null,
            cost: call.cost,
          }).map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              {label === 'Cost' ? <b>{value}</b> : value}
            </div>
          ))}
        </div>
      </span>
      {view.word === null ? null : (
        <span className={`cb-note ${view.tint}`} data-testid="voice-bar-word">
          {view.word}
        </span>
      )}
      {call.direct?.status.failure ? (
        <span className="cb-note lost" data-testid="voice-bar-failure">
          {call.direct.status.failure}
        </span>
      ) : null}
      {warning === null ? null : (
        <span className="cb-note warn" data-testid="voice-bar-cost-warning">
          {warning}
        </span>
      )}
      <span className="cb-acts">
        {call.paused !== null ? (
          <button
            type="button"
            className="cb-btn"
            data-testid="voice-bar-resume"
            aria-label="Resume"
            title="Resume"
            onClick={() => void resumeVoiceCall()}
          >
            <Play size={16} aria-hidden />
          </button>
        ) : view.tint === 'live' ? (
          <>
            <button
              type="button"
              className={`cb-btn${call.muted ? ' on' : ''}`}
              data-testid="voice-bar-mute"
              aria-label={call.muted ? 'Unmute' : 'Mute'}
              aria-pressed={call.muted}
              title={call.muted ? 'Unmute' : 'Mute'}
              onClick={toggleCallMute}
            >
              {call.muted ? <MicOff size={16} aria-hidden /> : <Mic size={16} aria-hidden />}
            </button>
            <CallVideoButtons />
            <button
              type="button"
              className="cb-btn"
              data-testid="voice-bar-pause"
              aria-label="Pause"
              title="Pause"
              onClick={() => pauseVoiceCall()}
            >
              <Pause size={16} aria-hidden />
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="cb-btn end"
          data-testid="voice-bar-end"
          aria-label="End call"
          title="End call"
          onClick={() => endVoiceCall()}
        >
          <PhoneOff size={16} aria-hidden />
        </button>
      </span>
      <CallVideoPreview />
    </div>
  );
}
