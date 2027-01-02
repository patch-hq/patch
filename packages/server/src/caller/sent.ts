// What a surface that is not an app a person drives is given of the account: the other half of
// `frames.ts`. Each such kind has one view here, for its socket (`areas/connections.ts`) and for the
// rows and settings it reads over REST. An event nobody has listed for it never reaches it, and
// neither does a field: `sent-fields.ts` names those of a host, a call, a chat and the settings.

import type { SurfaceKind } from '@patch/auth';
import {
  EMPTY_SHARED_SECRETS,
  VOICE_APP_FORBIDDEN,
  type AuthOkHost,
  type SettingsChangedEvent,
  type SharedSettings,
  type WireEvent,
  type WireEventType,
} from '@patch/wire';
import type { ConnectedSurface } from '../areas/connections.js';
import { heldSettingsView } from '../shared-settings/held.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import { isPersonsApp, type KnownCaller } from './caller.js';
import {
  callRecord,
  hostReport,
  hostRow,
  pick,
  screenRow,
  screenSettings,
  voiceRow,
  voiceSettings,
  type ChatRow,
  type HostReport,
} from './sent-fields.js';

type OpenChats = Pick<ConnectedSurface, 'watchedChats' | 'followedChats'>;

/** An event as one surface is sent it, or null when it is not. */
export type SentView = (event: WireEvent, conn: OpenChats) => object | null;

type EventOf<T extends WireEventType> = Extract<WireEvent, { type: T }>;
/** The events a kind of surface is sent whichever chat they are about, each cut to the fields it is given. */
type Cuts = { readonly [T in WireEventType]?: (event: EventOf<T>) => object };

const only =
  <E extends { type: string }>(...keys: (keyof E)[]) =>
  (event: E): object =>
    pick(event, ['type', ...keys]);

/** Which provider keys the account holds, and nothing else of them: speech engines are picked by the keys that are set. */
export const keysHeld = ({ secrets }: Pick<SettingsChangedEvent, 'secrets'>) =>
  secrets.providerKeys.map(({ id, set }) => ({ id, set }));

const SHARED: Cuts = {
  'auth.ok': (event) => ({
    ...pick(event, [
      'type',
      'accountId',
      'surfaceId',
      'webBundleHash',
      'protocol',
      'serverVersion',
      'accountFeed',
      'changes',
      'draftEditTimes',
    ]),
    hosts: event.hosts.map(hostRow),
  }),
  'auth.revoked': only('reason'),
  'auth.expired': only('reason', 'protocol'),
  'surface.heartbeat_ack': only(),
  'feed.reset': only('feedPos'),
  'chats.moved': only('count'),
  'chat.stopped': only('chatId', 'reason', 'turnId', 'cause', 'stoppedBy'),
  'host.online': only('hostId'),
  'host.offline': only('hostId', 'reason'),
  'host.host': (event) => ({ type: event.type, ...hostReport(event) }),
  'host.removed': only('hostId'),
  'call.set': (event) => ({
    ...pick(event, ['type', 'hostId']),
    records: event.records.map(callRecord),
  }),
  'call.record': ({ type, record }) => ({ type, record: callRecord(record) }),
  // The answer to a change it sent itself: without it a refused one waits for ever.
  'change.result': only('id', 'outcome', 'message'),
  'call.ack': only('requestId'),
  'call.refused': only('callId', 'chatId', 'message'),
  'call.surface_gone': only('surfaceId'),
  'device.log_request': only('requestId', 'sinceMs'),
};

const VOICE: Cuts = {
  ...SHARED,
  'chat.spawned': only('chatId', 'hostId', 'folder', 'feedPos'),
  'chat.state': voiceRow,
};

const SCREEN: Cuts = {
  ...SHARED,
  'chat.spawned': only(
    'chatId',
    'hostId',
    'folder',
    'feedPos',
    'parentChatId',
    'parentChatName',
    'subagentOf',
    'jobId',
    'model',
  ),
  'chat.state': screenRow,
  'chat.speak': only('callId', 'chatId', 'message'),
  'settings.changed': (event) => ({
    ...pick(event, ['type', 'version']),
    settings: screenSettings(event.settings),
    secrets: { claude: [], codex: [], providerKeys: keysHeld(event) },
    hosts: [],
  }),
};

