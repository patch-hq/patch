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
  /**
   * Server→surface event types that reach its socket whatever chat they name
   * (some are trimmed, `voiceAppView`). Any other event reaches it only when it
   * names the chat the surface follows, which is the chat it is calling.
   */
  events: readonly string[];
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
    // Both answer a voice-app credential with the keys a call reads and nothing else.
    { method: 'GET', route: '/api/settings' },
    { method: 'GET', route: '/api/settings/shared' },
    { method: 'GET', route: '/api/hosts' },
    // App updates, the APK sidecars and the APK, and the speech models a direct call loads.
    { method: 'GET', route: '/api/mobile/updates' },
    { method: 'GET', route: '/api/download/:name' },
    { method: 'GET', route: '/app/*', pathPrefix: '/app/models/' },
    { method: 'GET', route: '/api/models/:name' },
    // Calls.
    { method: 'POST', route: '/api/voice/token' },
    { method: 'POST', route: '/api/voice/direct/transcribe' },
    { method: 'POST', route: '/api/voice/direct/speak' },
    { method: 'POST', route: '/api/voice/direct/flux' },
    { method: 'POST', route: '/api/voice/direct/flux/audio' },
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
  events: [
    // Signing in, staying signed in, and being told it is revoked or too old.
    'auth.ok',
    'auth.revoked',
    'auth.expired',
    'surface.heartbeat_ack',
    // The chat index and each chat's state row (trimmed to what the chat list shows).
    'feed.reset',
    'chats.moved',
    'chat.spawned',
    'chat.state',
    'chat.stopped',
    // Hosts online or offline, and their speech engines.
    'host.online',
    'host.offline',
    'host.host',
    'host.removed',
    // Calls: the records and the changes to them (the message an agent rang with is left out).
    'call.set',
    'call.record',
    'call.ack',
    'call.surface_gone',
    'voice.call',
    'voice.calls',
    'voice.call_ended',
    'voice.end_call_request',
    // A developer-log request for this device.
    'device.log_request',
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

/** The error code a refusal carries (also on the socket), so the app can name it. */
const FORBIDDEN_CODE = VOICE_APP_FORBIDDEN.error;

type Loose = Record<string, unknown>;

function pick(source: Loose, keys: readonly string[]): Loose {
  const out: Loose = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

/**
 * What the chat list shows of a chat: who and where it is, and its state. No
 * previews, last-message text, prompts, goals, decisions or tasks. Used for the
 * chat's REST row and its `chat.state` / `chat.spawned` events.
 */
export const VOICE_APP_CHAT_ROW_KEYS = [
  'chatId',
  'name',
  'hostId',
  'folder',
  'status',
  'permissionMode',
  'pinned',
  'pinnedAt',
  'disabled',
  'hidden',
  'snoozedUntil',
  'snoozeShown',
  'runningSince',
  'lastUpdated',
  'lastActivityAt',
  'lastUserActivity',
  'createdAt',
  'archivedAt',
  'deletedAt',
  'continuedFrom',
  'continuedIn',
  'feedPos',
] as const;

/** A chat's row, or its `chat.state`, cut to what Patch Voice's chat list shows. */
export function voiceAppChatRow<T extends object>(row: T): Loose {
  const source = row as Loose;
  const out = pick(source, VOICE_APP_CHAT_ROW_KEYS);
  if (source['type'] !== undefined) out['type'] = source['type'];
  const status = source['chatStatus'];
  if (status !== undefined && status !== null && typeof status === 'object') {
    // The state and when it began; the reason, message and limit text stay out.
    out['chatStatus'] = pick(status as Loose, ['state', 'since']);
  }
  return out;
}

/** The shared settings a call reads: how it is placed, spoken, heard and priced, and the app's address. */
export const VOICE_APP_SETTINGS_KEYS = [
  'callMode',
  'voiceAgent',
  'voiceConfig',
  'voiceTones',
  'directCall',
  'directCallVadThreshold',
  'directCallMinSpeechMs',
  'directCallInterruptMinSpeechMs',
  'directCallPauseMs',
  'directCallTurnEndQuietMs',
  'directCallTurnEndQuietEnabled',
  'directCallEndBand',
  'directCallTurnComplete',
  'directCallFluxEotThreshold',
  'directCallFluxEagerEotThreshold',
  'directCallFluxEotTimeoutMs',
  'sttNoSpeechThreshold',
  'sttLogprobThreshold',
  'kokoroVoice',
  'ttsBackend',
  'elevenLabsVoice',
  'openaiVoice',
  'geminiVoice',
  'deepgramVoice',
  'deepinfraKokoroVoice',
  'deepinfraChatterboxVoice',
  'deepinfraOrpheusVoice',
  'deepinfraInworldVoice',
  'cartesiaVoice',
  'elevenLabsModel',
  'elevenLabsSpeechModel',
  'addressWord',
  'handsFreeFollowUpSeconds',
  'pauseWhenQuietMinutes',
  'videoSharpness',
  'callCostWarnUsd',
  'callCostAutoStop',
  'callCostAutoStopUsd',
  'providerContextVerbosity',
  'developerLogging',
  'voiceAppAddress',
] as const;

/** The account's shared settings cut to the keys a call reads. */
export function voiceAppSettings<T extends object>(settings: T): Loose {
  return pick(settings as Loose, VOICE_APP_SETTINGS_KEYS);
}

/**
 * One event bound for a voice-app socket, as that socket may see it, or null
 * when it may not see it at all. `followed` is the chats it follows: the chat
 * it is calling.
 */
export function voiceAppView(
  event: Loose,
  followed: ReadonlySet<string> | undefined,
): Loose | null {
  const type = event['type'];
  if (typeof type !== 'string') return null;
  if (type === 'chat.state' || type === 'chat.spawned') {
    return type === 'chat.spawned'
      ? pick(event, ['type', 'chatId', 'hostId', 'folder', 'feedPos'])
      : voiceAppChatRow(event);
  }
  if (type === 'call.record') {
    const { message: _message, ...record } = (event['record'] ?? {}) as Loose;
    return { ...event, record };
  }
  if (type === 'call.set') {
    const records = Array.isArray(event['records']) ? (event['records'] as Loose[]) : [];
    return {
      ...event,
      records: records.map(({ message: _message, ...record }) => record),
    };
  }
  if (VOICE_APP_ALLOWED.events.includes(type)) return event;
  // A refusal sent to this socket names no chat it follows.
  if (type === 'chat.error') {
    const code = (event['error'] as Loose | undefined)?.['code'];
    if (code === FORBIDDEN_CODE) return event;
  }
  const chatId = event['chatId'];
  if (typeof chatId === 'string' && followed?.has(chatId) === true) return event;
  return null;
}
