import { CLIENT_TOO_OLD_REASON } from '@patch/wire';
import {
  draftDictationHostId,
  validateDeviceIdCoupling,
  type AudioErrorCode,
  type AudioSessionStartEvent,
} from '@patch/wire/audio';
import { verifyVoiceToken, VoiceTokenError, type VoiceTokenClaims } from '@patch/auth';
import type { Refusal } from './closeCodes.js';

/**
 * Tokens expire after 5 minutes and the verifier rejects on expiry first, so a
 * used jti only needs remembering until its `exp`: the set is pruned on write
 * and bounded by the tokens minted in that window.
 */
export class JtiReplayGuard {
  private readonly seen = new Map<string, number>();
  constructor(private readonly nowMs: () => number = Date.now) {}

  consume(jti: string, expMs: number): boolean {
    const now = this.nowMs();
    for (const [seen, exp] of this.seen) if (exp <= now) this.seen.delete(seen);
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, expMs);
    return true;
  }
}

/** Why a control frame did not decode: an unknown field is a surface on an older protocol; anything else is malformed. */
export function decodeFailure(err: unknown): Refusal {
  const issues = (err as { issues?: Array<{ code?: string; keys?: string[] }> }).issues;
  const unknown = issues?.find((i) => i.code === 'unrecognized_keys');
  if (unknown?.keys?.length) {
    return {
      code: 'client_too_old',
      message: `${CLIENT_TOO_OLD_REASON} (sent ${unknown.keys.join(', ')})`,
    };
  }
  return { code: 'invalid_frame', message: 'decode failed' };
}

export async function verifyStart(
  deps: { accountPublicKey: string; nowMs?: () => number },
  start: AudioSessionStartEvent,
): Promise<{ claims: VoiceTokenClaims } | { refused: Refusal }> {
  try {
    const claims = await verifyVoiceToken({
      publicKey: deps.accountPublicKey,
      token: start.token,
      ...(deps.nowMs ? { nowMs: deps.nowMs() } : {}),
    });
    return { claims };
  } catch (err) {
    const code: AudioErrorCode =
      err instanceof VoiceTokenError && err.code === 'expired' ? 'token_expired' : 'auth_failed';
    return { refused: { code, message: (err as Error).message } };
  }
}

/**
 * Whether a verified token may open the session `start` declares: it binds to
 * that session, identity and chat, the chat exists (a draft dictation preview
 * has none yet), a device carries its id, and the token is used once.
 */
export function admit(
  deps: { chatExists: (chatId: string) => boolean },
  replay: JtiReplayGuard,
  claims: VoiceTokenClaims,
  start: AudioSessionStartEvent,
): Refusal | null {
  const unbound = (message: string): Refusal => ({ code: 'auth_failed', message });
  if (claims.sessionId !== start.sessionId) return unbound('token sessionId mismatch');
  if (claims.accountId !== start.accountId || claims.surfaceId !== start.surfaceId) {
    return unbound('token does not bind to declared identity');
  }
  if (claims.chatId !== start.chatId) return unbound('token does not bind to declared chatId');
  const draftDictation = start.role === 'voice-note' && draftDictationHostId(start.chatId) !== null;
  if (!draftDictation && !deps.chatExists(start.chatId)) {
    return { code: 'session_not_found', message: `chat not found: ${start.chatId}` };
  }
  const coupling = validateDeviceIdCoupling(start);
  if (coupling !== null) return { code: 'invalid_frame', message: coupling };
  if (!replay.consume(claims.jti, claims.exp)) {
    return { code: 'token_replayed', message: 'voice token jti reused' };
  }
  return null;
}
