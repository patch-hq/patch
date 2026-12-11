// VoiceBar — the surface of a sustained voice session, in BOTH modes
// (spec/07 § Session modes). Replaces the floating call capsule.
//
// The capsule was a call UI: a pill that appeared over the app and said who
// last spoke. Hands-free is not a call — it is a mode you switch on and leave
// on, and in it most of what the mic hears is deliberately dropped (only an
// addressed utterance is a turn). Presented in the capsule that read as a call
// that ignored you: you spoke, the words were discarded at the host for want
// of the address word, and nothing on screen said so.
//
// So a sustained session takes a strip of the window instead, in flow at the
// top of the shell, and that strip always states what the line is doing:
//
//   connecting   Connecting…
//   reconnecting Lost contact — the line dropped and the call is trying to resume
//   waiting      hands-free: Waiting for you to say “patch”   ·  call: Listening
//   hearing      Hearing you — the words themselves are in the chat, as your bubble
//   heard        what it heard, greyed — dropped, because it wasn't addressed
//   thinking     Thinking…
//   speaking     Speaking — the reply streams into the chat
//   paused       Paused — the line is closed, Resume opens it again on the same chat
//
// Same bar, same controls, one mode switch between them.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Ear, Info, MicOff, MessageSquare, Pause, PhoneOff, Play, Timer } from 'lucide-react';
import {
  callElapsedMs,
  formatCallCost,
  formatUsd,
  type AudioSessionMode,
  type LiveCallCost,
} from '@patch/wire/audio';
import { handsFreeHintText } from '@patch/wire/call-line';
import { useVoiceStore, type CostWarning } from '../stores/voiceStore.js';
import { usePreferencesStore } from '../stores/preferencesStore.js';
import {
  toggleCallMute,
  endVoiceCall,
  setCallMode,
  pauseVoiceCall,
  resumeVoiceCall,
} from '../lib/voiceController.js';
import { formatStopwatch } from '../lib/elapsed.js';
import { directCallLine } from '../lib/direct/directCall.js';
import { CallVideoButtons, CallVideoPreview } from './CallVideoControls.js';

/** How long a dropped utterance stays on the bar before it returns to waiting. */
export const HEARD_LINGER_MS = 8_000;

const MODE_HEAD: Record<AudioSessionMode, string> = {
  call: 'On call',
  'hands-free': 'Hands-free',
};
const NEXT_MODE: Record<AudioSessionMode, AudioSessionMode> = {
  call: 'hands-free',
  'hands-free': 'call',
};

