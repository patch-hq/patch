// A direct call on the phone (spec/07 § Direct calls): no voice agent and no
// audio session to the host. The phone's microphone feeds the shared runtime
// (`@patch/wire/direct-call-runtime`), its words go to the chat as voice turns,
// and the chat agent's reply is read aloud here. Its engines are the phone's own
// (Android's on-device recogniser and voices, Smart Turn run natively) or the
// account's cloud ones through the chat's host — every one behind the same
// interfaces the web and desktop implement.

import { loggedOf } from '@patch/wire/rows';
import { emitAppEvent } from './appEvents';
import { devLog, traceCall } from './devLog';
import { NativeModules, Platform } from 'react-native';
import { router, type Href } from 'expo-router';
import {
  cloudSpeechEnginesFromHosts,
  directCallEngines,
  isStreamingStt,
  mergeSpeechEngines,
  resolveDirectCall,
  CLOUD_STT_ENGINES,
  CLOUD_TTS_ENGINES,
  STT_ENGINE_LABEL,
  TTS_ENGINE_LABEL,
  type CloudSttEngine,
  type CloudTtsEngine,
  type ResolvedDirectCall,
  type SpeechEngineReport,
} from '@patch/wire/direct-call';
import {
  bytesToBase64,
  cloudFluxStream,
  cloudSpeechToText,
  cloudTextToSpeech,
  feedAgentReply,
  traceAgentTools,
  replyStartSeq,
  newDirectCallMeter,
  reportDirectCallEnd,
  reportDirectCallStart,
  startDirectCall as startRuntime,
  createJitterBuffer,
  type DirectCall,
  type ReadingAt,
  type DirectCallMeter,
  type DirectCallPost,
  type DirectCallStreamPost,
  type DirectSpeechToText,
  type DirectTextToSpeech,
  type DirectTurnDetector,
  type PcmStreamPlayer,
  type DirectVad,
  type PreparedSpeech,
} from '@patch/wire/direct-call-runtime';
import { directCallTurnComplete, SMART_TURN_MODEL } from '@patch/wire/smart-turn';
import { directCallVadSettings, SILERO_VAD_LABEL, SILERO_VAD_MODEL } from '@patch/wire/silero-vad';
import { directCallFluxSettings } from '@patch/wire/flux';
import { api } from '../api/rest';
import { apiUrl } from '../config';
import { isRunning, useChatStore } from '@patch/client';
import { switchedSpeech } from '@patch/wire/call-bar';
import { callChatName } from './callStatus';
import { usePresenceStore } from '../stores/presenceStore';
import { accountKeys } from './accountKeys';
import { useSettingsStore } from '../stores/settingsStore';
import { useUiStore } from '../stores/uiStore';
import { outputsReady, useVoiceStore } from '../stores/voiceStore';
import type { CallRecord } from '@patch/wire/call-model';
import { callInTheWay, callSurface, mySurfaceId } from './callSurface';
import { callSoundsQuiet, playCallSound, syncCallSoundLoop } from './callSounds';
import { waitForCallOutputs } from './callOutputs';
import { useReadAloud } from './readAloud';
import { startMicCapture, stopMicCapture } from './voiceMic';
import { ensurePermission } from './permissionGate';
import { errorCopy } from '@patch/wire';
import { createDirectCallTrace } from '@patch/wire/direct-call-trace';

export interface PatchDirectCallModule {
  deviceEngines(): Promise<{ stt: boolean; voices: string[] }>;
  transcribe(pcmBase64: string, language: string): Promise<string>;
  speak(text: string, voice: string, id: string): Promise<void>;
  stopSpeaking(): Promise<void>;
  playPcm(pcmBase64: string, sampleRate: number): Promise<void>;
  stopPcm(): Promise<void>;
  /**
   * Play a reply piece as its audio arrives: open, append each chunk, finish
   * (resolves once everything appended has played). `stopPcm` ends it. An APK
   * built before these exist lacks them, and its pieces are played whole.
   */
  openPcmStream?(sampleRate: number): Promise<void>;
  appendPcm?(pcmBase64: string): void;
  finishPcmStream?(): Promise<void>;
  loadSmartTurn(url: string, sha256: string): Promise<void>;
  turnProbability(pcmBase64: string): Promise<number>;
  loadSileroVad(url: string, sha256: string): Promise<void>;
  vadReset(): Promise<void>;
  vadProbability(pcmBase64: string): Promise<number>;
}

