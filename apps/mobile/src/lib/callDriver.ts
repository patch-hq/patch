// This phone's audio for the call it holds (spec/07 § A call is a record). It does
// what the shared controller tells it — dial a call, hang up — and reports what the
// line does to the call's host as commands. An agent call's line is a session on
// the host, kept by a `CallLine` (attempts, backoff, the call log) and opened in
// callLine.ts; a direct call's is this phone's own engines (directCall.ts).

import { errorCopy } from '@patch/wire';
import { CallController, type CallDriver } from '@patch/wire/call-controller';
import { CallLine, type CallLinePhase } from '@patch/wire/call-line';
import type { CallRecord } from '@patch/wire/call-model';
import { closeAttempt, closeCall, openAttempt, sendOn } from './callLine';
import { callCommands } from './callCommands';
import { endHeldCall, heldCall, mySurfaceId } from './callSurface';
import { clearQuietTimer, heardSomething } from './callQuiet';
import { playCallSound } from './callSounds';
import { holdCallService, setTransientFocus } from './callService';
import { nativeCallClock } from './callTransport';
import { dialDirect, directLine, hangUpDirect, reannounceDirect } from './directCall';
import { usePresenceStore } from '../stores/presenceStore';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';

/** What the user asked of the call it is starting, for its first dial only. */
interface Launch {
  /** Why the agent rang, on a call answering its `patch_call`: the voice opens with it. */
  callReason?: string;
  /** Answered on its own for an agent: take transient audio focus (callService.ts). */
  transientFocus?: boolean;
  /** Run once, when the line first goes live (a video call turns its camera on). */
  onLive?: () => void;
}
let launch: Launch = {};
export function setLaunch(next: Launch): void {
  launch = next;
}

let agent: { callId: string; line: CallLine } | null = null;

/**
 * Silence on a line that is still open (spec/07 § A dropped call comes back): the
 * bar shows Lost contact and the reconnecting sound plays until the host is heard
 * again. Nothing is torn down; only the transport closing loses the line.
 */
function onLineContact(heard: boolean): void {
  useVoiceStore.getState().setCallReconnecting(!heard);
  if (heard) void playCallSound('reconnected');
}

function onLinePhase(next: CallLinePhase, prev: CallLinePhase, reason?: string): void {
  const st = useVoiceStore.getState();
  if (next === 'live') {
    st.setCallReconnecting(false);
    void playCallSound(prev === 'reconnecting' ? 'reconnected' : 'connected');
    heardSomething();
    return;
  }
  if (next === 'reconnecting') {
    // Nothing said while the line is down is kept: the dead attempt's session took
    // its microphone and playback with it, and the next attempt starts both afresh.
    st.setCallReconnecting(true);
    st.setCallPhase('connecting');
    return;
  }
  if (next === 'ended') {
    // The resume window ran out: the call ends, and never starts another by itself.
    void playCallSound('ended');
    endHeldCall();
    return;
  }
  // failed — loud: the strip names why, with Retry and End. The host is asked to
  // pause the call, so it closes the session it opened rather than hold it for a
  // resume this phone will not make; Retry is a resume. NO FALLBACK.
  console.log(`[patch-voice] call failed: ${reason}`);
  st.setError(reason as string);
  useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: reason as string });
  void playCallSound('failed');
  const held = heldCall();
  if (held !== undefined)
    callCommands.request({ op: 'pause', callId: held.callId, pauseReason: 'button' });
}

function dialAgent(record: CallRecord): void {
  const first = launch;
  launch = {};
  if (first.transientFocus !== undefined) setTransientFocus(first.transientFocus);
  let reason = first.callReason;
  let onLive = first.onLive;
  const line: CallLine = new CallLine(
    {
      dial: (attempt, resumes) => {
        // A redial goes to the chat the call is on now: the voice agent may have switched it.
        const onChat = useVoiceStore.getState().activeSession?.chatId ?? record.chatId;
        // Never repeated on a redial: the voice already opened with it.
        void openAttempt(line, record.callId, onChat, attempt, {
          ...(reason !== undefined && resumes === null ? { callReason: reason } : {}),
        });
        reason = undefined;
      },
      hangUp: closeAttempt,
      send: sendOn,
      phase: (next, prev, why) => {
        onLinePhase(next, prev, why);
        if (next === 'live') onLive?.();
        onLive = undefined;
      },
      contact: onLineContact,
      cost: (cost) => useVoiceStore.getState().setCallCost(cost),
    },
    nativeCallClock,
  );
  agent = { callId: record.callId, line };
  line.start();
}

/** Stop the agent line: its log goes to the host while the session is still open, then nothing it hears counts. */
function hangUpAgent(): void {
  const a = agent;
  agent = null;
  if (a === null) return;
  a.line.end();
  closeCall();
}

const driver: CallDriver = {
  line: () => (agent !== null ? { callId: agent.callId } : directLine()),
  dial: (record) =>
    record.kind === 'direct' ? void dialDirect(record, holdCallService) : dialAgent(record),
  hangUp: () => {
    hangUpAgent();
    hangUpDirect();
    clearQuietTimer();
  },
};

const controller = new CallController(driver, () => mySurfaceId() ?? '');

useVoiceStore.subscribe((s, prev) => {
  if (s.calls !== prev.calls) controller.update(s.calls);
});

// The host may have marked a direct call's line lost while this phone kept it.
usePresenceStore.subscribe((s, prev) => {
  if (s.connection === 'connected' && prev.connection !== 'connected') reannounceDirect();
});
