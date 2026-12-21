import { CLOSE_CLIENT_TOO_OLD } from '@patch/wire';
import type { AudioErrorCode } from '@patch/wire/audio';

/** Application close codes (4000–4999), so a close frame says why a session was refused; a bare close reads as 1005. */
export const CLOSE_BAD_FRAME = 4400;
export const CLOSE_AUTH_FAILED = 4401;
export const CLOSE_NORMAL = 1000;

/** Close reason the clients read as 'the agent hung up'. */
export const END_BY_AGENT = 'ended_by_agent';
/** Close reason for a call the user ended: every surface stops speaking at once. */
export const END_BY_USER = 'ended';

/** Why a connection is refused: the error the surface is sent, and the reason on the close frame. */
export interface Refusal {
  code: AudioErrorCode;
  message: string;
}

export function closeCodeFor(code: AudioErrorCode): number {
  switch (code) {
    case 'auth_failed':
    case 'token_expired':
    case 'token_replayed':
      return CLOSE_AUTH_FAILED;
    case 'client_too_old':
      return CLOSE_CLIENT_TOO_OLD;
    default:
      return CLOSE_BAD_FRAME;
  }
}

/**
 * A WS close reason is capped at 123 BYTES, not characters: a message with a
 * multi-byte character in it (the "→" in `Settings → Voice`) sliced by length
 * throws inside `ws.close()`. Cut on a UTF-8 character boundary instead.
 */
export function closeReason(message: string): string {
  let out = '';
  let bytes = 0;
  for (const ch of message) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (bytes + n > 123) break;
    out += ch;
    bytes += n;
  }
  return out;
}
