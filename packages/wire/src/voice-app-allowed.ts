// What a client and the server both know of Patch Voice (spec/07 § Voice-only app). What its
// credential may call and send, and what it is sent, are the server's (packages/server/src/caller).

/** The refusal of a `voice-app` credential; its `error` is also the code on the socket. */
export const VOICE_APP_FORBIDDEN = {
  error: 'forbidden',
  message: 'a voice-only app cannot do this',
} as const;

/**
 * The account's Voice-only app address: empty (unset), an https URL, or http on
 * loopback for a local stack. It is any address that reaches this server.
 */
export function isVoiceAppAddress(value: string): boolean {
  if (value === '') return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
