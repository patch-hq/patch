// This surface's audio for the calls it holds (spec/07 § A call is a record). It
// does what the shared controller tells it — dial a call, hang up — and reports
// what the line does to the call's host as commands. An agent call's line is a
// session on the host, kept by a `CallLine` (attempts, backoff, the call log); a
// direct call's is this device's own engines (`direct/directCall.ts`).

import { CallController, startAgentLine, type CallDriver } from '@patch/wire/call-controller';
import type { CallLine } from '@patch/wire/call-line';
import type { CallRecord } from '@patch/wire/call-model';
import { errorCopy, onCallOf, type VoiceFailure } from '@patch/wire';
import { pushVoiceError } from './voiceErrors.js';
import { handsFreeSpeechSettings } from '@patch/wire/smart-turn';
import { callClock } from './callClock.js';
import { callSurface, mySurfaceId, quiet } from './callSurface.js';
import { startCallVideo, stopCallVideo } from './callVideo.js';
import { playCallSound } from './callSound.js';
import { openAudioSession, type AudioSessionDeps } from './audioSession.js';
import {
  dialDirect,
  directLine,
  followDirect,
  hangUpDirect,
  reannounceDirect,
} from './direct/directCall.js';
import { openFeatureSetup } from './featureSetup.js';
import { addressWordOrNull, usePreferencesStore } from '../stores/preferencesStore.js';
import { useChatStore } from '../stores/chatStore.js';
import { usePresenceStore } from '../stores/presenceStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { useVoiceStore } from '../stores/voiceStore.js';

/** Test seam: inject the audio-session opener (defaults to the real one). */
let openImpl: typeof openAudioSession = openAudioSession;
export function __setAudioOpenerForTests(o: typeof openAudioSession | null): void {
  openImpl = o ?? openAudioSession;
}

/** What the surface asked of the call it is starting, for its first dial only. */
interface Launch {
  deps?: AudioSessionDeps;
  callReason?: string;
  video?: 'camera';
}
let launch: Launch = {};
let deps: AudioSessionDeps | undefined;
export function setLaunch(next: Launch): void {
  launch = next;
  deps = next.deps;
}

interface AgentLine {
  callId: string;
  line: CallLine;
  unwatch: () => void;
}
let agent: AgentLine | null = null;
/** The attempt whose session is in the store. */
let sessionAttempt = 0;

function speakerFor(chatId: string): string {
  const chat = useChatStore.getState().chats[chatId];
  return (chat?.name ?? 'AGENT').toUpperCase();
}

/**
 * The host could not speak the agent's replies. When the read-aloud voice has
 * simply not been downloaded there, that is first use: the setup window opens
 * (spec/07 § First use). When it is installed and still failed, that is a real
 * failure and is reported as one — nothing substitutes another voice.
 */
function onTtsUnavailable(failure: VoiceFailure): void {
  const chatId = useVoiceStore.getState().call?.chatId;
  const hostId = chatId !== undefined ? useChatStore.getState().chats[chatId]?.hostId : undefined;
  const host = hostId !== undefined ? usePresenceStore.getState().hosts[hostId] : undefined;
  const kokoro = host?.host?.components.find((c) => c.id === 'kokoro');
  if (kokoro?.state === 'installed') {
    pushVoiceError(failure, { chatId });
    return;
  }
  openFeatureSetup('readAloud', { hostId });
}

/** What the page can tell the line: the browser's audio devices changing goes into the log. */
function watchEnvironment(l: CallLine): () => void {
  const onDevices = (): void => l.audioStopped('output_device_changed', 'audio devices changed');
  const media = (navigator as { mediaDevices?: MediaDevices }).mediaDevices;
  media?.addEventListener?.('devicechange', onDevices);
  return () => media?.removeEventListener?.('devicechange', onDevices);
}

