// A direct call on web and desktop (spec/07 § Direct calls): no voice agent and
// no audio session to the host. This device's microphone feeds the shared
// runtime (`@patch/wire/direct-call-runtime`), its words go to the chat as the
// user's voice turns, and the chat agent's reply is read aloud here. The call is
// a record on the host like any other (spec/07 § A call is a record): this is the
// device's audio for it, dialled and hung up as the record says.

import {
  directCallEngines,
  isStreamingStt,
  resolveDirectCall,
  type ResolvedDirectCall,
} from '@patch/wire/direct-call';
import {
  feedAgentReply,
  traceAgentTools,
  replyStartSeq,
  cloudFluxStream,
  newDirectCallMeter,
  reportDirectCallEnd,
  reportDirectCallStart,
  startDirectCall as startRuntime,
  type DirectCall,
  type ReadingAt,
  type DirectCallMeter,
  type DirectCallPost,
  type DirectCallStreamPost,
  type DirectTurnDetector,
  type DirectVad,
} from '@patch/wire/direct-call-runtime';
import { directCallVadSettings, SILERO_VAD_LABEL } from '@patch/wire/silero-vad';
import { directCallFluxSettings } from '@patch/wire/flux';
import { directCallTurnComplete } from '@patch/wire/smart-turn';
import type { CallRecord } from '@patch/wire/call-model';
import { api } from '../../api/rest.js';
import { callSurface, mySurfaceId } from '../callSurface.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { useVoiceStore } from '../../stores/voiceStore.js';
import { isRunning } from '../../stores/types.js';
import { getDesktopBridge } from '../desktopBridge.js';
import { openRef } from '../open.js';
import { startRecording, type VoiceRecording } from '../voiceRecorder.js';
import { buildSpeechToText, buildTextToSpeech, currentSpeechEngines } from './engines.js';
import { createPcmPlayer, type PcmPlayer } from './pcmPlayer.js';
import { loadSmartTurn, SMART_TURN_LABEL } from './smartTurn.js';
import { loadSileroVad } from './sileroVad.js';
import { playCallSound, syncCallSoundLoop } from '../callSound.js';
import { useReadAloud } from '../readAloud.js';
import { errorCopy } from '@patch/wire';
import { loggedOf } from '@patch/wire/rows';
import { switchedSpeech } from '@patch/wire/call-bar';
import { callChatName } from '../chatTitle.js';
import { logCall, followCallLog } from '../callLog.js';
import { createDirectCallTrace } from '@patch/wire/direct-call-trace';

export interface DirectCallDeps {
  recorder?: () => Promise<VoiceRecording>;
  player?: () => PcmPlayer;
  turn?: () => Promise<DirectTurnDetector>;
  vad?: () => Promise<DirectVad>;
  post?: DirectCallPost;
  stream?: DirectCallStreamPost;
}

interface Active {
  chatId: string;
  runtime: DirectCall;
  recording: VoiceRecording | null;
  player: PcmPlayer;
  unsubscribe: () => void;
  stopTrace: () => void;
}

let active: Active | null = null;
/** The call whose line this device has been told to open, from that moment until it is hung up. */
let line: { callId: string } | null = null;
let deps: DirectCallDeps = {};

/**
 * The agent's state and reply, from this surface's own view of the chat. The
 * reply is read as it streams in: every assistant message after the call began,
 * a sentence at a time; tool calls are other entries and are never read.
 */
function followChat(chatId: string, runtime: DirectCall, readFrom?: ReadingAt): () => void {
  const start = useChatStore.getState();
  const from = replyStartSeq(
    loggedOf(start.timelines[chatId] ?? []),
    isRunning(start.chats[chatId]),
  );
  // Carrying on from another device (or an earlier line): from where it was reading.
  const baseline = readFrom !== undefined ? Math.min(from, readFrom.seq - 1) : from;
  const tools = new Set<string>();
  const check = (): void => {
    const s = useChatStore.getState();
    const row = s.chats[chatId];
    const running = isRunning(row);
    runtime.setAgentWorking(running, running ? row?.chatStatus?.since : undefined);
    const logged = loggedOf(s.timelines[chatId] ?? []);
    feedAgentReply(runtime, logged, baseline);
    traceAgentTools(
      runtime,
      logged.filter((e) => e.seq > baseline),
      tools,
    );
  };
  check();
  return useChatStore.subscribe(check);
}

