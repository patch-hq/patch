// A voice provider that is out of credits (spec/07 § A provider that is out of
// credits). The ONE place a provider's refusal is recognised as a limit, the
// error it becomes, and what the host remembers about it.
//
// Each provider says it differently: ElevenLabs Agents closes the socket with
// code 3000 ("the agent is not available") and its HTTP API answers
// `quota_exceeded`; OpenAI answers `insufficient_quota`; Gemini answers
// `RESOURCE_EXHAUSTED`; Deepgram and DeepInfra answer 402. A refusal that is only a rate limit (a busy minute) is
// not a limit here: it is not "out of credits", and saying so would be false.

import {
  providerLimitMessage,
  type HostVoiceLimit,
  type LimitedProvider,
  type Open,
} from '@patch/wire';
import type { AudioErrorCode, AudioErrorEvent } from '@patch/wire/audio';

/** What a provider said when it refused. Whatever the transport gave is filled in. */
export interface ProviderFailure {
  /** The WebSocket close code. */
  wsCode?: number | undefined;
  /** The HTTP status. */
  status?: number | undefined;
  /** The provider's own error code (`insufficient_quota`). */
  errorCode?: string | undefined;
  /** The provider's own words, or the close reason. */
  text?: string | undefined;
}

/** Each provider's own words for "out of credits". A busy-minute rate limit is not among them. */
const QUOTA_TEXT: Record<LimitedProvider, RegExp> = {
  elevenlabs:
    /quota_exceeded|exceeds your quota|insufficient credits|character limit|out of credits/i,
  openai: /insufficient_quota|exceeded your current quota/i,
  gemini: /RESOURCE_EXHAUSTED|exceeded your current quota|quota exceeded|prepayment credits/i,
  anthropic: /credit balance is too low/i,
  groq: /insufficient_quota|exceeded your current quota|quota exceeded/i,
  deepgram: /insufficient credits|not have enough credits|out of credits/i,
  deepinfra: /insufficient balance|out of credits|add credits|balance is too low/i,
};

/** How Gemini names the per-model quota a refusal hit (`Quota exceeded for metric: …, limit: 15, model: …`). */
const GEMINI_RATE_QUOTA = /quota exceeded for metric/i;

/**
 * The limit a provider's refusal means, or null when it is any other failure.
 * ElevenLabs Agents answers an account with no credits left by closing the
 * socket with code 3000 ("the agent is not available").
 */
export function providerLimitFrom(
  provider: LimitedProvider,
  failure: ProviderFailure,
): HostVoiceLimit | null {
  if (provider === 'elevenlabs' && failure.wsCode === 3000) return { provider };
  // Deepgram refuses an account with nothing left to spend with 402 Payment Required.
  if ((provider === 'deepgram' || provider === 'deepinfra') && failure.status === 402) {
    return { provider };
  }
  const said = `${failure.errorCode ?? ''} ${failure.text ?? ''}`;
  // Gemini answers RESOURCE_EXHAUSTED for a busy minute, a spent daily allowance and a model
  // its plan does not include (`limit: 0`) alike, naming the quota it hit: none of those is
  // the account out of credits, and each is about one model, not every Gemini feature.
  if (provider === 'gemini' && GEMINI_RATE_QUOTA.test(said)) return null;
  return QUOTA_TEXT[provider].test(said) ? { provider } : null;
}

/** A provider's refusal for credits, thrown where a request (not a socket) is refused. */
export class ProviderLimitError extends Error {
  override readonly name = 'ProviderLimitError';
  constructor(readonly limit: HostVoiceLimit) {
    super(providerLimitMessage(limit));
  }
}

/**
 * Throw the limit error when `failure` is one; otherwise return, and the
 * caller raises its own error. For the sites that read an HTTP refusal.
 */
export function throwIfProviderLimit(provider: LimitedProvider, failure: ProviderFailure): void {
  const limit = providerLimitFrom(provider, failure);
  if (limit !== null) throw new ProviderLimitError(limit);
}