function dialAgent(record: CallRecord): void {
  const first = launch;
  launch = {};
  const line = startAgentLine(
    record,
    first.callReason !== undefined ? { callReason: first.callReason } : {},
    {
      clock: callClock,
      surface: callSurface,
      quiet,
      store: () => useVoiceStore.getState(),
      chatNow: () => useVoiceStore.getState().call?.chatId,
      open: (l, attempt, chatId, callReason) =>
        void openCallSession(l, attempt, record.callId, chatId, {
          ...(callReason !== undefined ? { callReason } : {}),
          ...(first.video !== undefined ? { video: first.video } : {}),
        }),
      close: (attempt) => {
        if (sessionAttempt !== attempt) return;
        const s = useVoiceStore.getState().session;
        useVoiceStore.getState().setSession(null);
        s?.end('lost');
      },
      send: (attempt, frame) => {
        const s = useVoiceStore.getState().session;
        return sessionAttempt === attempt && s !== null && s.send(frame);
      },
      sound: playCallSound,
      lineDown: () => {
        const dead = useVoiceStore.getState().session;
        useVoiceStore.getState().setSession(null);
        dead?.end('lost');
      },
      failed: (reason) => {
        // The call is over. NO FALLBACK.
        if (typeof reason === 'string')
          useUiStore.getState().pushError(errorCopy.title('callFailed'), { detail: reason });
        else if (reason.code === 'tts_unavailable') onTtsUnavailable(reason);
        else pushVoiceError(reason, { chatId: useVoiceStore.getState().call?.chatId });
        callSurface.endHeld();
      },
    },
  );
  agent = { callId: record.callId, line, unwatch: watchEnvironment(line) };
}

