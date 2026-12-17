// The link the phone app hands to Patch Voice (spec/07 § Voice-only app → Setting
// it up): `patch-voice://pair?code=<patch-pair:// code, URL-encoded>`. The code in
// it is the ordinary pairing code (spec/05 § Canonical QR payload), so Patch Voice
// pairs from it exactly as it does from a scanned one.

import { parsePairingUri } from '@patch/wire';

const PREFIX = 'patch-voice://pair?';

export function buildVoicePairLink(pairingUri: string): string {
  // Refuse a code that is not one, rather than hand over a link that cannot pair.
  parsePairingUri(pairingUri);
  return `${PREFIX}code=${encodeURIComponent(pairingUri)}`;
}

/** The pairing code a `patch-voice://pair` link carries, or null when `url` is not one. */
export function parseVoicePairLink(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed.startsWith(PREFIX)) return null;
  const code = new URLSearchParams(trimmed.slice(PREFIX.length)).get('code');
  return code !== null && code !== '' ? code : null;
}