/** The native module; null off Android. A missing module on Android is a broken build. */
export function directCallModule(): PatchDirectCallModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as Record<string, unknown>)['PatchDirectCall'];
  if (!mod)
    throw new Error('PatchDirectCall native module missing — this APK predates direct calls');
  return mod as PatchDirectCallModule;
}

const LANGUAGE = 'en-GB';
const ANDROID_STT_MODEL = 'on-device';
const ANDROID_TTS_MODEL = 'android-tts';
const SMART_TURN_LABEL = 'Smart Turn';

function pcmToBase64(pcm: Int16Array): string {
  return bytesToBase64(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
}

/** The engines installed on this phone. */
export async function deviceSpeechEngines(
  mod: PatchDirectCallModule | null = directCallModule(),
): Promise<SpeechEngineReport> {
  const report: SpeechEngineReport = { stt: [], tts: [] };
  if (!mod) return report;
  const d = await mod.deviceEngines();
  if (d.stt) report.stt.push({ engine: 'android', where: 'device', models: [ANDROID_STT_MODEL] });
  if (d.voices.length > 0) {
    report.tts.push({
      engine: 'android',
      where: 'device',
      models: [ANDROID_TTS_MODEL],
      voices: d.voices,
    });
  }
  return report;
}

/** Every engine this phone can run now: its own, then the account's cloud ones. */
export async function currentSpeechEngines(
  mod: PatchDirectCallModule | null = directCallModule(),
): Promise<SpeechEngineReport> {
  // No account settings yet: no cloud engine is known, and the device's own still are.
  const keys = accountKeys() ?? {};
  const hosts = Object.values(usePresenceStore.getState().hosts).flatMap((h) =>
    h.host
      ? [
          {
            hostName: h.host.hostName,
            online: h.online,
            voiceCatalog: h.host.voiceCatalog,
            ttsVoices: h.host.ttsVoices,
          },
        ]
      : [],
  );
  return mergeSpeechEngines(
    await deviceSpeechEngines(mod),
    cloudSpeechEnginesFromHosts(hosts, keys),
  );
}

/** Plays a cloud engine's PCM through the phone, one piece at a time. */
function nativePlayer(mod: PatchDirectCallModule) {
  return (pcm: Int16Array, sampleRate: number): PreparedSpeech => {
    let stopped = false;
    return {
      async play() {
        if (!stopped) await mod.playPcm(pcmToBase64(pcm), sampleRate);
      },
      stop() {
        stopped = true;
        void mod.stopPcm();
      },
    };
  };
}

/**
 * The phone's streaming player, when this build's native module has one. Chunks
 * reach the native track through the call's adaptive jitter buffer, as on web.
 */
function nativeStreamPlayer(mod: PatchDirectCallModule): PcmStreamPlayer | null {
  const { openPcmStream, appendPcm, finishPcmStream } = mod;
  if (!openPcmStream || !appendPcm || !finishPcmStream) return null;
  const buffer = createJitterBuffer({
    onDry: (ms) => console.log(`direct call: reply audio ran dry for ${ms}ms`),
    onBuffer: (ms) => console.log(`direct call: reply buffer now ${ms}ms`),
  });
  const now = (): number => performance.now() / 1000;
  return {
    open(sampleRate) {
      const piece = buffer.piece<Int16Array>();
      let stopped = false;
      let opened = false;
      // Native calls go one after another: open, then each chunk, then finish.
      let queue: Promise<void> = openPcmStream.call(mod, sampleRate).then(() => {
        opened = true;
      });
      // A failure is raised by `finish`; this only keeps an unfinished stream from warning.
      queue.catch(() => undefined);
      const then = (f: () => void | Promise<void>): Promise<void> =>
        (queue = queue.then(() => (stopped ? undefined : f())));
      return {
        write(pcm) {
          if (stopped || pcm.length === 0) return;
          for (const chunk of piece.push(pcm, pcm.length / sampleRate, now())) {
            const b64 = pcmToBase64(chunk);
            void then(() => appendPcm.call(mod, b64)).catch(() => undefined);
          }
        },
        finish: () => {
          for (const chunk of piece.finish(now())) {
            const b64 = pcmToBase64(chunk);
            void then(() => appendPcm.call(mod, b64)).catch(() => undefined);
          }
          return then(() => finishPcmStream.call(mod));
        },
        stop() {
          if (stopped) return;
          stopped = true;
          if (opened) void mod.stopPcm();
          // Still opening: the track appears when it resolves, and is stopped then.
          else
            void queue.then(
              () => mod.stopPcm(),
              () => undefined,
            );
        },
      };
    },
  };
}

interface BuildContext {
  chatId: string;
  post: DirectCallPost;
  /** The streamed POST the reply's audio arrives on. */
  stream?: DirectCallStreamPost;
  mod: PatchDirectCallModule;
  /** What the call's cloud engines were sent, for its cost. */
  meter: DirectCallMeter;
}

function buildSpeechToText(call: ResolvedDirectCall, ctx: BuildContext): DirectSpeechToText {
  const { engine, model } = call.stt;
  if (isStreamingStt(engine)) {
    throw new Error(`${STT_ENGINE_LABEL[engine]} hears the whole call and reads no clips`);
  }
  if ((CLOUD_STT_ENGINES as readonly string[]).includes(engine)) {
    return cloudSpeechToText({
      post: ctx.post,
      chatId: ctx.chatId,
      engine: engine as CloudSttEngine,
      model,
      meter: ctx.meter,
    });
  }
  if (engine === 'android') {
    return {
      label: STT_ENGINE_LABEL.android,
      transcribe: (pcm) => ctx.mod.transcribe(pcmToBase64(pcm), LANGUAGE),
    };
  }
  throw new Error(`${STT_ENGINE_LABEL[engine]} does not run on this phone`);
}

let speechId = 0;

function streamingTts(ctx: BuildContext) {
  const player = ctx.stream ? nativeStreamPlayer(ctx.mod) : null;
  return ctx.stream && player
    ? { stream: { post: ctx.stream, player } }
    : { play: nativePlayer(ctx.mod) };
}

export function buildTextToSpeech(call: ResolvedDirectCall, ctx: BuildContext): DirectTextToSpeech {
  const { engine, model, voice, sound } = call.tts;
  if ((CLOUD_TTS_ENGINES as readonly string[]).includes(engine)) {
    return cloudTextToSpeech({
      post: ctx.post,
      chatId: ctx.chatId,
      engine: engine as CloudTtsEngine,
      model,
      voice: voice!,
      sound,
      meter: ctx.meter,
      // Chosen by what this build can do, not by what went wrong: an APK whose
      // native module cannot play a stream plays each piece whole.
      ...streamingTts(ctx),
    });
  }
  if (engine === 'android') {
    return {
      label: TTS_ENGINE_LABEL.android,
      // Android speaks the text itself, so a piece is ready at once.
      async prepare(text) {
        let stopped = false;
        return {
          async play() {
            if (!stopped) await ctx.mod.speak(text, voice!, `direct-${++speechId}`);
          },
          stop() {
            stopped = true;
            void ctx.mod.stopSpeaking();
          },
        };
      },
    };
  }
  throw new Error(`${TTS_ENGINE_LABEL[engine]} does not run on this phone`);
}

/** Smart Turn on the phone, from the model the Patch server serves with the app. */
function nativeTurnDetector(mod: PatchDirectCallModule): DirectTurnDetector {
  const loaded = mod.loadSmartTurn(apiUrl(SMART_TURN_MODEL.apiPath), SMART_TURN_MODEL.sha256);
  loaded.catch(() => undefined);
  return {
    label: SMART_TURN_LABEL,
    async probability(pcm) {
      await loaded;
      return mod.turnProbability(pcmToBase64(pcm));
    },
  };
}

/** Silero VAD on the phone, from the model the Patch server serves with the app. Direct calls and dictation share it. */
export function nativeVad(mod: PatchDirectCallModule): DirectVad {
  const loaded = mod.loadSileroVad(apiUrl(SILERO_VAD_MODEL.apiPath), SILERO_VAD_MODEL.sha256);
  loaded.catch(() => undefined);
  return {
    label: SILERO_VAD_LABEL,
    async probability(window) {
      await loaded;
      return mod.vadProbability(pcmToBase64(window));
    },
    reset() {
      void loaded.then(
        () => mod.vadReset(),
        () => undefined,
      );
    },
  };
}

// ---- the call ----

interface DirectCallDeps {
  mod?: PatchDirectCallModule;
  post?: DirectCallPost;
  stream?: DirectCallStreamPost;
  mic?: {
    start(onFrame: (pcm: Int16Array) => void, onError: (m: string) => void): Promise<void>;
    stop(): Promise<void>;
  };
  /** Open Settings → Voice calls when this phone has a step still to pick (tests stub it). */
  openSetup?: () => void;
  /** Ask for the microphone (tests stub it). */
  micPermission?: () => Promise<boolean>;
  /** The call is being placed: register it with Android now (callService.ts; it cannot be imported here). */
  onPlaced?: (chatId: string) => void;
}

interface Spec {
  callId: string;
  chatId: string;
  resolved: ResolvedDirectCall;
  startedAt: number;
  /** The line could not be carried on, so the call does not count as completed. */
  failed?: boolean;
  /** What its cloud engines were sent, across pauses, for its cost (spec/07 § Call cost). */
  meter: DirectCallMeter;
  /**
   * Where reading carries on from: the record's, when the call moved here from
   * another device, then this phone's own as it reads, so a redial picks up there.
   */
  readFrom?: ReadingAt;
  /** The call just moved to another chat: once its line is up it says so aloud (spec/07 § Switching a call's chat). */
  announceSwitch?: boolean;
}

let call: Spec | null = null;
/** The call this phone's line is for, from the moment it was told to dial. */
let line: { callId: string } | null = null;
/** The audio hold the line was dialled with, so a switch to another chat reopens it the same way. */
let hold: HoldAudio | null = null;
/** The open line: its engines and the microphone. */
let active: { runtime: DirectCall; unsubscribe: () => void } | null = null;
/** The test seams of the call being started, kept for its dial, its resume and its hang-up. */
let deps: DirectCallDeps = {};

/**
 * The agent's state and reply, from this phone's view of the chat. The reply is
 * read as it streams in, a sentence at a time; tool calls are never read.
 */
function followChat(chatId: string, runtime: DirectCall, readFrom?: ReadingAt): () => void {
  useChatStore.getState().show(chatId);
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

/**
 * Ask for a direct call on `chatId` from this phone. A phone with no speech
 * engine, or a setup it cannot run, is refused with the reason and nothing
 * starts (spec/07 § Direct calls); otherwise the host's record of the call comes
 * back and this phone is told to open its line.
 */
export async function startDirectCall(chatId: string, d: DirectCallDeps = {}): Promise<void> {
  if (callInTheWay()) return;
  const prefs = useSettingsStore.getState().data?.preferences;
  if (!prefs) {
    useUiStore.getState().pushError(errorCopy.title('settingsNotLoadedYet'));
    return;
  }
  const resolved = await resolveEngines(d);
  if (resolved === null) return;
  const store = useVoiceStore.getState();
  deps = d;
  store.setCallMode('call');
  store.setCallPlacing(true);
  d.onPlaced?.(chatId);
  store.setCallCost({ usd: 0, estimate: false });
  store.setCallDirect({
    engines: directCallEngines(resolved),
    status: { line: 'listening', workingSince: null, failure: null, pending: 0 },
  });
  callSurface.request({ op: 'start', chatId, kind: 'direct' });
}

/** The engines this phone's setup resolves to, or null when it cannot run and the reason has been said. */
async function resolveEngines(d: DirectCallDeps): Promise<ResolvedDirectCall | null> {
  const prefs = useSettingsStore.getState().data!.preferences;
  let report: SpeechEngineReport;
  try {
    report = await currentSpeechEngines(d.mod ?? directCallModule());
  } catch (e) {
    void playCallSound('failed');
    useUiStore.getState().pushError(errorCopy.title('callNotStarted'), { detail: e as Error });
    return null;
  }
  const resolved = resolveDirectCall(report, prefs.directCall, prefs.voiceTones);
  if (resolved.ok) return resolved.call;
  // Nothing starts, and the reason is said where the user is, with the way
  // to the setting as an action (spec/07 § Direct calls).
  void playCallSound('failed');
  if (resolved.settings) {
    useUiStore.getState().pushInvitation(
      'Can’t call direct',
      {
        label: 'Voice settings',
        run: d.openSetup ?? (() => router.push('/settings/voice' as Href)),
      },
      resolved.reason,
    );
    return null;
  }
  useUiStore.getState().pushError(errorCopy.title('cantCallDirect'), { detail: resolved.reason });
  return null;
}

function speechSettings(prefs: Parameters<typeof directCallVadSettings>[0]) {
  const { threshold, ...rest } = directCallVadSettings(prefs);
  return { vadThreshold: threshold, ...rest };
}

// What the line heard, dropped and timed, batched to the chat's host log so a call can be read afterwards.
const trace = createDirectCallTrace(() => deps.post ?? api.voiceDirect);

function recordTiming(chatId: string, callId: string, line: string): void {
  console.log(`[patch-voice] timing: ${line}`);
  trace.record(chatId, callId, line);
}

/**
 * Say a call problem after the error tone, in the phone's own voice: it needs
 * no network and no engine that may be the one that failed.
 */
function sayProblem(
  mod: PatchDirectCallModule,
  resolved: ResolvedDirectCall,
): (said: string) => void {
  const voice = async (): Promise<string | undefined> => {
    if (resolved.tts.engine === 'android') return resolved.tts.voice;
    const { voices } = await mod.deviceEngines();
    return voices.find((v) => v.toLowerCase().startsWith('en-gb')) ?? voices[0];
  };
  return (said) => {
    devLog('call', 'problem', { said }, 'warn');
    void playCallSound('failed');
    void (async () => {
      const v = await voice();
      if (v === undefined) throw new Error('this phone has no voice to say it in');
      await callSoundsQuiet();
      await mod.speak(said, v, `problem-${++speechId}`);
    })().catch((e: Error) => devLog('call', 'problem not said', { message: e.message }, 'error'));
  };
}

async function openLine(spec: Spec, holdAudio: HoldAudio): Promise<void> {
  const { chatId, resolved } = spec;
  // The call service promotes itself to a microphone foreground service, and
  // Android kills the whole app when that happens without the permission. A call
  // that can resume at launch reaches here before anything else has asked.
  if (!(await (deps.micPermission ?? (() => ensurePermission('microphone')))())) {
    failLine('micFailed', 'Patch has no permission to use the microphone.');
    return;
  }
  const prefs = useSettingsStore.getState().data!.preferences;
  let runtime: DirectCall;
  try {
    const mod = deps.mod ?? directCallModule();
    if (!mod) throw new Error('direct calls run on Android');
    const ctx = {
      chatId,
      post: deps.post ?? api.voiceDirect,
      stream: deps.stream ?? api.voiceDirectStream,
      mod,
      meter: spec.meter,
    };
    runtime = startRuntime(
      // Flux hears the whole call and ends each turn itself: the phone loads no VAD or Smart Turn for it.
      isStreamingStt(resolved.stt.engine)
        ? {
            flux: cloudFluxStream({
              post: ctx.post,
              stream: ctx.stream,
              chatId,
              params: { model: resolved.stt.model, ...directCallFluxSettings(prefs) },
              meter: spec.meter,
            }),
            tts: buildTextToSpeech(resolved, ctx),
          }
        : {
            stt: buildSpeechToText(resolved, ctx),
            tts: buildTextToSpeech(resolved, ctx),
            turn: nativeTurnDetector(mod),
            vad: nativeVad(mod),
          },
      {
        sendTurn: async (text) => {
          await ctx.post('/api/voice/direct/turn', { chatId, text });
        },
        turnComplete: directCallTurnComplete(prefs),
        onTiming: (t) => recordTiming(chatId, spec.callId, t),
        onWorkingSound: (on) => syncCallSoundLoop('agent-working', on),
        ...(spec.readFrom !== undefined ? { readFrom: spec.readFrom } : {}),
        onReading: (at) => reportReading(spec, at),
        onProblem: sayProblem(mod, resolved),
        ...speechSettings(prefs),
      },
      (status) => useVoiceStore.getState().setDirectStatus(status),
    );
  } catch (e) {
    failLine('callNotStarted', (e as Error).message);
    return;
  }
  runtime.setMuted(useVoiceStore.getState().callMuted);
  const mine = { runtime, unsubscribe: followChat(chatId, runtime, spec.readFrom) };
  active = mine;
  const mic = deps.mic ?? {
    start: (onFrame: (pcm: Int16Array) => void, onError: (m: string) => void) =>
      startMicCapture(onFrame, onError, undefined, { inCall: true }),
    stop: stopMicCapture,
  };
  try {
    await holdAudio(chatId);
    // The microphone opens on the output the call will keep, so ready means
    // heard (spec/07 § Call sounds): wait for Android to say where that is.
    if (!outputsReady(useVoiceStore.getState().callOutputs)) await waitForCallOutputs();
    if (active !== mine) return;
    await mic.start(
      (pcm) => mine.runtime.pushPcm(pcm),
      (message) => {
        if (active === mine) failLine('micFailed', message);
      },
    );
    if (active !== mine) return;
  } catch (e) {
    failLine('micFailed', (e as Error).message);
    return;
  }
  devLog('call', 'listening', { output: useVoiceStore.getState().callOutputs?.current });
  useVoiceStore.getState().setCallPhase('listening');
  useVoiceStore.getState().clearCallSwitchedTo();
  void playCallSound('connected');
  if (spec.announceSwitch === true) {
    delete spec.announceSwitch;
    mine.runtime.announce(
      switchedSpeech(callChatName(chatId, useChatStore.getState().chats[chatId])),
    );
  }
}

/** Close the line: stop listening and reading, and release the microphone. */
async function closeLine(): Promise<void> {
  const l = active;
  if (!l) return;
  active = null;
  devLog('call', 'line closed');
  traceCall(null, null);
  l.unsubscribe();
  l.runtime.end();
  trace.flush();
  await (deps.mic?.stop ?? stopMicCapture)().catch(() => undefined);
}

/** The call could not be carried on here: said, and ended. */
function failLine(title: Parameters<typeof errorCopy.title>[0], detail: string): void {
  devLog('call', 'line failed', { title, detail }, 'error');
  emitAppEvent({
    type: 'call.failed',
    stage: title === 'micFailed' ? 'microphone' : 'connect',
    detail,
  });
  if (call) {
    call.failed = true;
    useVoiceStore.getState().setCallProblem({ chatId: call.chatId, detail });
  }
  void playCallSound('failed');
  useUiStore.getState().pushError(errorCopy.title(title), { detail });
  callSurface.endHeld();
}

/** The call this phone's line is for, and the chat it is on. */
export function directLine(): { callId: string; chatId?: string } | null {
  if (line === null) return null;
  return call?.callId === line.callId ? { callId: line.callId, chatId: call.chatId } : line;
}

/**
 * The call was switched to another chat (spec/07 § Switching a call's chat): the
 * line carries on there, as if that chat had been opened. The same call, its
 * meter and its record; the words go to the new chat and its replies are read.
 */
export async function followDirect(record: CallRecord): Promise<void> {
  const spec = call;
  if (spec === null || spec.callId !== record.callId || spec.chatId === record.chatId) return;
  spec.chatId = record.chatId;
  delete spec.readFrom;
  spec.announceSwitch = true;
  await closeLine();
  if (line?.callId === record.callId && hold !== null) await openLine(spec, hold);
}

export function setDirectCallMuted(muted: boolean): void {
  active?.runtime.setMuted(muted);
}

type HoldAudio = (chatId: string) => Promise<void>;

/** Open this phone's line for the call: a new one, a resume after a pause, or a redial after the host restarted. */
export async function dialDirect(record: CallRecord, holdAudio: HoldAudio): Promise<void> {
  line = { callId: record.callId };
  hold = holdAudio;
  const resolved = await resolveEngines(deps);
  if (line?.callId !== record.callId) return;
  if (resolved === null) {
    callSurface.endHeld();
    return;
  }
  // A reply the phone is already reading aloud is cut: the call reads from here on, and the
  // clip's media session would hold the audio the call's own voice needs.
  useReadAloud.getState().stop();
  const spec: Spec =
    call?.callId === record.callId
      ? call
      : {
          callId: record.callId,
          chatId: record.chatId,
          resolved,
          startedAt: Date.now(),
          meter: newDirectCallMeter((cost) => useVoiceStore.getState().setCallCost(cost)),
          ...(record.readFrom !== undefined ? { readFrom: record.readFrom } : {}),
        };
  call = spec;
  traceCall(spec.chatId, spec.callId);
  const engines = directCallEngines(spec.resolved);
  devLog('call', 'dial', { engines });
  emitAppEvent({ type: 'call.started', engines: [engines.hearing, engines.voice] });
  await announce(spec);
  // Hung up while the host was being told.
  if (line?.callId === record.callId) await openLine(spec, holdAudio);
}

/** Tell the call's host where reading would carry on, so a move to another device picks up there. */
function reportReading(spec: Spec, at: ReadingAt): void {
  spec.readFrom = at;
  const post = deps.post ?? api.voiceDirect;
  post('/api/voice/direct/reading', { chatId: spec.chatId, callId: spec.callId, ...at }).catch(
    (e: Error) => console.error('call reading:', e.message),
  );
}

/** Tell the call's host this phone is running its line, so the call is live there. */
function announce(spec: Spec): Promise<void> {
  return reportDirectCallStart({
    post: deps.post ?? api.voiceDirect,
    chatId: spec.chatId,
    callId: spec.callId,
  }).catch((e: Error) => console.error('call record:', e.message));
}

/** The server link is back: the host may have marked the line lost while this phone kept it. */
export function reannounceDirect(): void {
  if (active !== null && call !== null) void announce(call);
}

/**
 * Close the line. The call goes on if the record says it does (a pause); once it
 * is over or held elsewhere, the host is told it ended, with what its cloud
 * engines were sent, so it costs the call and leaves its line in the chat
 * (spec/07 § Call cost).
 */
export function hangUpDirect(): void {
  void closeLine();
  line = null;
  if (call === null) return;
  const held = useVoiceStore.getState().calls.calls[call.callId]?.surfaceId === mySurfaceId();
  if (held) return;
  const ended = call;
  call = null;
  if (!ended.failed)
    emitAppEvent({ type: 'call.completed', lengthMs: Date.now() - ended.startedAt });
  reportDirectCallEnd({
    post: deps.post ?? api.voiceDirect,
    chatId: ended.chatId,
    callId: ended.callId,
    startedAt: ended.startedAt,
    call: ended.resolved,
    meter: ended.meter,
  }).catch((e: Error) => console.error('call record:', e.message));
}
