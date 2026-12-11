// What the call bar shows of a call, the same on the web title bar and the
// phone strip (spec/07 § A call is a record): the record's facts and the line's
// state come in, and the icon, tint and short word come out.

import { formatCallCost, formatUsd, type AudioSessionMode, type LiveCallCost } from './audio.js';
import type { DirectEngines } from './direct-call.js';

/** What the line is doing, once the record is up and not paused. */
export type CallActivity = 'listening' | 'working' | 'speaking';

export type CallStatusIcon =
  | 'listening'
  | 'idle'
  | 'working'
  | 'speaking'
  | 'paused'
  | 'reconnecting'
  | 'lost';

export type CallTint = 'live' | 'paused' | 'reconnecting' | 'lost';

export interface CallBarView {
  statusIcon: CallStatusIcon;
  tint: CallTint;
  /** Said beside the timer when the line is not up; null while it is. */
  word: 'Reconnecting…' | 'Connection lost' | null;
}

export interface CallBarInput {
  /** The record's facts, as `callFacts` gives them. */
  connecting: boolean;
  reconnecting: boolean;
  paused: boolean;
  /** The line gave up and the call needs a retry. */
  failed?: boolean;
  activity: CallActivity;
  muted: boolean;
  /** The user is looking at the call's own chat, which already shows the agent working. */
  onCallChat: boolean;
}

export function callBarView(i: CallBarInput): CallBarView {
  if (i.failed === true) return { statusIcon: 'lost', tint: 'lost', word: 'Connection lost' };
  if (i.paused) return { statusIcon: 'paused', tint: 'paused', word: null };
  if (i.reconnecting) {
    return { statusIcon: 'reconnecting', tint: 'reconnecting', word: 'Reconnecting…' };
  }
  return { statusIcon: liveIcon(i), tint: 'live', word: null };
}

/**
 * The one short word the desktop bar's status slot says beside the icon. It is
 * what the line is doing, so it does not depend on which chat is on screen.
 */
export type CallStatusWord =
  | 'Listening'
  | 'Thinking…'
  | 'Speaking'
  | 'Paused'
  | 'Reconnecting…'
  | 'Connection lost'
  | 'Muted'
  | 'Connecting…';

export function callStatusWord(i: CallBarInput): CallStatusWord {
  if (i.failed === true) return 'Connection lost';
  if (i.paused) return 'Paused';
  if (i.reconnecting) return 'Reconnecting…';
  if (i.connecting) return 'Connecting…';
  if (i.activity === 'speaking') return 'Speaking';
  if (i.activity === 'working') return 'Thinking…';
  return i.muted ? 'Muted' : 'Listening';
}

function liveIcon(i: CallBarInput): CallStatusIcon {
  if (i.activity === 'speaking') return 'speaking';
  if (i.activity === 'working') return i.onCallChat ? 'idle' : 'working';
  return i.muted || i.connecting ? 'idle' : 'listening';
}

/** What the line is doing, from the session's phase and a direct call's own line state. */
export function callActivity(line: {
  phase: string;
  speaking?: boolean;
  direct: { line: string } | null;
}): CallActivity {
  if (line.direct !== null) {
    if (line.direct.line === 'speaking') return 'speaking';
    return line.direct.line === 'sending' || line.direct.line === 'working'
      ? 'working'
      : 'listening';
  }
  if (line.speaking === true || line.phase === 'speaking') return 'speaking';
  return line.phase === 'thinking' ? 'working' : 'listening';
}

/** The rows of the card shown on the timer: what the call hears with and speaks with, how it runs, what it has cost. */
export function callDetailRows(call: {
  mode: AudioSessionMode;
  engines: DirectEngines | null;
  cost: LiveCallCost | null;
}): [label: string, value: string][] {
  const mode =
    call.engines !== null ? 'Direct call' : call.mode === 'hands-free' ? 'Hands-free' : 'Call';
  return [
    ...(call.engines === null
      ? []
      : ([
          ['Hearing', call.engines.hearing],
          ['Voice', call.engines.voice],
        ] as [string, string][])),
    ['Mode', mode],
    ...(call.cost === null ? [] : ([['Cost', formatCallCost(call.cost)]] as [string, string][])),
  ];
}

/** The spend warning in a sentence (spec/07 § Spend guards): the amount passed, and when the call is about to end. */
export function costWarningText(w: {
  usd: number;
  passedUsd?: number;
  endsAtUsd?: number;
}): string {
  const passed =
    w.passedUsd === undefined
      ? `This call has cost ${formatUsd(w.usd)}.`
      : `This call has passed ${formatUsd(w.passedUsd)}.`;
  return w.endsAtUsd === undefined
    ? passed
    : `${passed} The call ends by itself at ${formatUsd(w.endsAtUsd)}.`;
}