export function VoiceBar(): JSX.Element | null {
  const call = useVoiceStore((s) => s.call);
  const addressWord = usePreferencesStore((s) => s.preferences.addressWord);
  const [now, setNow] = useState(() => Date.now());

  // Tick off the stable startedAt, NOT the whole `call` object: `call` mutates
  // on every audio frame (level/transcript updates fire many times a second),
  // so depending on it here would clear and recreate the interval before it
  // ever reached 1000ms, freezing the timer at 00:00.
  const startedAt = call?.startedAt;
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);

  // A dropped utterance is feedback ("it heard you, it did not send it"), not a
  // log: show it, then go back to saying what the line is waiting for.
  const unaddressed = call?.unaddressed ?? null;
  useEffect(() => {
    if (unaddressed === null) return;
    const id = window.setTimeout(
      () => useVoiceStore.getState().setCallUnaddressed(null),
      HEARD_LINGER_MS,
    );
    return () => window.clearTimeout(id);
  }, [unaddressed]);

  if (!call) return null;

  const word = addressWord.trim() === '' ? 'patch' : addressWord.trim();
  const next = NEXT_MODE[call.mode];
  const direct = call.direct;
  const followUpLeft =
    call.mode === 'hands-free' && call.followUpUntil !== null
      ? Math.max(0, Math.ceil((call.followUpUntil - now) / 1000))
      : 0;
  const { state } = describeLine({ ...call, followUp: followUpLeft > 0 }, '', word);
  // Same rows as the phone's call strip: status row, then one quiet note line.
  // A direct call's failed engine is named there, and the call stays open.
  const note = direct?.status.failure ?? callNote(call, state, addressWord);
  const warning = call.costWarning === null ? null : costWarningText(call.costWarning);
  // What the line slot holds. `flat` marks the states with no live meter: on the
  // desktop bar those draw a dotted flat line, and the words are in the status slot.
  let lineNode: JSX.Element;
  let flat = true;
  if (state === 'paused') {
    lineNode = <span className="vb-text">Paused</span>;
  } else if (direct && call.phase !== 'connecting') {
    if (direct.status.line === 'listening' || direct.status.line === 'hearing') {
      lineNode = <Waveform level={call.muted ? 0 : call.level} />;
      flat = call.muted;
    } else {
      lineNode = (
        <span className="vb-text" data-testid="voice-bar-direct-status">
          {directCallLine(direct.status, now)}
        </span>
      );
    }
  } else if (state === 'connecting' || state === 'reconnecting') {
    lineNode = <ConnectingLabel word={state === 'reconnecting' ? 'Lost contact' : 'Connecting'} />;
  } else if (state === 'thinking') {
    lineNode = <span className="vb-text">Agent working</span>;
  } else if (state === 'hearing' && call.mode === 'hands-free') {
    lineNode = (
      <span className="vb-text" data-testid="voice-bar-hearing">
        Hearing you
      </span>
    );
  } else {
    lineNode = <Waveform level={call.muted ? 0 : call.level} />;
    flat = call.muted;
  }
  const status = statusOf(
    { muted: call.muted, direct: direct !== null },
    state,
    word,
    direct && call.phase !== 'connecting' ? directCallLine(direct.status, now) : null,
  );

  return (
    <div
      className="voice-bar"
      data-testid="voice-bar"
      data-mode={call.mode}
      data-state={state}
      role="status"
    >
      <div className="vb-row">
        <span
          className="vb-mode"
          data-testid="voice-bar-head"
          title={direct ? `${MODE_HEAD[call.mode]} · direct · ${direct.setup}` : undefined}
        >
          {MODE_HEAD[call.mode]}
          {direct ? <span className="vb-mode-direct"> · direct</span> : null}
        </span>
        <span className="vb-status" data-testid="voice-bar-status" data-tone={status.tone}>
          <span className="vb-dot" aria-hidden />
          <span className="vb-status-text" title={status.text}>
            {status.text}
          </span>
        </span>
        <span className="vb-timer" data-testid="voice-bar-timer">
          {formatStopwatch(
            callElapsedMs({
              startedAt: call.startedAt,
              now,
              pausedAt: call.pausedAt,
              pausedMs: call.pausedMs,
            }),
          )}
        </span>
        {call.cost ? (
          <span className="vb-cost" data-testid="voice-bar-cost">
            {formatCallCost(call.cost)}
          </span>
        ) : (
          // Holds the cost's place on the desktop bar, so its arrival moves nothing.
          <span className="vb-cost vb-cost-empty" aria-hidden />
        )}
        {direct ? (
          <>
            <span className="vb-setup" data-testid="voice-bar-setup">
              {direct.setup}
            </span>
            <EnginesSlot setup={direct.setup} cost={call.cost} />
          </>
        ) : null}
        <span className="vb-line" data-testid="voice-bar-line" data-flat={flat ? '' : undefined}>
          {lineNode}
          {followUpLeft > 0 && state !== 'paused' && state !== 'speaking' ? (
            <span
              className="vb-follow-up"
              data-testid="voice-bar-follow-up"
              title={`Reply without saying “${word}” for ${followUpLeft} more seconds`}
              aria-label={`Reply without saying ${word}: ${followUpLeft} seconds left`}
            >
              <Timer size={14} aria-hidden />
              {followUpLeft}s
            </span>
          ) : null}
        </span>
        <span className="vb-actions">
          {state === 'paused' ? (
            <button
              type="button"
              className="vb-action"
              data-testid="voice-bar-resume"
              aria-label="resume call"
              title="Resume"
              onClick={() => void resumeVoiceCall()}
            >
              <Play size={18} aria-hidden />
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`vb-action ${call.muted ? 'muted' : ''}`}
                data-testid="voice-bar-mute"
                aria-label={call.muted ? 'unmute' : 'mute'}
                aria-pressed={call.muted}
                title={call.muted ? 'Unmute' : 'Mute'}
                onClick={toggleCallMute}
              >
                <MicOff size={18} aria-hidden />
              </button>
              <CallVideoButtons />
              {/* One control switches the two modes without tearing the session down. A direct call has one mode. */}
              {direct ? null : (
                <button
                  type="button"
                  className="vb-action"
                  data-testid="voice-bar-mode"
                  aria-label={`switch to ${MODE_HEAD[next].toLowerCase()}`}
                  title={next === 'hands-free' ? 'Switch to hands-free' : 'Switch to call'}
                  onClick={() => setCallMode(next)}
                >
                  {next === 'hands-free' ? (
                    <Ear size={18} aria-hidden />
                  ) : (
                    <MessageSquare size={18} aria-hidden />
                  )}
                </button>
              )}
              <button
                type="button"
                className="vb-action"
                data-testid="voice-bar-pause"
                aria-label="pause call"
                title="Pause"
                onClick={() => pauseVoiceCall()}
              >
                <Pause size={18} aria-hidden />
              </button>
            </>
          )}
          <button
            type="button"
            className="vb-action end"
            data-testid="voice-bar-end"
            aria-label="end voice session"
            title="End"
            onClick={() => endVoiceCall()}
          >
            <PhoneOff size={18} aria-hidden />
          </button>
        </span>
      </div>
      <CallVideoPreview />
      {warning === null ? null : (
        <div className="vb-note vb-note-warn" data-testid="voice-bar-cost-warning">
          {warning}
        </div>
      )}
      {note === null ? null : (
        <div
          className={`vb-note${direct?.status.failure ? ' vb-note-error' : ''}${
            call.unaddressed === null && !direct?.status.failure ? ' vb-note-hint' : ''
          }`}
          data-testid="voice-bar-note"
        >
          {note}
        </div>
      )}
    </div>
  );
}