/** A chat's thread, which a surface with that chat open is there to show: sent as it is. */
const THREAD: ReadonlySet<WireEventType> = new Set([
  'chat.message',
  'chat.input_ack',
  'chat.message_delta',
  'chat.tool_call',
  'chat.tool_result',
  'chat.provider_context',
  'chat.context',
  'chat.judge_ruling',
  'chat.note',
  'chat.permission_request',
  'chat.permission_expiry_update',
  'chat.permission_response',
  'chat.artifact',
  'chat.tool_run_summary',
  'chat.voice_handoff',
  'chat.running',
  'chat.queued',
  'chat.dequeued',
  'chat.queue_refused',
  'chat.branches',
  'chat.error',
  'chat.history',
]);

const viewOf =
  (cuts: Cuts, openChats: (conn: OpenChats) => ReadonlySet<string> | undefined): SentView =>
  (event, conn) => {
    const cut = cuts[event.type] as ((event: WireEvent) => object) | undefined;
    if (cut) return cut(event);
    // Its own refusal, which names whatever chat it asked about.
    if (event.type === 'chat.error' && event.error.code === VOICE_APP_FORBIDDEN.error) return event;
    const ofOpenChat =
      THREAD.has(event.type) &&
      'chatId' in event &&
      typeof event.chatId === 'string' &&
      openChats(conn)?.has(event.chatId) === true;
    return ofOpenChat ? event : null;
  };

interface Given {
  sent: SentView;
  settings: (settings: SharedSettings) => object;
  chatRow: (row: ChatRow) => object;
}

const GIVEN: Partial<Record<SurfaceKind, Given>> = {
  // The chat Patch Voice follows is the one it is calling.
  'voice-app': {
    sent: viewOf(VOICE, (conn) => conn.followedChats),
    settings: voiceSettings,
    chatRow: voiceRow,
  },
  screen: {
    sent: viewOf(SCREEN, (conn) => conn.watchedChats),
    settings: screenSettings,
    chatRow: screenRow,
  },
};

/** Claude Code's servers by name: how one is started or reached can hold a secret. */
const withoutMcpTargets = <H extends Pick<HostReport, 'claudeMcp'>>(host: H): H => ({
  ...host,
  claudeMcp: host.claudeMcp.map((entry) => pick(entry, ['name', 'origin', 'on', 'problem'])),
});
const rowWithoutMcpTargets = (row: AuthOkHost): AuthOkHost => ({
  ...row,
  host: row.host && withoutMcpTargets(row.host),
});

/** A terminal, or a copy of an app's credential: the account's, less what only a person acts on. */
const withoutAPerson: SentView = (event) => {
  switch (event.type) {
    case 'signin.requested':
    case 'signin.resolved':
      return null;
    case 'host.host':
      return withoutMcpTargets(event);
    case 'auth.ok':
      return { ...event, hosts: event.hosts.map(rowWithoutMcpTargets) };
    case 'settings.changed':
      return heldSettingsView(event, EMPTY_SHARED_SECRETS);
    default:
      return event;
  }
};

/** The view a surface's socket is held to; undefined for an app a person drives, which is sent everything. */
export const sentView = (
  surface: Pick<ConnectedSurface, 'surfaceId' | 'surfaceKind' | 'unproved'>,
): SentView | undefined =>
  GIVEN[surface.surfaceKind]?.sent ?? (isPersonsApp(surface) ? undefined : withoutAPerson);

const givenTo = (caller: KnownCaller): Given | undefined =>
  'surfaceKind' in caller ? GIVEN[caller.surfaceKind] : undefined;
/** The account's settings as a caller reads them: with the secrets in them only for a person at their own app. */
export const settingsReadBy = (
  caller: KnownCaller,
  settings: Pick<SharedSettingsService, 'changedEvent' | 'heldView'>,
): SettingsChangedEvent =>
  'surfaceKind' in caller && isPersonsApp(caller) ? settings.changedEvent() : settings.heldView();
/** The cut of those a kind of surface is held to, and the same for a chat's row. */
export const settingsSentTo = (caller: KnownCaller) => givenTo(caller)?.settings;
export const chatRowSentTo = (caller: KnownCaller) => givenTo(caller)?.chatRow;
export const hostRowSentTo = (caller: KnownCaller) => (row: AuthOkHost) =>
  givenTo(caller) ? hostRow(row) : row;
