// This phone's audio for the call it holds (spec/07 § A call is a record). It does
// what the shared controller tells it — dial a call, hang up — and reports what the
// line does to the call's host as commands. An agent call's line is a session on
// the host, kept by a `CallLine` (attempts, backoff, the call log) and opened in
// callLine.ts; a direct call's is this phone's own engines (directCall.ts).

import { usePresenceStore } from '@patch/client';
import { errorCopy } from '@patch/wire';
import { pushVoiceError, voiceSentence } from './voiceErrors';
import {
  CallController,
  movedInPlace,
  startAgentLine,
  type CallDriver,
} from '@patch/wire/call-controller';
import type { CallLine } from '@patch/wire/call-line';
import type { CallRecord } from '@patch/wire/call-model';
import { closeAttempt, closeCall, openAttempt, sendOn } from './callLine';
import { callSurface, mySurfaceId, quiet } from './callSurface';
import { playCallSound } from './callSounds';
import { holdCallService } from './callService';
import { nativeCallClock } from './callTransport';
import { useReadAloud } from './readAloud';
import { useSoundFile } from './soundFile';
import { dialDirect, directLine, followDirect, hangUpDirect, reannounceDirect } from './directCall';
import { useUiStore } from '../stores/uiStore';
import { useVoiceStore } from '../stores/voiceStore';

/** What the user asked of the call it is starting, for its first dial only. */
interface Launch {
  /** Why the agent rang, on a call answering its `patch_call`: the voice opens with it. */
  callReason?: string;
  /** Run once, when the line first goes live (a video call turns its camera on). */
  onLive?: () => void;
}
let launch: Launch = {};
export function setLaunch(next: Launch): void {
  launch = next;
}

let agent: { callId: string; line: CallLine } | null = null;

function dialAgent(record: CallRecord): void {
  const first = launch;
  launch = {};
  const line = startAgentLine(record, first, {
    clock: nativeCallClock,
    surface: callSurface,
    quiet,
    store: () => useVoiceStore.getState(),
    chatNow: () => useVoiceStore.getState().activeSession?.chatId,
    open: (l, attempt, chatId, callReason) =>
      void openAttempt(l, record.callId, chatId, attempt, {
        ...(callReason !== undefined ? { callReason } : {}),
      }),
    close: closeAttempt,
    send: sendOn,
    sound: (name) => void playCallSound(name),
    // The dead attempt's session took its microphone and playback with it; the next starts both afresh.
    lineDown: () => undefined,
    // Loud: the strip names why, with Retry and End. The host is asked to pause the call, so it
    // closes the session it opened rather than hold it for a resume this phone will not make;
    // Retry is a resume. NO FALLBACK.
    failed: (reason) => {
      const chatId = useVoiceStore.getState().activeSession?.chatId;
      if (typeof reason === 'string') {
        console.log(`[patch-voice] call failed: ${reason}`);
        useVoiceStore.getState().setError(reason);
        useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: reason });
      } else {
        useVoiceStore.getState().setError(voiceSentence(reason, chatId));
        pushVoiceError(reason, { chatId });
      }
      callSurface.pause('button');
    },
  });
  agent = { callId: record.callId, line };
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
  dial: (record) => {
    // A media session would hold the audio the call's own voice needs.
    useReadAloud.getState().stop();
    useSoundFile.getState().stop();
    if (record.kind === 'direct') void dialDirect(record, holdCallService);
    else dialAgent(record);
  },
  hangUp: () => {
    hangUpAgent();
    hangUpDirect();
    quiet.clear();
  },
  reannounce: () => reannounceDirect(),
  follow: (record) => void followDirect(record),
};

const controller = new CallController(driver, () => mySurfaceId() ?? '');

useVoiceStore.subscribe((s, prev) => {
  if (s.calls === prev.calls) return;
  controller.update(s.calls);
  if (movedInPlace(prev.calls, s.calls, mySurfaceId() ?? null)) void playCallSound('connected');
});

// The host may have marked a direct call's line lost while this phone kept it.
usePresenceStore.subscribe((s, prev) => {
  if (s.connection === 'connected' && prev.connection !== 'connected') reannounceDirect();
});