/** The engines this device would use, or why it can use none. */
async function resolveEngines(): Promise<ReturnType<typeof resolveDirectCall>> {
  const prefs = usePreferencesStore.getState().preferences;
  return resolveDirectCall(await currentSpeechEngines(), prefs.directCall, prefs.voiceTones);
}

/**
 * Nothing starts, and the reason is said where the user is. Navigating away
 * would clear the toast with the route change, leaving a Settings page and no
 * explanation, so a choice to make in Settings is an action on it. It is an
 * error, not a notice: it stays until dismissed, so the reason is there to be read.
 */
function reportRefusal(resolved: { reason: string; settings?: boolean }): void {
  playCallSound('failed');
  useUiStore.getState().pushError(errorCopy.title('cantCallDirect'), {
    detail: resolved.reason,
    ...(resolved.settings
      ? {
          action: {
            label: 'Voice settings',
            run: () => openRef({ kind: 'settings', page: 'voice' }),
          },
        }
      : {}),
  });
}

/**
 * Ask for a direct call on `chatId` from this device. A device with no speech
 * engine, or a setup it cannot run, is refused with the reason and nothing
 * starts (spec/07 § Direct calls); otherwise the host's record of the call comes
 * back and this device is told to open its line.
 */
export async function startDirectCall(chatId: string, d: DirectCallDeps = {}): Promise<void> {
  const voice = useVoiceStore.getState();
  if (voice.call) return; // a call stays on the chat it was started on
  const resolved = await resolveEngines();
  if (!resolved.ok) {
    reportRefusal(resolved);
    return;
  }
  voice.endNote();
  deps = d;
  voice.setIntent({ mode: 'call', direct: { engines: directCallEngines(resolved.call) } });
  callSurface.request({ op: 'start', chatId, kind: 'direct' });
}

/** The call as started: its chat, engines and test seams, kept for a resume. */
interface DirectCallSpec {
  callId: string;
  chatId: string;
  resolved: ResolvedDirectCall;
  startedAt: number;
  /** What its cloud engines were sent, across pauses, for its cost (spec/07 § Call cost). */
  meter: DirectCallMeter;
  /**
   * Where reading carries on from: the record's, when the call moved here from
   * another device, then this device's own as it reads, so a redial picks up there.
   */
  readFrom?: ReadingAt;
  /** The call just moved to another chat: once its line is up it says so aloud (spec/07 § Switching a call's chat). */
  announceSwitch?: boolean;
}
let call: DirectCallSpec | null = null;

/** Tell the call's host where reading would carry on, so a move to another device picks up there. */
function reportReading(spec: DirectCallSpec, at: ReadingAt): void {
  spec.readFrom = at;
  const post = deps.post ?? api.voiceDirect;
  post('/api/voice/direct/reading', { chatId: spec.chatId, callId: spec.callId, ...at }).catch(
    (e: Error) => console.error('call reading:', e.message),
  );
}

const trace = createDirectCallTrace(() => deps.post ?? api.voiceDirect);

/** A line of the call's trace: in the console and desktop log, and in the chat's host log under the call's id. */
function logTrace(line: string): void {
  logCall(`timing ${line}`);
}

/** The call could not be carried on here: said, and ended. */
function failLine(title: Parameters<typeof errorCopy.title>[0], detail: string): void {
  playCallSound('failed');
  useUiStore.getState().pushError(errorCopy.title(title), { detail });
  callSurface.endHeld();
}