type StatusTone = 'ok' | 'busy' | 'muted' | 'idle';

/**
 * The status slot: one short label and the colour of its dot. The desktop bar
 * keeps it in a fixed-width slot, so it is always short (the long forms —
 * “Waiting for you to say …”, the dropped words — are the line and the note,
 * which the phone and web still show).
 */
function statusOf(
  call: { muted: boolean; direct: boolean },
  state: Line['state'],
  word: string,
  directText: string | null,
): { text: string; tone: StatusTone } {
  switch (state) {
    case 'paused':
      return { text: 'Paused', tone: 'idle' };
    case 'reconnecting':
      return { text: 'Lost contact', tone: 'busy' };
    case 'connecting':
      return { text: 'Connecting…', tone: 'busy' };
    case 'thinking':
      return { text: 'Thinking…', tone: 'busy' };
    case 'speaking':
      return { text: 'Speaking', tone: 'ok' };
    default:
      break;
  }
  // A direct call's own line (Thinking…, an agent working for a while) outranks the generic state.
  if (
    call.direct &&
    directText !== null &&
    directText !== 'Listening' &&
    directText !== 'Hearing you'
  ) {
    return { text: directText, tone: directText === 'Speaking' ? 'ok' : 'busy' };
  }
  if (call.muted) return { text: 'Muted', tone: 'muted' };
  if (state === 'hearing') return { text: 'Hearing you', tone: 'ok' };
  if (state === 'waiting') return { text: `Say “${word}”`, tone: 'ok' };
  return { text: 'Listening', tone: 'ok' };
}

/**
 * The engines slot (desktop bar): a word and an info icon, with the provider
 * names only in the tooltip. Folded away on a narrow window, where the same
 * names move to the mode label's tooltip.
 */
