// The call bar: the title-bar row of a sustained voice session, call or
// hands-free (spec/07 § Session modes). A full-width strip of fixed slots, left
// to right: mode, status (icon and word), timer, cost, the call's chat, the
// level meter taking all that is left, then the controls. The slots never move
// between states (design/voice-bar-fullwidth); the engines and the cost detail
// are on the card shown over the timer.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Bot, Mic, MicOff, Pause, PhoneOff, Play, Volume2, WifiOff } from 'lucide-react';
import { callElapsedMs, formatCallCost, type AudioSessionMode } from '@patch/wire/audio';
import {
  callActivity,
  callBarView,
  callDetailRows,
  callStatusWord,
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
import { CallDevicePicker } from './CallDevicePicker.js';
import { CallVideoButtons, CallVideoPreview } from './CallVideoControls.js';

const STATUS_ICONS: Record<CallStatusIcon, JSX.Element> = {
  listening: <Mic size={18} aria-hidden />,
  idle: <Mic size={18} aria-hidden />,
  working: <Bot size={18} aria-hidden />,
  speaking: <Volume2 size={18} aria-hidden />,
  paused: <Pause size={18} aria-hidden />,
  reconnecting: <WifiOff size={18} aria-hidden />,
  lost: <WifiOff size={18} aria-hidden />,
};

const MODE_HEAD: Record<AudioSessionMode, string> = {
  call: 'On call',
  'hands-free': 'Hands-free',
};

function StatusIcon({ icon, muted }: { icon: CallStatusIcon; muted: boolean }): JSX.Element {
  if (muted && (icon === 'listening' || icon === 'idle')) {
    return (
      <span className="cb-ico idle" aria-hidden>
        <MicOff size={18} aria-hidden />
      </span>
    );
  }
  return (
    <span className={`cb-ico ${icon}`} aria-hidden>
      {STATUS_ICONS[icon]}
    </span>
  );
}

/** Bars kept in the window; the newest level enters on the right and scrolls left. */
const METER_BARS = 160;
const METER_TICK_MS = 80;

/**
 * The level meter: thin vertical bars filling the slot, a rolling window of the
 * smoothed mic level sampled on a timer (the level itself updates per audio
 * frame, far too often to render each one). `flat` draws the still, dotted
 * line of a state with nothing to show (thinking, muted, paused).
 */
function Meter({ level, flat }: { level: number; flat: boolean }): JSX.Element {
  const [bars, setBars] = useState<number[]>(() => new Array<number>(METER_BARS).fill(0));
  const levelRef = useRef(level);
  levelRef.current = flat ? 0 : level;
  useEffect(() => {
    const id = window.setInterval(() => {
      setBars((prev) => [...prev.slice(1), levelRef.current]);
    }, METER_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="cb-line" data-testid="voice-bar-line" data-flat={flat ? '' : undefined}>
      <span className="cb-meter" data-testid="voice-bar-meter" aria-hidden>
        {flat
          ? null
          : bars.map((v, i) => (
              <i
                key={i}
                style={{ height: `${Math.round(8 + Math.min(1, Math.max(0, v)) * 92)}%` }}
              />
            ))}
      </span>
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

  const lineNow = callActivity({
    phase: call.phase,
    speaking: call.agentSpeaking,
    direct: call.direct?.status ?? null,
  });
  const title = callChatName(call.chatId, chatName);
  const input = {
    connecting: call.phase === 'connecting',
    reconnecting: call.reconnecting,
    paused: call.paused !== null,
    activity: lineNow,
    muted: call.muted,
    onCallChat,
    switchedTo: call.switchedTo ? title : null,
  } as const;
  const view = callBarView(input);
  const word = callStatusWord(input);
  const warning = call.costWarning === null ? null : costWarningText(call.costWarning);
  // The meter is live while the line is up and either side is talking; every other state draws it flat.
  const flat =
    view.tint !== 'live' ||
    call.muted ||
    call.phase === 'connecting' ||
    (lineNow !== 'listening' && lineNow !== 'speaking');

  return (
    <div
      className="cb"
      data-testid="voice-bar"
      data-state={view.tint}
      data-mode={call.mode}
      role="status"
    >
      <span className="cb-mode" data-testid="voice-bar-head">
        {MODE_HEAD[call.mode]}
      </span>
      <span
        className="cb-status"
        data-testid="voice-bar-status"
        data-status={word}
        role="img"
        aria-label={word}
      >
        <StatusIcon icon={view.statusIcon} muted={call.muted} />
        <span className="cb-status-word">{word}</span>
      </span>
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
      <span className="cb-cost" data-testid="voice-bar-cost">
        {call.cost === null ? null : call.cost.usd === null ? '—' : formatCallCost(call.cost)}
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
      <Meter level={call.level} flat={flat} />
      {call.direct?.status.failure ? (
        <span
          className="cb-note lost"
          data-testid="voice-bar-failure"
          title={call.direct.status.failure}
        >
          {call.direct.status.failure}
        </span>
      ) : null}
      {warning === null ? null : (
        <span className="cb-note warn" data-testid="voice-bar-cost-warning" title={warning}>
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
            <Play size={18} aria-hidden />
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
              {call.muted ? <MicOff size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
            </button>
            <CallDevicePicker />
            <CallVideoButtons />
            <button
              type="button"
              className="cb-btn"
              data-testid="voice-bar-pause"
              aria-label="Pause"
              title="Pause"
              onClick={() => pauseVoiceCall()}
            >
              <Pause size={18} aria-hidden />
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
          <PhoneOff size={18} aria-hidden />
        </button>
      </span>
      <CallVideoPreview />
    </div>
  );
}
