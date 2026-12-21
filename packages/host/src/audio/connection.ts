import type { Logger } from 'pino';
import type { WebSocket } from 'ws';
import type { VoiceTokenClaims } from '@patch/auth';
import type { AudioErrorCode, AudioEvent, AudioSurfaceKind } from '@patch/wire/audio';
import { closeCodeFor, closeReason, type Refusal } from './closeCodes.js';
import type { CallLife } from './callLife.js';
import { sendEvent } from './sessionIo.js';

/** One surface connection: what it has been admitted as, and the session it is on. */
export class Connection {
  claims: VoiceTokenClaims | undefined;
  /** `session_start` has been accepted: a call or a dictation is open on it. */
  started = false;
  /** The session this connection is on: its own, or the held one it resumed. */
  key: string;
  /** The call this connection dialled, and the session id it dialled with. */
  callId: string | undefined;
  dialledSession: string | undefined;
  /** What `session_start` declared, for naming the connection when it is refused. */
  declared: { chatId: string; surfaceKind: AudioSurfaceKind } | undefined;

  constructor(
    readonly ws: WebSocket,
    readonly urlSessionId: string,
    private readonly log: Logger,
    private readonly life: CallLife,
  ) {
    this.key = urlSessionId;
  }

  send(ev: AudioEvent): void {
    sendEvent(this.log, this.ws, ev);
  }

  /** Report an error and keep the connection. */
  tell(code: AudioErrorCode, message: string): void {
    this.send({ type: 'audio.error', code, message, sessionId: this.urlSessionId });
  }

  /** Refuse the connection: say why, then close with a code and reason that say it too. */
  refuse({ code, message }: Refusal): void {
    this.log.warn(
      { sessionId: this.urlSessionId, ...this.declared, code, message },
      'audio: session rejected',
    );
    this.send({ type: 'audio.error', code, message });
    this.life.closeSocket(this.ws, `rejected: ${code}`, closeCodeFor(code), closeReason(message));
  }
}