function EnginesSlot({ setup, cost }: { setup: string; cost: LiveCallCost | null }): JSX.Element {
  return (
    <span className="vb-engines" data-testid="voice-bar-engines">
      Direct
      <button
        type="button"
        className="vb-info"
        aria-label="Engines"
        aria-describedby="vb-engines-pop"
      >
        <Info size={18} aria-hidden />
      </button>
      <span className="vb-engines-pop" id="vb-engines-pop" role="tooltip">
        <span>
          <i>Engines</i>
          <b>{setup}</b>
        </span>
        {cost ? (
          <span>
            <i>Cost</i>
            <b>{formatCallCost(cost)}</b>
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** The spend warning in a sentence (spec/07 § Spend guards): the amount passed, and when the call is about to end. */
export function costWarningText(w: CostWarning): string {
  const ends =
    w.endsAtUsd === undefined ? '' : ` The call ends by itself at ${formatUsd(w.endsAtUsd)}.`;
  const passed =
    w.passedUsd === undefined
      ? `This call has cost ${formatUsd(w.usd)}.`
      : `This call has passed ${formatUsd(w.passedUsd)}.`;
  return passed + ends;
}

/** `Connecting` (or `Lost contact`) with dots that count up, as on the phone. */
function ConnectingLabel({ word }: { word: 'Connecting' | 'Lost contact' }): JSX.Element {
  const [dots, setDots] = useState(1);
  useEffect(() => {
    const id = window.setInterval(() => setDots((d) => (d % 3) + 1), 400);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="vb-text" data-testid="voice-bar-connecting">
      {word}
      {word === 'Connecting' ? '.'.repeat(dots) : ''}
    </span>
  );
}

/** The second line: a dropped utterance, or the hands-free hint. */
function callNote(
  call: { mode: AudioSessionMode; phase: string; transcript: string; unaddressed: string | null },
  state: Line['state'],
  addressWord: string,
): string | null {
  if (state === 'connecting' || state === 'reconnecting' || state === 'paused') return null;
  if (call.unaddressed !== null) {
    return `Heard “${call.unaddressed}” — not addressed, so not sent`;
  }
  if (call.mode === 'hands-free') {
    return handsFreeHintText(addressWord);
  }
  return null;
}

/**
 * Bars kept in the window; the newest level enters on the right and scrolls left.
 * Narrow strips show the newest 64 of them; the desktop bar's wide meter shows all.
 */
const WAVE_BARS = 200;
const WAVE_TICK_MS = 80;

/**
 * Live input waveform: thin vertical bars filling the width. Heights are a
 * rolling window of the smoothed mic level, sampled on a timer (the level
 * itself updates per audio frame, far too often to render each one).
 */
function Waveform({ level }: { level: number }): JSX.Element {
  const [bars, setBars] = useState<number[]>(() => new Array<number>(WAVE_BARS).fill(0));
  const levelRef = useRef(level);
  levelRef.current = level;
  useEffect(() => {
    const id = window.setInterval(() => {
      setBars((prev) => [...prev.slice(1), levelRef.current]);
    }, WAVE_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  return (
    <span className="vb-wave" data-testid="voice-bar-wave" aria-label="Listening" role="img">
      {bars.map((v, i) => (
        <i key={i} style={{ height: `${Math.round(8 + Math.min(1, Math.max(0, v)) * 92)}%` }} />
      ))}
    </span>
  );
}

interface Line {
  /** Short left-hand label, or null when the text speaks for itself. */
  tag: string | null;
  text: string;
  /** Drives the bar's styling, and what a test asserts on. */
  state:
    | 'connecting'
    | 'reconnecting'
    | 'listening'
    | 'waiting'
    | 'hearing'
    | 'heard'
    | 'thinking'
    | 'speaking'
    | 'paused';
}

interface LineInput {
  mode: AudioSessionMode;
  phase: string;
  agentSpeaking: boolean;
  transcript: string;
  unaddressed: string | null;
  lastLine: string;
  reconnecting: boolean;
  /** Set while the call is paused (spec/07 § Pause). */
  paused?: string | null;
  /** The hands-free follow-up window is open: no address word is needed. */
  followUp?: boolean;
}

/**
 * What the bar says right now. Ordered by precedence: what the line is DOING
 * (speaking / thinking / hearing) beats what it last did (heard), which beats
 * the resting state — and the resting state is the one that differs by mode,
 * because in hands-free it has to name the word that wakes it.
 */
export function describeLine(call: LineInput, _chatName: string, addressWord: string): Line {
  if (call.paused != null) return { tag: null, text: 'Paused', state: 'paused' };
  // A dropped line says so above anything it was doing when it dropped.
  if (call.reconnecting) return { tag: null, text: 'Lost contact', state: 'reconnecting' };
  if (call.agentSpeaking || call.phase === 'speaking') {
    return { tag: null, text: 'Speaking', state: 'speaking' };
  }
  if (call.phase === 'thinking') return { tag: null, text: 'Thinking…', state: 'thinking' };
  if (call.transcript !== '' || call.phase === 'transcribing') {
    return { tag: null, text: 'Hearing you', state: 'hearing' };
  }
  if (call.unaddressed !== null) {
    return {
      tag: 'HEARD',
      text: `${call.unaddressed} — not addressed, so not sent`,
      state: 'heard',
    };
  }
  if (call.phase === 'connecting') {
    return { tag: null, text: 'Connecting…', state: 'connecting' };
  }
  if (call.mode === 'hands-free' && call.followUp !== true) {
    return { tag: null, text: `Waiting for you to say “${addressWord}”`, state: 'waiting' };
  }
  return { tag: null, text: 'Listening', state: 'listening' };
}