/** Open the line: the microphone, the engines and the chat, for a new or resumed call. */
async function openLine(spec: DirectCallSpec): Promise<void> {
  const { chatId, resolved } = spec;
  const prefs = usePreferencesStore.getState().preferences;
  const player = deps.player
    ? deps.player()
    : createPcmPlayer(window.AudioContext, {
        onDry: (gapMs) => logTrace(`reply audio ran dry for ${gapMs}ms`),
        onBuffer: (ms) => logTrace(`reply buffer now ${ms}ms`),
      });
  const ctx = {
    chatId,
    post: deps.post ?? api.voiceDirect,
    stream: deps.stream ?? api.voiceDirectStream,
    meter: spec.meter,
    player,
    bridge: getDesktopBridge(),
  };
  // Flux hears the whole call and ends each turn itself: no detector or VAD is loaded for it.
  const streaming = isStreamingStt(resolved.stt.engine);
  const detectors = streaming ? null : speechDetectors();
  function speechDetectors(): { turn: DirectTurnDetector; vad: DirectVad } {
    // The detector loads in the background; until it has, a pause is checked
    // against the load itself, so a model that will not load is reported naming
    // Smart Turn and the long pause ends the utterance instead.
    const turnLoad = (deps.turn ?? loadSmartTurn)();
    turnLoad.catch(() => undefined);
    const turn: DirectTurnDetector = {
      label: SMART_TURN_LABEL,
      probability: async (pcm) => (await turnLoad).probability(pcm),
    };
    // Silero VAD decides what is speech, so until it has loaded every window waits
    // on the load itself: a model that will not load is reported naming Silero VAD
    // and nothing else decides what was said.
    const vadLoad = (deps.vad ?? loadSileroVad)();
    vadLoad.catch(() => undefined);
    const vad: DirectVad = {
      label: SILERO_VAD_LABEL,
      probability: async (window) => (await vadLoad).probability(window),
      reset: () =>
        void vadLoad.then(
          (v) => v.reset(),
          () => undefined,
        ),
    };
    return { turn, vad };
  }
  const speech = directCallVadSettings(prefs);
  let runtime: DirectCall;
  try {
    runtime = startRuntime(
      detectors
        ? {
            stt: buildSpeechToText(resolved, ctx),
            tts: buildTextToSpeech(resolved, ctx),
            ...detectors,
          }
        : {
            flux: cloudFluxStream({
              post: ctx.post,
              stream: ctx.stream,
              chatId,
              params: { model: resolved.stt.model, ...directCallFluxSettings(prefs) },
              meter: spec.meter,
            }),
            tts: buildTextToSpeech(resolved, ctx),
          },
      {
        sendTurn: async (text) => {
          await ctx.post('/api/voice/direct/turn', { chatId, text });
        },
        turnComplete: directCallTurnComplete(prefs),
        onTiming: (line) => logTrace(line),
        onWorkingSound: (on) => syncCallSoundLoop('agent-working', on),
        ...(spec.readFrom !== undefined ? { readFrom: spec.readFrom } : {}),
        onReading: (at) => reportReading(spec, at),
        vadThreshold: speech.threshold,
        minSpeechMs: speech.minSpeechMs,
        interruptMinSpeechMs: speech.interruptMinSpeechMs,
        turnEndQuietMs: speech.turnEndQuietMs,
        pauseMs: speech.pauseMs,
        endBand: speech.endBand,
      },
      (status) => useVoiceStore.getState().setDirectStatus(status),
    );
  } catch (e) {
    player.close();
    failLine('callNotStarted', (e as Error).message);
    return;
  }
  runtime.setMuted(useVoiceStore.getState().call?.muted === true);
  const a: Active = {
    chatId,
    runtime,
    recording: null,
    player,
    unsubscribe: followChat(chatId, runtime, spec.readFrom),
    stopTrace: followCallLog((detail) => trace.record(chatId, spec.callId, detail)),
  };
  active = a;
  try {
    const rec = await (deps.recorder ?? (() => startRecording({ keepClip: false })))();
    if (active !== a) {
      rec.cancel();
      return;
    }
    a.recording = rec;
    // The call is ready when the microphone delivers its first audio (spec/07 §
    // Call sounds), silence included: then the connecting sound stops and the
    // connected sound plays.
    let first = true;
    rec.onPcm((pcm) => {
      if (first) {
        first = false;
        if (active === a) {
          useVoiceStore.getState().setCallPhase('listening');
          useVoiceStore.getState().clearSwitchedTo();
          playCallSound('connected');
          if (spec.announceSwitch === true) {
            delete spec.announceSwitch;
            a.runtime.announce(
              switchedSpeech(
                callChatName(chatId, useChatStore.getState().chats[chatId]?.name ?? null),
              ),
            );
          }
        }
      }
      a.runtime.pushPcm(pcm);
    });
    rec.onLevel((level) => useVoiceStore.getState().setCallLevel(level));
  } catch (e) {
    failLine('micFailed', (e as Error).message);
  }
}

