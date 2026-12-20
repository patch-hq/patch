// This surface's speech engines for a direct call (spec/07 § Direct calls;
// spec/05 § Speech engines). On-device engines are the desktop app's own —
// Parakeet and Kokoro, once downloaded; a browser has none. Cloud engines are
// the account's, from the keys its hosts hold, and run on the chat's host.
// Every engine is built behind the same interfaces the shared runtime drives.

import {
  CLOUD_STT_ENGINES,
  CLOUD_TTS_ENGINES,
  cloudSpeechEnginesFromHosts,
  isStreamingStt,
  mergeSpeechEngines,
  STT_ENGINE_LABEL,
  TTS_ENGINE_LABEL,
  type CloudSttEngine,
  type CloudTtsEngine,
  type ResolvedDirectCall,
  type SpeechEngineReport,
} from '@patch/wire/direct-call';
import {
  cloudSpeechToText,
  cloudTextToSpeech,
  type DirectCallMeter,
  type DirectCallPost,
  type DirectCallStreamPost,
  type DirectSpeechToText,
  type DirectTextToSpeech,
} from '@patch/wire/direct-call-runtime';
import { getDesktopBridge, type PatchDesktopBridge as DesktopBridge } from '../desktopBridge.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { accountKeys } from '../accountKeys.js';
import type { PcmPlayer } from './pcmPlayer.js';

export const PARAKEET_MODEL = 'parakeet-tdt-0.6b-v3';

/** The engines installed on this device. A browser reports none. */
export async function deviceSpeechEngines(
  bridge: DesktopBridge | undefined = getDesktopBridge(),
): Promise<SpeechEngineReport> {
  const report: SpeechEngineReport = { stt: [], tts: [] };
  if (bridge?.localStt && (await bridge.localStt.status()).installed) {
    report.stt.push({ engine: 'parakeet', where: 'device', models: [PARAKEET_MODEL] });
  }
  if (bridge) {
    const s = await bridge.localTts.status();
    if (s.installed) {
      report.tts.push({ engine: 'kokoro', where: 'device', models: [s.model], voices: s.voices });
    }
  }
  return report;
}

/** Every engine this device can run now: its own, then the account's cloud ones. */
export async function currentSpeechEngines(): Promise<SpeechEngineReport> {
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
  return mergeSpeechEngines(await deviceSpeechEngines(), cloudSpeechEnginesFromHosts(hosts, keys));
}

interface BuildContext {
  chatId: string;
  post: DirectCallPost;
  /** The streamed POST the reply's audio arrives on. */
  stream: DirectCallStreamPost;
  /** What the call's cloud engines were sent, for its cost. */
  meter: DirectCallMeter;
  player: PcmPlayer;
  bridge: DesktopBridge | undefined;
}

function isCloudStt(e: string): e is CloudSttEngine {
  return (CLOUD_STT_ENGINES as readonly string[]).includes(e);
}
function isCloudTts(e: string): e is CloudTtsEngine {
  return (CLOUD_TTS_ENGINES as readonly string[]).includes(e);
}

/** The speech-to-text engine a resolved call names, on this surface. */
export function buildSpeechToText(call: ResolvedDirectCall, ctx: BuildContext): DirectSpeechToText {
  const { engine, model } = call.stt;
  if (isStreamingStt(engine))
    throw new Error(`${STT_ENGINE_LABEL[engine]} hears the whole call and reads no clips`);
  if (isCloudStt(engine))
    return cloudSpeechToText({
      post: ctx.post,
      chatId: ctx.chatId,
      engine,
      model,
      meter: ctx.meter,
    });
  const local = ctx.bridge?.localStt;
  if (engine === 'parakeet' && local) {
    return { label: STT_ENGINE_LABEL.parakeet, transcribe: (pcm) => local.read(pcm) };
  }
  throw new Error(`${STT_ENGINE_LABEL[engine]} does not run on this device`);
}

/** The text-to-speech engine a resolved call names, on this surface. */
export function buildTextToSpeech(call: ResolvedDirectCall, ctx: BuildContext): DirectTextToSpeech {
  const { engine, model, voice, sound } = call.tts;
  if (isCloudTts(engine)) {
    return cloudTextToSpeech({
      post: ctx.post,
      chatId: ctx.chatId,
      engine,
      model,
      voice: voice!,
      sound,
      meter: ctx.meter,
      stream: { post: ctx.stream, player: ctx.player },
    });
  }
  const tts = ctx.bridge?.localTts;
  if (engine === 'kokoro' && tts) {
    return {
      label: TTS_ENGINE_LABEL.kokoro,
      async prepare(text) {
        return ctx.player.prepare(await tts.speak(text, voice!, sound.speed ?? 1), 24000);
      },
    };
  }
  throw new Error(`${TTS_ENGINE_LABEL[engine]} does not run on this device`);
}
