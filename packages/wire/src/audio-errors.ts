// What the host says went wrong on an audio session, and what a person is told
// about it. The host sends `audio.error {code, message}`; `message` is for logs.
// Every surface shows the row below for the code, never the message — except
// where a row says the host's message is the sentence (`FROM_HOST`).

import { z } from 'zod';
import {
  errorCopy,
  STEP_LABEL,
  type ErrorStep,
  type ErrorTitle,
  type TitleKey,
} from './error-copy.js';
import { LIVE_WORDS_STOPPED } from './chat-status-label.js';
import { openEnum, type Open } from './openEnum.js';
import { LimitedProvider } from './providerLimit.js';

// Open: a newer host can send a code this build does not know; it is shown as a
// generic failure and logged, not refused as a malformed frame.
export const AudioErrorCode = openEnum([
  'auth_failed',
  'token_expired',
  'token_replayed',
  'concurrency_cap',
  'whisper_unavailable',
  'tts_unavailable',
  'mic_silent',
  'gemini_unavailable',
  'openai_unavailable',
  'elevenlabs_unavailable',
  'local_unavailable',
  'deepgram_unavailable',
  'sdk_error',
  'invalid_frame',
  'client_too_old',
  'session_not_found',
  'host_unreachable',
  'voice_config_not_implemented',
  'voice_key_missing',
  'voice_component_missing',
  'voice_tool_failed',
  'voice_mcp_unavailable',
  'voice_session_limit',
  'voice_provider_limit',
  'voice_cost_limit',
  'video_unsupported',
]);
/**
 * A live dictation stream that fails with one of these could not vouch for the audio it was given,
 * which says nothing about the person's settings: the recording can be read another way. Any other
 * failure (no key, out of credits, a component not installed) is the person's to fix and is said.
 */
export const DICTATION_STREAM_LOST: ReadonlySet<string> = new Set([
  'deepgram_unavailable',
  'elevenlabs_unavailable',
  'local_unavailable',
]);

/**
 * What a surface says when the live words of a dictation stop, the one place that decides how. A stream that
 * could not vouch for the audio (`DICTATION_STREAM_LOST`, or no host answer at all: a dropped socket) just
 * stopped. Any other failure is the host refusing the session over its setup, and its own message is the reason.
 * Either way the microphone carries on and the whole recording is read at the stop.
 */
export function liveWordsNotice(failure: VoiceFailure | undefined): string {
  if (failure === undefined || DICTATION_STREAM_LOST.has(failure.code)) return LIVE_WORDS_STOPPED;
  return `Live words off: ${failure.message.replace(/\.$/, '')}. All of it is kept and read when you stop.`;
}

/** A code this build knows. A decoded one may also be `UnknownEnumValue`. */
export type AudioErrorCode = (typeof AudioErrorCode.options)[number];

export const AudioErrorEvent = z
  .object({
    type: z.literal('audio.error'),
    code: AudioErrorCode,
    message: z.string(),
    sessionId: z.string().min(1).optional(),
    /** `voice_provider_limit` only: the provider that is out of credits. */
    provider: LimitedProvider.optional(),
    /** `voice_provider_limit` only: ms epoch the credits return, when the provider says. */
    resetsAt: z.number().int().positive().optional(),
  })
  .strict();
export type AudioErrorEvent = z.infer<typeof AudioErrorEvent>;

/** An audio error as it travels through a surface: the code stays with the message. */
export interface VoiceFailure {
  code: Open<AudioErrorCode>;
  message: string;
}

/** Why something failed: the host's coded error, or a plain sentence from the surface itself. */
export type SurfaceFailure = string | VoiceFailure;

/** The failure as one line of text, for logs. Never shown to the user. */
export const failureText = (f: SurfaceFailure): string => (typeof f === 'string' ? f : rawOf(f));

/** The failure as an error to throw or reject with, keeping the host's code. */
export const failureError = (f: SurfaceFailure): Error =>
  typeof f === 'string' ? new Error(f) : new VoiceFailureError(f);

/** A failure thrown or rejected. `message` is the raw `code: message`, for logs only. */
export class VoiceFailureError extends Error {
  constructor(readonly failure: VoiceFailure) {
    super(rawOf(failure));
    this.name = 'VoiceFailureError';
  }
}

/** The failure an error carries, if it came from the host. */
export function voiceFailureOf(e: unknown): VoiceFailure | null {
  return e instanceof VoiceFailureError ? e.failure : null;
}

/** The host's message is the sentence: it names what is missing and where to fix it. */
export const FROM_HOST: unique symbol = Symbol('host-message');

/** What the call does on the error: `ends`, `continues` (a notice), or `resumes` (the line is lost, not failed). */
export type OnCall = 'ends' | 'continues' | 'resumes';

interface VoiceErrorRow {
  title: TitleKey;
  /** `{host}` is the host's name, or "your computer" where the surface doesn't know it. */
  sentence: string | typeof FROM_HOST;
  step: ErrorStep | null;
  onCall: OnCall;
}

const row = (
  title: TitleKey,
  sentence: string | typeof FROM_HOST,
  step: ErrorStep | null = null,
  onCall: OnCall = 'ends',
): VoiceErrorRow => ({ title, sentence, step, onCall });

const TRY_AGAIN = 'Something went wrong. Try again, and report it if it repeats.';