/** Close the line: stop listening and reading, and release the microphone. */
function closeLine(): void {
  const a = active;
  if (!a) return;
  active = null;
  a.unsubscribe();
  a.stopTrace();
  a.runtime.end();
  a.recording?.cancel();
  a.player.close();
  trace.flush();
}

/** The call this device's line is for, from the moment it was told to dial, and the chat it is on. */
export function directLine(): { callId: string; chatId?: string } | null {
  if (line === null) return null;
  return call?.callId === line.callId ? { callId: line.callId, chatId: call.chatId } : line;
}

/**
 * The call was switched to another chat (spec/07 § Switching a call's chat): the
 * line carries on there, as if that chat had been opened. The same call, its
 * meter and its record; the words go to the new chat and its replies are read.
 */
export function followDirect(record: CallRecord): void {
  const spec = call;
  if (spec === null || spec.callId !== record.callId || spec.chatId === record.chatId) return;
  spec.chatId = record.chatId;
  delete spec.readFrom;
  spec.announceSwitch = true;
  closeLine();
  if (line?.callId === record.callId) void openLine(spec);
}

export function setDirectCallMuted(muted: boolean): void {
  active?.runtime.setMuted(muted);
}

/** Open this device's line for the call: a new one, a resume after a pause, or a redial after the host restarted. */
export async function dialDirect(record: CallRecord): Promise<void> {
  line = { callId: record.callId };
  const resolved = await resolveEngines();
  if (line?.callId !== record.callId) return;
  if (!resolved.ok) {
    reportRefusal(resolved);
    callSurface.endHeld();
    return;
  }
  // A reply already being read aloud is cut: the call reads from here on.
  if (useReadAloud.getState().speaking !== null) useReadAloud.getState().stop();
  const spec: DirectCallSpec =
    call?.callId === record.callId
      ? call
      : {
          callId: record.callId,
          chatId: record.chatId,
          resolved: resolved.call,
          startedAt: Date.now(),
          meter: newDirectCallMeter((cost) => useVoiceStore.getState().setCallCost(cost)),
          ...(record.readFrom !== undefined ? { readFrom: record.readFrom } : {}),
        };
  call = spec;
  await announce(spec);
  // Hung up while the host was being told.
  if (line?.callId === record.callId) await openLine(spec);
}

/** Tell the call's host this device is running its line, so the call is live there. */
function announce(spec: DirectCallSpec): Promise<void> {
  return reportDirectCallStart({
    post: deps.post ?? api.voiceDirect,
    chatId: spec.chatId,
    callId: spec.callId,
  }).catch((e: Error) => console.error('call record:', e.message));
}

/** The server link is back: the host may have marked the line lost while this device kept it. */
export function reannounceDirect(): void {
  if (active !== null && call !== null) void announce(call);
}

/**
 * Close the line: stop listening and reading, and release the microphone. The
 * call goes on if the record says it does (a pause); once it is over or held
 * elsewhere, the host is told it ended, with what its cloud engines were sent, so
 * it costs the call and leaves its line in the chat.
 */
export function hangUpDirect(): void {
  closeLine();
  line = null;
  if (call === null) return;
  const held = useVoiceStore.getState().calls.calls[call.callId]?.surfaceId === mySurfaceId();
  if (held) return;
  const ended = call;
  call = null;
  reportDirectCallEnd({
    post: deps.post ?? api.voiceDirect,
    chatId: ended.chatId,
    callId: ended.callId,
    startedAt: ended.startedAt,
    call: ended.resolved,
    meter: ended.meter,
  }).catch((e: Error) => console.error('call record:', e.message));
}
