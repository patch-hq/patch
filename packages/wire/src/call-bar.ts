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
  word: 'Reconnecting…' | 'Connection lost' | SwitchedWord | null;
}

/** What the bar says while a call that moved to another chat is not yet ready to hear the user. */
export type SwitchedWord = `Switched to ${string}`;

export const switchedWord = (chatName: string): SwitchedWord => `Switched to ${chatName}`;

/**
 * What the call says aloud when it moves to another chat: the chat's title with anything
 * unspeakable (emoji, symbols, markdown marks) taken out, so a title of only such marks is
 * just `Switched`.
 */
export function switchedSpeech(chatName: string): string {
  const name = chatName
    .replace(/[^\p{L}\p{N}\s'’.,&:()-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name === '' ? 'Switched' : `Switched to ${name}`;
}

/** The most a surface shows the switch notice for, whether or not it saw the new chat become ready. */
export const SWITCH_NOTICE_MAX_MS = 12_000;

/**
 * Whether a surface opens the chat a call just moved to (spec/07 § Switching a call's chat). The
 * device holding the call always does, so the user is looking at the chat the call is on; every
 * other device does only if it was showing the chat the call left. Nobody is moved off a chat
 * they are typing in.
 */
export function followsSwitch(i: {
  holdsCall: boolean;
  /** The chat this surface is showing, if any. */
  viewing: string | null;
  /** The chat the call left. */
  from: string;
  /** Unsent text in the composer of the chat being shown. */
  typing: boolean;
}): boolean {
  if (i.typing) return false;
  return i.holdsCall || i.viewing === i.from;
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
  /** The name of the chat the call just moved to, until that chat is ready to hear the user (spec/07 § Switching a call's chat). */
  switchedTo?: string | null;
}

export function callBarView(i: CallBarInput): CallBarView {
  if (i.failed === true) return { statusIcon: 'lost', tint: 'lost', word: 'Connection lost' };
  if (i.paused) return { statusIcon: 'paused', tint: 'paused', word: null };
  if (i.reconnecting) {
    return { statusIcon: 'reconnecting', tint: 'reconnecting', word: 'Reconnecting…' };
  }
  if (i.switchedTo != null) {
    return { statusIcon: liveIcon(i), tint: 'live', word: switchedWord(i.switchedTo) };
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
  | 'Connecting…'
  | SwitchedWord;

export function callStatusWord(i: CallBarInput): CallStatusWord {
  if (i.failed === true) return 'Connection lost';
  if (i.paused) return 'Paused';
  if (i.reconnecting) return 'Reconnecting…';
  if (i.switchedTo != null) return switchedWord(i.switchedTo);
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