const VOICE_ERRORS: Record<AudioErrorCode, VoiceErrorRow> = {
  auth_failed: row(
    'voiceCouldntStart',
    'Try again. If it keeps happening, report it.',
    'report-problem',
  ),
  token_expired: row('voiceTimedOut', 'That took too long to start. Try again.', 'retry'),
  token_replayed: row('voiceCouldntStart', 'Something went wrong starting it. Try again.', 'retry'),
  concurrency_cap: row(
    'voiceBusy',
    '{host} has too many voice sessions open. Try again shortly.',
    'retry',
  ),
  whisper_unavailable: row(
    'cantHearYou',
    'Speech recognition isn’t working right now. Try again.',
    'retry',
  ),
  tts_unavailable: row('cantSpeak', '{host} couldn’t read that out. Try again.', 'retry'),
  mic_silent: row(
    'micSilent',
    'Your mic is sending silence. Another app may be using it.',
    'mic-settings',
    'continues',
  ),
  gemini_unavailable: row(
    'geminiFailed',
    'Gemini stopped working. Try again, or pick another voice.',
    'voice-settings',
  ),
  openai_unavailable: row(
    'openaiFailed',
    'OpenAI stopped working. Try again, or pick another voice.',
    'voice-settings',
  ),
  elevenlabs_unavailable: row(
    'elevenlabsFailed',
    'ElevenLabs stopped working. Try again, or pick another.',
    'voice-settings',
  ),
  local_unavailable: row(
    'localVoiceFailed',
    'Local voice stopped working. Try again, or pick another.',
    'voice-settings',
  ),
  deepgram_unavailable: row(
    'dictationFailed',
    'Deepgram stopped working. Try again, or pick another engine.',
    'voice-settings',
  ),
  sdk_error: row('voiceFailed', TRY_AGAIN, 'report-problem'),
  invalid_frame: row('voiceFailed', TRY_AGAIN, 'report-problem'),
  client_too_old: row('updateNeeded', 'Patch is too old to talk to {host}. Update it.'),
  session_not_found: row('chatNotFound', 'That chat isn’t on {host} any more.'),
  host_unreachable: row(
    'callDropped',
    '{host} is offline. The call picks up when it’s back.',
    null,
    'resumes',
  ),
  voice_config_not_implemented: row(
    'voiceSettingUnavailable',
    '{host} can’t run this voice setup yet. Pick another.',
    'voice-settings',
  ),
  voice_key_missing: row('voiceNotSetUp', FROM_HOST, 'voice-settings'),
  voice_component_missing: row('voiceNotInstalled', FROM_HOST, 'set-up-voice'),
  voice_tool_failed: row(
    'voiceToolFailed',
    'The voice couldn’t do that just now. The call is still on.',
    null,
    'continues',
  ),
  voice_mcp_unavailable: row(
    'toolsUnavailable',
    'Some tools aren’t available on this call. It carries on.',
    null,
    'continues',
  ),
  voice_session_limit: row(
    'callEnded',
    'The voice service ended the call. Start a new one.',
    'retry',
  ),
  voice_provider_limit: row('outOfCredits', FROM_HOST, 'voice-settings'),
  voice_cost_limit: row('costLimitReached', FROM_HOST, 'voice-settings'),
  video_unsupported: row('videoNotSupported', FROM_HOST, null, 'continues'),
};

const UNKNOWN: VoiceErrorRow = row('voiceFailed', TRY_AGAIN, 'report-problem');

const rowOf = (code: Open<AudioErrorCode>): VoiceErrorRow =>
  AudioErrorCode.isKnown(code) ? VOICE_ERRORS[code] : UNKNOWN;

/** What the call does when the host sends this code. */
export const onCallOf = (code: Open<AudioErrorCode>): OnCall => rowOf(code).onCall;

/** The code and message together, for the problem log and the console. Never shown to the user. */
export function rawOf(f: VoiceFailure): string {
  return `${f.code}: ${f.message}`;
}

/** Every code's row, for the copy tests. */
export function allVoiceErrorRows(): ReadonlyArray<{
  code: AudioErrorCode;
  title: string;
  sentence: string;
}> {
  return AudioErrorCode.options.map((code) => {
    const r = VOICE_ERRORS[code];
    return {
      code,
      title: errorCopy.title(r.title).text,
      sentence: r.sentence === FROM_HOST ? '' : r.sentence,
    };
  });
}

export interface VoiceToast {
  title: ErrorTitle;
  /** The one plain sentence. */
  detail: string;
  /** The row's next step as a toast action, when this surface can do it. */
  action?: { label: string; run: () => void };
  retry?: () => void;
}

/**
 * The toast for a failure. `can` is what this surface does for each next step
 * the table names; a step it cannot do is left off, since it is not offered
 * where it does not apply (Retry on a dictation that has nothing to re-run).
 */
export function voiceToast(
  failure: VoiceFailure,
  can: Partial<Record<ErrorStep, () => void>>,
  hostName?: string,
): VoiceToast {
  const r = rowOf(failure.code);
  const text =
    r.sentence === FROM_HOST
      ? failure.message
      : r.sentence.replace('{host}', hostName ?? 'your computer');
  const detail = text.charAt(0).toUpperCase() + text.slice(1);
  const run = r.step === null ? undefined : can[r.step];
  return {
    title: errorCopy.title(r.title),
    detail,
    ...(r.step === 'retry' && run ? { retry: run } : {}),
    ...(r.step !== null && r.step !== 'retry' && run
      ? { action: { label: STEP_LABEL[r.step], run } }
      : {}),
  };
}