async function openCallSession(
  l: CallLine,
  attempt: number,
  callId: string,
  chatId: string,
  opts: { callReason?: string; video?: 'camera' },
): Promise<void> {
  const addressWord = addressWordOrNull();
  const prefs = usePreferencesStore.getState().preferences;
  const followUpSeconds = prefs.handsFreeFollowUpSeconds;
  const current = (): boolean => agent?.line === l && l.isCurrent(attempt);
  try {
    const session = await openImpl({
      chatId,
      role: 'voice-call',
      callId,
      mode: useVoiceStore.getState().call?.mode ?? 'call',
      ...(addressWord !== null ? { addressWord } : {}),
      ...(followUpSeconds > 0 ? { followUpSeconds } : {}),
      speech: handsFreeSpeechSettings(prefs),
      ...(opts.callReason !== undefined ? { callReason: opts.callReason } : {}),
      deps: deps ?? {},
      callbacks: {
        onTranscriptPartial: (t) => {
          if (!current()) return;
          quiet.heard();
          const s = useVoiceStore.getState();
          s.setCallTranscript(t);
          s.setCallLine('YOU', t);
        },
        onTranscriptFinal: (t, addressed) => {
          if (current()) quiet.heard();
          const s = useVoiceStore.getState();
          s.setCallTranscript('');
          // Heard but not sent (spec/07 § Session modes): show it greyed so the
          // user can see the mic is alive and see why nothing happened, and do
          // NOT echo it into the chat — it never became a turn.
          if (!addressed) {
            s.setCallUnaddressed(t);
            return;
          }
          l.turn('transcript');
          s.setCallUnaddressed(null);
          s.setCallLine('YOU', t);
        },
        onSessionId: (id) => l.dialled(attempt, id),
        onState: (st, sessionId) => {
          // The host's first turn state is it acknowledging the session.
          if (st !== 'connecting') l.acked(attempt, sessionId);
          if (st === 'transcribing') l.turn('speech_end');
          if (current()) useVoiceStore.getState().setCallPhase(st);
        },
        onTtsStart: () => {
          if (!current()) return;
          quiet.heard();
          const s = useVoiceStore.getState();
          const target = s.call?.chatId ?? chatId;
          s.setCallSpeaking(true);
          s.setCallLine(speakerFor(target), '');
        },
        onReplyAudio: (queuedMs) => {
          l.turn('reply_audio');
          l.replyAudio(attempt, queuedMs);
        },
        onTtsEnd: () => {
          if (!current()) return;
          quiet.heard();
          l.turn('reply_end');
          useVoiceStore.getState().setCallSpeaking(false);
        },
        onBargeIn: () => {
          // User spoke over the agent — TTS is cut host-side; reflect the
          // 'listening' state so the user never sees a hung audio session.
          if (!current()) return;
          l.replyStopped();
          const s = useVoiceStore.getState();
          s.setCallSpeaking(false);
          s.setCallLine('YOU', '');
        },
        onFollowUp: (seconds) => {
          if (!current()) return;
          useVoiceStore
            .getState()
            .setCallFollowUp(seconds > 0 ? Date.now() + seconds * 1000 : null);
        },
        onLevel: (lv) => useVoiceStore.getState().setCallLevel(lv),
        onNotice: (f) => pushVoiceError(f, { chatId }),
        onCostWarning: (w) => useVoiceStore.getState().setCostWarning(w),
        onPassedToAgent: () => playCallSound('passed-to-agent'),
        onCallSwitched: () => playCallSound('switched'),
        onHeartbeat: (frame) => l.heartbeat(attempt, frame),
        onError: (m) => l.fail(attempt, m),
        // The host went away under the call: the line is lost, not failed.
        onHostError: (f) =>
          onCallOf(f.code) === 'resumes'
            ? l.lost(attempt, 'host_unreachable', f)
            : l.fail(attempt, f),
        onClose: (reason) => {
          // The host closes a line itself when the call moved, was paused, or
          // ended: the record says which, and the controller hangs up. Any other
          // close is the line dropping, and the line decides what that means.
          if (!current()) return;
          if (reason === 'transferred' || reason === 'ended_by_agent' || reason === 'paused')
            return;
          l.lost(attempt, 'connection_closed', 'Call dropped — the audio connection closed');
        },
      },
    });
    if (!current()) {
      session.end('cancelled');
      return;
    }
    sessionAttempt = attempt;
    useVoiceStore.getState().setSession(session);
    // A video call: the call opens, then the camera (spec/07 § Video on a call). A refused camera
    // is said, and the call goes on as a voice call.
    if (opts.video !== undefined) {
      await startCallVideo(opts.video).catch((e: Error) =>
        useUiStore.getState().pushError(errorCopy.title('cameraFailed'), { detail: e }),
      );
    }
  } catch (err) {
    // A first dial that cannot open has failed; a redial tries again (the line decides).
    l.lost(attempt, 'connection_closed', (err as Error).message);
  }
}

/** Stop the agent line: its log goes to the host while the session is still open, then nothing it hears counts. */
function hangUpAgent(): void {
  const a = agent;
  agent = null;
  if (a === null) return;
  a.unwatch();
  a.line.end();
  const session = useVoiceStore.getState().session;
  useVoiceStore.getState().setSession(null);
  session?.end('ended');
}

const driver: CallDriver = {
  line: () => (agent !== null ? { callId: agent.callId } : directLine()),
  dial: (record) => (record.kind === 'direct' ? void dialDirect(record) : dialAgent(record)),
  hangUp: () => {
    hangUpAgent();
    hangUpDirect();
    quiet.clear();
    stopCallVideo();
  },
  reannounce: () => reannounceDirect(),
  follow: (record) => followDirect(record),
};

const controller = new CallController(driver, () => mySurfaceId() ?? '');

useVoiceStore.subscribe((s, prev) => {
  if (s.calls !== prev.calls) controller.update(s.calls);
});

// The host may have marked a direct call's line lost while this device kept it.
usePresenceStore.subscribe((s, prev) => {
  if (s.connection === 'connected' && prev.connection !== 'connected') reannounceDirect();
});
