// What an OpenAI Realtime session is told when it opens, the same whether the
// host holds the provider socket (openai-realtime.ts) or mints a client secret
// for a surface to open it itself (openai-direct.ts): the instructions, the
// voice agent's tools, the voice and its sound, and how the server hears turns.

import { DEFAULT_CALL_VOICE, mergeConfig, modeRequiresAddress } from '@patch/wire/audio';
import type { AudioSessionMode } from '@patch/wire/audio';
import type { DeclaredTool } from './voiceAgentCall.js';
import type { EngineTokens } from './voiceCost.js';

/** Input transcription model the Realtime session uses to show the user's words. */
export const DEFAULT_OPENAI_REALTIME_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe';

/** One of the voice agent's tools in Realtime's function shape. */
export function realtimeTool(t: DeclaredTool): Record<string, unknown> {
  return {
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  };
}

/**
 * How the server's voice detection takes turns. In hands-free it neither answers
 * nor cuts a reply off by itself: the address rule decides whether it answers.
 * `answerItself: false` is for a call whose replies the host asks for.
 */
export function realtimeTurnDetection(
  mode: AudioSessionMode,
  answerItself = true,
): Record<string, unknown> {
  const answersEverything = !modeRequiresAddress(mode);
  return {
    type: 'server_vad',
    create_response: answersEverything && answerItself,
    interrupt_response: answersEverything,
  };
}

export interface RealtimeSessionParts {
  instructions: string;
  tools: readonly DeclaredTool[];
  mode: AudioSessionMode;
  voice?: string;
  transcribeModel?: string;
  soundConfig?: Record<string, unknown>;
  /** The audio is sent as PCM over a socket (the relay) and not negotiated by WebRTC. */
  pcm24k?: boolean;
  /** The host asks for each reply itself (recognising speakers). Default: the server answers. */
  answerItself?: boolean;
}

/** The `session` object of a `session.update` or a client secret request. */
export function realtimeSession(parts: RealtimeSessionParts): Record<string, unknown> {
  const format = parts.pcm24k === true ? { format: { type: 'audio/pcm', rate: 24000 } } : {};
  return mergeConfig(
    {
      type: 'realtime',
      instructions: parts.instructions,
      tools: parts.tools.map(realtimeTool),
      tool_choice: 'auto',
      output_modalities: ['audio'],
      audio: {
        input: {
          ...format,
          transcription: {
            model: parts.transcribeModel ?? DEFAULT_OPENAI_REALTIME_TRANSCRIBE_MODEL,
          },
          turn_detection: realtimeTurnDetection(parts.mode, parts.answerItself),
        },
        output: {
          ...format,
          voice: parts.voice ?? DEFAULT_CALL_VOICE.openai!,
        },
      },
    },
    parts.soundConfig ?? {},
  );
}

export interface RealtimeUsage {
  input_tokens?: number;
  input_token_details?: {
    text_tokens?: number;
    audio_tokens?: number;
    image_tokens?: number;
    cached_tokens?: number;
    cached_tokens_details?: { text_tokens?: number; audio_tokens?: number; image_tokens?: number };
  };
  output_token_details?: { text_tokens?: number; audio_tokens?: number };
}

/**
 * One response's usage, by kind. Cached input is reported inside the text and
 * audio input counts; it is taken out of them so it is priced once, at the
 * cached rate.
 */
export function realtimeUsageTokens(u: RealtimeUsage): EngineTokens {
  const i = u.input_token_details ?? {};
  const cached = i.cached_tokens ?? 0;
  const cachedText = i.cached_tokens_details?.text_tokens ?? 0;
  const cachedImage = i.cached_tokens_details?.image_tokens ?? 0;
  const cachedAudio = i.cached_tokens_details?.audio_tokens ?? cached - cachedText - cachedImage;
  return {
    textIn: (i.text_tokens ?? 0) - cachedText,
    audioIn: (i.audio_tokens ?? 0) - cachedAudio,
    imageIn: (i.image_tokens ?? 0) - cachedImage,
    cachedIn: cached,
    textOut: u.output_token_details?.text_tokens ?? 0,
    audioOut: u.output_token_details?.audio_tokens ?? 0,
  };
}
