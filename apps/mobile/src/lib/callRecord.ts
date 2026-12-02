// The sessions this phone's calls opened on their hosts, kept on disk until the
// server confirms each has ended (spec/07 § Ending a call).
//
// A call's session lives on its host as long as the host is not told it ended:
// a dropped line is held for the resume window. The JS that holds the call can
// go without ending it — an update reloads it, Android kills the app, the user
// swipes it away — and with it go the call bar and the notification
// (PatchVoiceAudioServiceModule stops the service with the JS context). The
// phone then shows no call, so no call may be left live: the next JS to start
// ends every session still recorded here, since a context just starting holds
// no call. The record outlives the reload; only the server's answer
// (`voice.call_ended`) removes an entry, so an End pressed with no signal is
// still delivered after a reload.

import { store } from './credential';
import { callEnds } from './callEnds';
import { useUiStore } from '../stores/uiStore';

const KEY = 'patch.callSessions.v1';

/** sessionId → the chat it is on. */
type Sessions = Record<string, string>;

function read(): Sessions {
  const raw = store().getString(KEY);
  if (raw === undefined || raw === '') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed as Sessions;
  } catch (e) {
    // A record that cannot be read cannot be ended from: say so, and start a
    // new one. It is re-derivable (each call writes its own), so it must not
    // take calls down with it.
    const message = `The record of this phone's calls could not be read and was reset: ${(e as Error).message}`;
    console.log(`[patch-voice] ${message}`);
    useUiStore.getState().pushError(message);
    store().delete(KEY);
    return {};
  }
}

function write(sessions: Sessions): void {
  if (Object.keys(sessions).length === 0) store().delete(KEY);
  else store().set(KEY, JSON.stringify(sessions));
}

/** A call has (or may have) `sessionId` open on its host, on `chatId`. */
export function rememberCallSession(chatId: string, sessionId: string): void {
  const sessions = read();
  if (sessions[sessionId] === chatId) return;
  sessions[sessionId] = chatId;
  write(sessions);
}

/** The server has recorded `sessionId`'s end. */
export function forgetCallSession(sessionId: string): void {
  const sessions = read();
  if (!(sessionId in sessions)) return;
  delete sessions[sessionId];
  write(sessions);
}

/**
 * What an earlier run of the app left recorded, read once when this JS
 * context first loads this module — before it can have placed a call of its
 * own — so a call this run starts is never taken for a leftover.
 */
let leftAtStart: Sessions | null = null;

/** Read what the last run left. Called at module load; exported for tests. */
export function readLeftoverCalls(): void {
  leftAtStart = read();
}
readLeftoverCalls();

/**
 * At start-up: end every session an earlier run of the app left recorded. A
 * context just starting holds no call, so each is a call the phone no longer
 * shows. Each stays recorded until the server answers. Returns how many.
 */
export function endLeftoverCalls(): number {
  const sessions = leftAtStart ?? {};
  leftAtStart = null;
  const ids = Object.keys(sessions);
  for (const sessionId of ids) {
    console.log(`[patch-voice] ending call session ${sessionId} left by the app's last run`);
    callEnds.end(sessions[sessionId]!, sessionId);
  }
  return ids.length;
}

export function recordedCallSessions(): Sessions {
  return read();
}
