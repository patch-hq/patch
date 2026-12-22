// How a voice agent call fails and how it carries on (spec/07 § A provider's
// session limit): an error the call survives, one it cannot, the account being
// out of credits, and the provider ending its session.

import { providerLimitMessage, type HostVoiceLimit } from '@patch/wire';
import type { AudioErrorEvent, AudioEvent } from '@patch/wire/audio';
import { limitAudioError } from './providerLimits.js';
import type { CallCarry } from './voiceAgentCall.js';

export interface CallFailureOptions {
  sessionId: string;
  /** The `audio.error` code the surface shows for this provider's failures. */
  code: AudioErrorEvent['code'];
  sendAudio: (ev: AudioEvent) => void;
  log: (event: string, fields?: Record<string, unknown>, level?: 'info' | 'warn' | 'error') => void;
  isClosed: () => boolean;
  /** Where the call stands, for the next provider session. */
  carry: () => CallCarry;
  onFatal?: (message: string) => void;
  onSessionEnded?: (carry: CallCarry) => void;
  /** Nothing more is sent to keep the provider session open. */
  stopKeepalive: () => void;
}

export class CallFailure {
  private dead = false;
  private moved = false;

  constructor(private readonly o: CallFailureOptions) {}

  /** The call cannot go on: it was reported, and the surface session is ending. */
  get fatal(): boolean {
    return this.dead;
  }

  /** Say something went wrong; whether the call carries on is the code's. */
  report(message: string, code: AudioErrorEvent['code'] = this.o.code): void {
    this.o.log('error', { message }, 'error');
    this.o.sendAudio({
      type: 'audio.error',
      code,
      message,
      sessionId: this.o.sessionId,
    });
  }

  /** A failure the call cannot recover from: say so and end the surface session. */
  die(message: string): void {
    if (!this.end()) return;
    this.report(message);
    this.o.onFatal?.(message);
  }

  /** The account is out of credits: say so, in the provider's name, and end the call. */
  dieLimit(limit: HostVoiceLimit): void {
    if (!this.end()) return;
    this.o.log('out of credits', { limit }, 'error');
    this.o.sendAudio(limitAudioError(limit, this.o.sessionId));
    this.o.onFatal?.(providerLimitMessage(limit));
  }

  /** The limit the provider means, or the failure as it is. */
  failWith(limit: HostVoiceLimit | null, message: string): void {
    if (limit) this.dieLimit(limit);
    else this.die(message);
  }

  /** The provider ended this session for a recoverable reason: the call carries on in a new one. */
  sessionEnded(): void {
    if (this.dead || this.o.isClosed() || this.moved) return;
    this.moved = true;
    this.o.stopKeepalive();
    this.o.log('session ended, the call carries on');
    this.o.onSessionEnded!(this.o.carry());
  }

  private end(): boolean {
    if (this.dead || this.o.isClosed()) return false;
    this.dead = true;
    this.o.stopKeepalive();
    return true;
  }
}
