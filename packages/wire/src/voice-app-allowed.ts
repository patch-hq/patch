// What a `voice-app` credential (Patch Voice, spec/07 § Voice-only app) may do.
// One table, kept by the server: a route or frame that is not listed here is
// refused, so a route added later is closed to Patch Voice until it is put here.

export const VOICE_APP_FORBIDDEN = {
  error: 'forbidden',
  message: 'a voice-only app cannot do this',
} as const;

export interface VoiceAppHttpRule {
  method: 'GET' | 'POST';
  /** The Fastify route pattern (`routeOptions.url`), not the concrete path. */
  route: string;
  /** For a wildcard route: the concrete path must also start with this. */
  pathPrefix?: string;
}

export const VOICE_APP_ALLOWED: {
  http: readonly VoiceAppHttpRule[];
  /** Surface→server socket frame types. */
  frames: readonly string[];
} = {
  http: [
    // Signing in and staying signed in. `revoke` is limited to its own id by the handler.
    { method: 'GET', route: '/api/auth/me' },
    { method: 'POST', route: '/api/auth/renew' },
    { method: 'POST', route: '/api/auth/device-key' },
    { method: 'POST', route: '/api/auth/revoke' },
    // Reading: the chat index and a chat's state, shared settings, hosts and speech engines.
    { method: 'GET', route: '/api/chats' },
    { method: 'GET', route: '/api/chats/:id' },
    { method: 'GET', route: '/api/settings' },
    { method: 'GET', route: '/api/settings/shared' },
    { method: 'GET', route: '/api/hosts' },
    // App updates, the APK sidecars and the APK, and the speech models a direct call loads.
    { method: 'GET', route: '/api/mobile/updates' },
    { method: 'GET', route: '/api/download/:name' },
    { method: 'GET', route: '/app/*', pathPrefix: '/app/models/' },
    // Calls.
    { method: 'POST', route: '/api/voice/token' },
    { method: 'POST', route: '/api/voice/direct/transcribe' },
    { method: 'POST', route: '/api/voice/direct/speak' },
    { method: 'POST', route: '/api/voice/direct/start' },
    { method: 'POST', route: '/api/voice/direct/reading' },
    { method: 'POST', route: '/api/voice/direct/timing' },
    { method: 'POST', route: '/api/voice/direct/end' },
    { method: 'POST', route: '/api/voice/direct/turn' },
    { method: 'GET', route: '/audio/:sessionId' },
    // Its own crash and developer logs.
    { method: 'POST', route: '/api/client-crashes' },
    { method: 'POST', route: '/api/devices/log-upload/:requestId' },
  ],
  frames: [
    'hello',
    'surface.heartbeat',
    'surface.input',
    'surface.foregrounded',
    'surface.backgrounded',
    'surface.speech_engines',
    'chat.focus_change',
    'feed.resume',
    'feed.follow',
    'call.command',
    'voice.end_call_request',
  ],
};

/**
 * Whether a voice-app credential may make this HTTP request. `route` is the
 * Fastify pattern; `path` is the concrete path, needed only for wildcards.
 * An unknown route (undefined) is never allowed.
 */
export function voiceAppMayCall(method: string, route: string | undefined, path?: string): boolean {
  if (route === undefined) return false;
  const m = method.toUpperCase();
  return VOICE_APP_ALLOWED.http.some(
    (r) =>
      r.method === m &&
      r.route === route &&
      (r.pathPrefix === undefined || (path ?? '').split('?')[0]!.startsWith(r.pathPrefix)),
  );
}

export function voiceAppMaySend(frameType: string): boolean {
  return VOICE_APP_ALLOWED.frames.includes(frameType);
}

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
