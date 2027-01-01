// The bespoke components of Settings: every custom or local entry the definition
// lists for the web and desktop apps, by id. The type makes tsc fail for a missing
// component and for one the definition does not ask for. `{ group }` marks a
// component that draws its own card and label.

import type { ComponentType, JSX } from 'react';
import type { CustomIdsFor } from '@patch/wire/settings';
import { AccountDetailsRows, AccountDeviceRow, AccountRemoteRow } from './AccountRows.js';
import { IssueReportingGroups } from './BugReportsRows.js';
import { BackgroundAccountRow, GroupSortRow, SmallJobModelsRow } from './ChatsRows.js';
import { AccessFilesRows, AccessFoldersRows, AccessScreensRows } from './AccessRows.js';
import { ComputerUseGroups } from './ComputerUseGroups.js';
import { DevicesListRows, ScreensGroup } from './DevicesRows.js';
import { DictateChordRow, DictationEnginesRows, DictationTidyRow } from './DictationRows.js';
import { FluxEagerRow, DirectCallRows } from './DirectCallsGroup.js';
import { ConnectedAppsGroup } from './ConnectedApps.js';
import { HooksGroups } from './HooksGroups.js';
import { HostAddRow, HostsListRows } from './HostsRows.js';
import { IdentityCloudflareGroup, IdentityStatusRow } from './IdentityRows.js';
import {
  ManagerFinishedStatusRow,
  ManagerAutoRow,
  ManagerHomeRow,
  ManagerSessionRow,
} from './ManagerRows.js';
import { ClaudeMcpGroups } from './mcp/ClaudeMcpGroups.js';
import { McpBuiltinGroup } from './mcp/McpBuiltinGroup.js';
import { McpServersGroup } from './mcp/McpServersGroup.js';
import { MemoryBrowser } from './MemoriesRows.js';
import { MeetingEngineKeysRow, MeetingNamesRow } from './MeetingsRows.js';
import { ModelEndpoints } from './ModelEndpoints.js';
import {
  BrowserNotificationsRow,
  IdleDetectionRow,
  NotificationsDevicesRows,
  NotificationsMasterRow,
} from './NotificationsRows.js';
import { OpenAtLoginRow } from './OpenAtLoginRow.js';
import { PromptsEditor } from './PromptsGroups.js';
import { ProviderAccounts, AcpAgents } from './ProvidersRows.js';
import { ClaudeSettingsEditor, ProviderOwnSettings } from './ProviderSettingsGroups.js';
import { ReportProblemGroups } from './ReportProblemGroups.js';
import { ConnectionRows } from './ConnectionRows.js';
import { ServerInfoRows, ServerMoveRow } from './ServerRows.js';
import { SessionHistoryRow } from './SessionHistoryRows.js';
import { ProviderKeysRows } from './ServicesRows.js';
import { ShortcutsGroups } from './ShortcutsGroups.js';
import { SpeakersRows } from './SpeakersRows.js';
import { ThisMacInstall } from './ThisMacInstall.js';
import { TvGroup } from './TvGroup.js';
import { ReleaseChannelRow, UpdatesHostsRows, UpdatesStatusRows } from './UpdatesRows.js';
import { DeepInfraModelRow, ElevenLabsModelRow, VoiceAgentRows } from './VoiceAgentGroup.js';
import { VoiceDevicesRows } from './VoiceDevicesRows.js';
import { CallSoundVolumeRow, ReadAloudVoiceRow, TtsVoiceRow, VoiceUsageRows } from './VoiceRows.js';

type Custom = ComponentType | { group: ComponentType };

const speechModel = (): JSX.Element => <ElevenLabsModelRow use="speech" />;

export const CUSTOM_ROWS = {
  'providers-accounts': { group: ProviderAccounts },
  'model-endpoints': { group: ModelEndpoints },
  'acp-agents': { group: AcpAgents },

  'server-info': ServerInfoRows,
  'server-move': { group: ServerMoveRow },
  'server-connection': ConnectionRows,

  'hosts-list': HostsListRows,
  'host-add': { group: HostAddRow },
  'host-this-mac': { group: ThisMacInstall },
  'open-at-login': OpenAtLoginRow,

  'devices-list': DevicesListRows,
  'devices-screens': { group: ScreensGroup },
  'devices-tv': { group: TvGroup },

  'provider-keys': ProviderKeysRows,

  'mcp-builtin': { group: McpBuiltinGroup },
  'mcp-servers': { group: McpServersGroup },
  'mcp-claude': { group: ClaudeMcpGroups },

  'notifications-master': NotificationsMasterRow,
  'notifications-devices': NotificationsDevicesRows,
  'browser-notifications': BrowserNotificationsRow,
  'idle-detection': IdleDetectionRow,

  'background-account-select': BackgroundAccountRow,
  'small-job-models-input': SmallJobModelsRow,
  'session-history': SessionHistoryRow,
  'group-sort-select': GroupSortRow,

  'memories-browser': { group: MemoryBrowser },
  'prompts-editor': { group: PromptsEditor },

  'manager-auto': ManagerAutoRow,
  'manager-home': ManagerHomeRow,
  'manager-finished-status': ManagerFinishedStatusRow,
  'manager-session': ManagerSessionRow,

  'voice-agent': VoiceAgentRows,
  'direct-call-setup': DirectCallRows,
  'flux-eager': FluxEagerRow,
  'voice-devices': VoiceDevicesRows,
  'voice-profiles': SpeakersRows,
  'voice-usage': VoiceUsageRows,
  'call-sound-volume': CallSoundVolumeRow,
  'tts-voice': TtsVoiceRow,
  'read-aloud-voice': ReadAloudVoiceRow,
  'tts-deepinfra-model': DeepInfraModelRow,
  'tts-elevenlabs-model': speechModel,

  'dictation-engines': DictationEnginesRows,
  'dictation-tidy': DictationTidyRow,
  'dictate-chord': DictateChordRow,

  'meeting-engine-keys': MeetingEngineKeysRow,
  'meeting-names-toggle': MeetingNamesRow,

  'provider-own-settings': { group: ProviderOwnSettings },
  'claude-settings-json': { group: ClaudeSettingsEditor },
  'hooks-list': { group: HooksGroups },
  'connected-apps': { group: ConnectedAppsGroup },
  'computer-hosts': { group: ComputerUseGroups },
  'access-screens': AccessScreensRows,
  'access-files': AccessFilesRows,
  'access-folders': AccessFoldersRows,

  'identity-status': IdentityStatusRow,
  'identity-cloudflare': { group: IdentityCloudflareGroup },

  'shortcuts-list': { group: ShortcutsGroups },

  'updates-status': UpdatesStatusRows,
  'release-channel': ReleaseChannelRow,
  'updates-hosts': UpdatesHostsRows,

  'issue-reporting': { group: IssueReportingGroups },
  'report-problem': { group: ReportProblemGroups },

  'account-device': AccountDeviceRow,
  'account-details': AccountDetailsRows,
  'account-remote': AccountRemoteRow,
} as const satisfies { [K in CustomIdsFor<'desktop'>]: Custom };