/** The `audio.error` for a failure: the limit sentence when it is one, else `fallback`'s code and words. */
export function audioErrorFor(
  err: unknown,
  fallbackCode: AudioErrorCode,
  fallbackMessage: string,
  sessionId: string | undefined,
): AudioErrorEvent {
  const base = sessionId !== undefined ? { sessionId } : {};
  if (err instanceof ProviderLimitError) {
    return {
      type: 'audio.error',
      code: 'voice_provider_limit',
      message: err.message,
      provider: err.limit.provider,
      ...(err.limit.resetsAt !== undefined ? { resetsAt: err.limit.resetsAt } : {}),
      ...base,
    };
  }
  return { type: 'audio.error', code: fallbackCode, message: fallbackMessage, ...base };
}

/** The `audio.error` for a limit the host already knows (a refusal before any dial). */
export function limitAudioError(limit: HostVoiceLimit, sessionId?: string): AudioErrorEvent {
  return audioErrorFor(new ProviderLimitError(limit), 'voice_provider_limit', '', sessionId);
}

/**
 * How loudly a new limit is told. Urgent only when a call has just been refused for it, which is a
 * person blocked now; a limit read from the provider's plan blocks nothing yet.
 */
export function limitNoticePriority(callChatId: string | undefined): 'urgent' | 'normal' {
  return callChatId !== undefined ? 'urgent' : 'normal';
}

/** How long a limit with no stated reset is believed before the provider is tried again. */
export const UNKNOWN_RESET_RECHECK_MS = 15 * 60_000;

interface Held extends HostVoiceLimit {
  since: number;
}

export interface ProviderLimitsOpts {
  now?: () => number;
  /** A provider has just become limited (not again while it stays so). `chatId` is the call's chat. */
  onLimited?: (limit: HostVoiceLimit, chatId: string | undefined) => void;
  /** What the host reports changed. */
  onChange?: () => void;
}

/** What this host knows about providers out of credits. */
export class ProviderLimits {
  // Keyed by what was reported, which a decoded limit may give as a provider this build does not name.
  private readonly held = new Map<Open<LimitedProvider>, Held>();
  private readonly now: () => number;

  constructor(private readonly opts: ProviderLimitsOpts = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** A refusal for credits happened. Tells `onLimited` once per episode. */
  record(limit: HostVoiceLimit, chatId?: string): void {
    const before = this.held.has(limit.provider) ? this.heldNow(limit.provider) : undefined;
    // A reset once learned is kept when a later refusal does not restate it.
    const resetsAt = limit.resetsAt ?? before?.resetsAt;
    this.held.set(limit.provider, {
      provider: limit.provider,
      ...(resetsAt !== undefined ? { resetsAt } : {}),
      since: before?.since ?? this.now(),
    });
    if (before === undefined) this.opts.onLimited?.(this.view(limit.provider)!, chatId);
    if (before === undefined || before.resetsAt !== resetsAt) this.opts.onChange?.();
  }

  /** The provider has credits again. */
  clear(provider: LimitedProvider): void {
    if (this.held.delete(provider)) this.opts.onChange?.();
  }

  /** The provider's credits return at `resetsAt`. */
  setReset(provider: LimitedProvider, resetsAt: number): void {
    const held = this.held.get(provider);
    if (held === undefined || held.resetsAt === resetsAt) return;
    this.held.set(provider, { ...held, resetsAt });
    this.opts.onChange?.();
  }

  /** The provider's limit now, or undefined once it has passed. */
  get(provider: LimitedProvider): HostVoiceLimit | undefined {
    return this.heldNow(provider) ? this.view(provider) : undefined;
  }

  /** The held record, dropped first when its time has passed. */
  private heldNow(provider: Open<LimitedProvider>): Held | undefined {
    const held = this.held.get(provider);
    if (held === undefined) return undefined;
    const until = held.resetsAt ?? held.since + UNKNOWN_RESET_RECHECK_MS;
    if (this.now() >= until) {
      this.held.delete(provider);
      this.opts.onChange?.();
      return undefined;
    }
    return held;
  }

  /** Every provider still limited. */
  list(): HostVoiceLimit[] {
    return [...this.held.keys()].flatMap((p) => {
      const l = this.heldNow(p) ? this.view(p) : undefined;
      return l ? [l] : [];
    });
  }

  private view(provider: Open<LimitedProvider>): HostVoiceLimit | undefined {
    const h = this.held.get(provider);
    return h
      ? { provider, ...(h.resetsAt !== undefined ? { resetsAt: h.resetsAt } : {}) }
      : undefined;
  }
}
