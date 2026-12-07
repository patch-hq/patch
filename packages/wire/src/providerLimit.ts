// A voice provider that is out of credits (spec/07 § A provider that is out of
// credits). One definition of the provider set, the sentence every surface
// shows, and the report a host makes of what it has found.

import { z } from 'zod';
import { openEnum, type Open } from './openEnum.js';
import {
  providerKeyCheckText,
  type ProviderKeyCheck,
  type ProviderKeyId,
} from './provider-keys.js';

// Open: this list grows, and an older reader must not refuse a frame using a new value
// (spec/03 § Forward compatibility).
export const LimitedProvider = openEnum([
  'gemini',
  'openai',
  'elevenlabs',
  'anthropic',
  'groq',
  'deepgram',
  'deepinfra',
]);
/** A value this build knows. A decoded one may also be `UnknownEnumValue`. */
export type LimitedProvider = (typeof LimitedProvider.options)[number];

const PROVIDER_NAME: Record<LimitedProvider, string> = {
  gemini: 'Gemini',
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  anthropic: 'Anthropic',
  groq: 'Groq',
  deepgram: 'Deepgram',
  deepinfra: 'DeepInfra',
};

/** What a host reports for a provider it has found out of credits. */
export const HostVoiceLimit = z
  .object({
    provider: LimitedProvider,
    /** ms epoch the credits return, when the provider says. */
    resetsAt: z.number().int().positive().optional(),
  })
  .strict();
export type HostVoiceLimit = z.infer<typeof HostVoiceLimit>;

export function providerName(provider: Open<LimitedProvider>): string {
  // A provider a newer host reports is named as the host named it.
  return LimitedProvider.isKnown(provider) ? PROVIDER_NAME[provider] : provider;
}

/** `10:04 UTC 30 Nov` — a fixed zone, so a host and every surface read the same sentence. */
export function utcResetText(resetsAt: number): string {
  const d = new Date(resetsAt);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const month = d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' });
  return `${hh}:${mm} UTC ${d.getUTCDate()} ${month}`;
}

/** The one sentence a call bar, a chat line, a notification and a refusal all say. */
export function providerLimitMessage(limit: HostVoiceLimit): string {
  const resets = limit.resetsAt !== undefined ? ` (resets ${utcResetText(limit.resetsAt)})` : '';
  return `${providerName(limit.provider)} is out of credits${resets}. Switch provider in Settings → Voice calls.`;
}

/** The limit hosts report for `provider`: where several hosts report it, the latest reset. */
export function voiceLimitFor(
  hosts: ReadonlyArray<{ voiceLimits?: readonly HostVoiceLimit[] | undefined }>,
  provider: ProviderKeyId,
): HostVoiceLimit | undefined {
  const found = hosts.flatMap((h) => (h.voiceLimits ?? []).filter((l) => l.provider === provider));
  if (found.length === 0) return undefined;
  return found.reduce((a, b) => ((b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a));
}

/** The status line beside a provider in Settings. */
export function voiceLimitStatus(limit: HostVoiceLimit): string {
  return limit.resetsAt !== undefined
    ? `Out of credits · resets ${utcResetText(limit.resetsAt)}`
    : 'Out of credits';
}

/**
 * What Settings says beside a provider that needs attention: its credits when
 * out, and its key check when it did not pass. One copy for web and mobile.
 */
export function providerAttentionLines(
  provider: ProviderKeyId,
  check: ProviderKeyCheck | undefined,
  hosts: ReadonlyArray<{ voiceLimits?: readonly HostVoiceLimit[] | undefined }>,
): string[] {
  const limit = voiceLimitFor(hosts, provider);
  return [
    ...(limit !== undefined ? [voiceLimitStatus(limit)] : []),
    ...(check !== undefined && check.status !== 'ok'
      ? [`Key check: ${providerKeyCheckText(check)}`]
      : []),
  ];
}
