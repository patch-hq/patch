// What a surface that is not an app a person drives is sent of the account: the other half of
// `frames.ts`. Each such kind has one view here, which every event bound for its socket passes
// (`areas/connections.ts`), so an event that nobody has listed for it never reaches it.

import type { SurfaceKind } from '@patch/auth';
import {
  DEFAULT_SHARED_SETTINGS,
  VOICE_APP_ALLOWED,
  VOICE_APP_FORBIDDEN,
  VOICE_APP_SETTINGS_KEYS,
  voiceAppSettings,
  voiceAppView,
  type SettingsChangedEvent,
  type SharedSettings,
  type WireEvent,
} from '@patch/wire';
import type { ConnectedSurface } from '../areas/connections.js';
import type { AuthedCaller } from './caller.js';

/** An event as one kind of surface is sent it, or null when it is not. */
export type SentView = (
  event: WireEvent,
  conn: Pick<ConnectedSurface, 'watchedChats' | 'followedChats'>,
) => object | null;

/** What a screen's page reads: how a call and dictation run there, and whether the owner trusts who speaks to it. */
const SCREEN_SETTINGS_KEYS = [
  ...VOICE_APP_SETTINGS_KEYS,
  'callSoundVolume',
  'deviceDictation',
  'voiceTrustedDevices',
] as const;

/** Every other setting reads as its default, since the page takes the settings whole. */
const screenSettings = (settings: SharedSettings): SharedSettings => ({
  ...DEFAULT_SHARED_SETTINGS,
  ...Object.fromEntries(SCREEN_SETTINGS_KEYS.map((key) => [key, settings[key]])),
});

/** Which provider keys the account holds, and nothing else of them: speech engines are picked by the keys that are set. */
export const keysHeld = ({ secrets }: Pick<SettingsChangedEvent, 'secrets'>) =>
  secrets.providerKeys.map(({ id, set }) => ({ id, set }));

/** What a screen is sent whichever chat it is about; anything else must be of a chat it has open. */
const SCREEN_EVENTS: ReadonlySet<string> = new Set([
  ...VOICE_APP_ALLOWED.events,
  'change.result',
  'chat.speak',
]);

const screenView: SentView = (event, { watchedChats }) => {
  if (event.type === 'auth.ok') {
    const { serverMove: _move, ...ok } = event;
    return { ...ok, hosts: ok.hosts.map((host) => ({ ...host, accounts: [] })) };
  }
  if (event.type === 'settings.changed') {
    const { type, version, settings } = event;
    const secrets = { claude: [], codex: [], providerKeys: keysHeld(event) };
    return { type, version, settings: screenSettings(settings), secrets, hosts: [] };
  }
  if (SCREEN_EVENTS.has(event.type)) return event;
  if (event.type === 'chat.error' && event.error.code === VOICE_APP_FORBIDDEN.error) return event;
  const ofOpenChat =
    event.type.startsWith('chat.') &&
    'chatId' in event &&
    typeof event.chatId === 'string' &&
    watchedChats.has(event.chatId);
  return ofOpenChat ? event : null;
};

const VIEWS: Partial<Record<SurfaceKind, SentView>> = {
  'voice-app': (event, conn) => voiceAppView(event, conn.followedChats),
  screen: screenView,
};
const SETTINGS: Partial<Record<SurfaceKind, (settings: SharedSettings) => object>> = {
  'voice-app': voiceAppSettings,
  screen: screenSettings,
};

/** The view a kind of surface is held to; undefined for one that is sent everything. */
export const sentView = (kind: SurfaceKind): SentView | undefined => VIEWS[kind];

/** The same for the settings a caller reads. */
export const settingsSentTo = (caller: AuthedCaller) =>
  'surfaceKind' in caller ? SETTINGS[caller.surfaceKind] : undefined;
