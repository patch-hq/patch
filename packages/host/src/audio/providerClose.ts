// When a provider ends a session, is the call over or does it go on in a new
// session (spec/07 § A provider's session end)? The ONE place that decides, for
// every provider.
//
// Recoverable: the provider's own limit (Gemini `goAway`, OpenAI
// `session_expired`, ElevenLabs' call duration — each announced by the
// provider's own provider file), a provider that closed an idle session (Gemini
// closes with 1008 "Session closed due to client inactivity.", or "Requested
// entity was not found." for a session it dropped), and a transport
// that dropped or a provider that restarted (1001, 1006, 1011-1014).
// Everything else — auth, a rejected model, out of credits — is not, and ends
// the call with its reason.

import type { ProviderFailure } from './providerLimits.js';

/** WebSocket close codes that mean the transport or provider went away, not that we were refused. */
const TRANSIENT_CODES = new Set([1001, 1006, 1011, 1012, 1013, 1014]);

/** A policy close (1008) that says the session was idle, not that the request was refused. */
const IDLE_TEXT = /inactiv|idle|timed? ?out/i;

/**
 * A policy close (1008) that says the session is gone: Gemini answers "Requested
 * entity was not found." when it has dropped a session that was open (seen after
 * 8.5 idle minutes; Google documents no such message). Callers pass it only
 * for a session whose setup completed, so the key and model were accepted.
 */
const GONE_TEXT = /entity was not found|session not found/i;

/** Whether a close the provider did not announce as its limit is one the call survives. */
export function isRecoverableClose(failure: ProviderFailure): boolean {
  if (failure.wsCode !== undefined && TRANSIENT_CODES.has(failure.wsCode)) return true;
  return (
    failure.wsCode === 1008 &&
    (IDLE_TEXT.test(failure.text ?? '') || GONE_TEXT.test(failure.text ?? ''))
  );
}

/** Reconnecting only helps while sessions last: this many ended within the window end the call. */
export const RECONNECT_BURST = 3;
export const RECONNECT_BURST_WINDOW_MS = 30_000;
