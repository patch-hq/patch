// Video on a call (spec/07 § Video on a call): what the surface captures, how
// sharp, how often, which voice agents take it, and the spend guards that go
// with a call that can run for hours. The surface captures and downscales a
// JPEG; the server relay, the host and the provider only carry it.

import { z } from 'zod';
import type { VoiceAgentSetting } from './voiceEngines.js';

/** Where a frame was captured: the camera, or a screen or window being shared. */
export const VideoSource = z.enum(['camera', 'screen']);
export type VideoSource = z.infer<typeof VideoSource>;

/** How sharp the frames are: `low` is enough to see a scene, `high` reads text. */
export const VideoSharpness = z.enum(['low', 'high']);
export type VideoSharpness = z.infer<typeof VideoSharpness>;
export const DEFAULT_VIDEO_SHARPNESS: VideoSharpness = 'low';

export interface SharpnessSpec {
  label: string;
  /** The frame's longest side in pixels; the surface downscales to it. */
  maxSide: number;
  /** JPEG quality, 0 to 1. */
  quality: number;
  /** Gemini's `mediaResolution`: 70 tokens a frame at low, 280 at high. */
  geminiResolution: 'MEDIA_RESOLUTION_LOW' | 'MEDIA_RESOLUTION_HIGH';
}

export const VIDEO_SHARPNESS: Readonly<Record<VideoSharpness, SharpnessSpec>> = {
  low: { label: 'Low', maxSide: 640, quality: 0.6, geminiResolution: 'MEDIA_RESOLUTION_LOW' },
  high: {
    label: 'High, text is readable',
    maxSide: 1568,
    quality: 0.8,
    geminiResolution: 'MEDIA_RESOLUTION_HIGH',
  },
};

/** The most a frame's base64 may be; a frame over it is a surface bug and is refused. */
export const MAX_VIDEO_FRAME_BASE64 = 1_500_000;

/** Whether a call can carry video, and if not, why (shown beside the camera button). */
export type VideoSupport =
  | { supported: true; frameIntervalMs: number }
  | { supported: false; reason: string };

/** Gemini Live takes video as a stream of frames, at most one a second. */
const GEMINI_FRAME_INTERVAL_MS = 1000;
/** OpenAI Realtime takes a frame as an image in the conversation, so frames are sparser. */
const OPENAI_FRAME_INTERVAL_MS = 3000;

/**
 * The OpenAI Realtime models that take image input. Others refuse the image
 * item, so the camera is not offered on them.
 */
export const OPENAI_IMAGE_MODELS: ReadonlySet<string> = new Set([
  'gpt-realtime-2.1',
  'gpt-realtime-2.1-mini',
  'gpt-realtime-2',
  'gpt-realtime',
]);

/** What the account's voice agent does with video. One answer for every surface and the host. */
export function videoSupport(agent: VoiceAgentSetting): VideoSupport {
  switch (agent.provider) {
    case 'gemini':
      return { supported: true, frameIntervalMs: GEMINI_FRAME_INTERVAL_MS };
    case 'openai': {
      const model = agent.setups.openai.model;
      if (model !== undefined && OPENAI_IMAGE_MODELS.has(model)) {
        return { supported: true, frameIntervalMs: OPENAI_FRAME_INTERVAL_MS };
      }
      return {
        supported: false,
        reason: `${model ?? 'This OpenAI model'} cannot take images. Pick another OpenAI model.`,
      };
    }
    case 'elevenlabs':
      return { supported: false, reason: 'ElevenLabs agents hear speech only.' };
    case 'local':
      return { supported: false, reason: 'The Local voice agent hears speech only.' };
  }
}

/** Where a call's cost warning first shows, in US dollars (`callCostWarnUsd`). */
export const DEFAULT_CALL_COST_WARN_USD = 1;

/** Where an automatic shut-off ends a call when it is turned on, in US dollars. */
export const DEFAULT_CALL_COST_AUTO_STOP_USD = 5;

/** The heads-up the voice gives before an automatic shut-off, ahead of the call ending. */
export const AUTO_STOP_HEADS_UP_MS = 60_000;

/** How many whole multiples of `stepUsd` a cost has passed: the warning level. */
export function costMultiple(usd: number, stepUsd: number): number {
  return Math.floor(usd / stepUsd + 1e-9);
}
