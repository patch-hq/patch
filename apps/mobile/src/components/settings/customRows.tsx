// The components behind the settings the definition marks custom or local, one per id. The type
// makes the compiler report a setting this app shows but has no component for, and a component
// for one it does not show.

import React from 'react';
import type { CustomIdsFor } from '@patch/wire/settings';
import {
  AccountConnection,
  AccountDetails,
  AccountDevice,
  AccountHandover,
} from './AccountSections';
import { AccessFiles, AccessFolders, AccessScreens } from './AccessRows';
import { AcpAccounts, ProviderAccounts } from './ProviderAccounts';
import { BackgroundAccount, SmallJobModels } from './ChatsSection';
import { ClaudeSettingsJson } from './ClaudeSettingsSection';
import { ComputerUseList } from './ComputerUseSection';
import { DeviceLink, DevicesList } from './devices/DevicesList';
import { DictationEngines, DictationTidy } from './DictationRows';
import { DirectCallSetup, FluxEager } from './DirectCallsSection';
import { FullScreenRing } from './FullScreenRing';
import { HooksList } from './HooksSection';
import { IssueReporting } from './IssueReporting';
import { HostAdd, HostsList } from './HostsSection';
import { IdentityCloudflare, IdentityStatus } from './AgentIdentitySection';
import { ManagerFinishedStatus, ManagerAuto, ManagerHome, ManagerSession } from './ManagerRows';
import { ClaudeMcpGroups } from './mcp/ClaudeMcpGroups';
import { McpBuiltin } from './mcp/McpBuiltin';
import { McpServers } from './mcp/McpServers';
import { MeetingEngineKeys } from './MeetingEngineKeys';
import { MemoriesBrowser } from './MemoriesSection';
import { ModelEndpoints } from './ModelEndpoints';
import {
  NotificationsBlocked,
  NotificationsDevices,
  NotificationsMaster,
} from './NotificationsSection';
import { PromptsEditor } from './PromptsPage';
import { ReadAloudSpeed, ReadAloudVoice } from './ReadAloudRows';
import { ProviderKeys } from './ProviderKeys';
import { ProviderOwnSettings } from './ProviderOwnSettings';
import { ReportProblem } from './ReportProblemSection';
import { ScreensSection } from './devices/Screens';
import { ServerInfoRows, ServerMoveRow } from './ServerSection';
import { SessionHistory } from './SessionHistoryRows';
import { TvSection } from './devices/Tv';
import { TtsDeepInfraModel, TtsElevenLabsModel, TtsVoice } from './SpokenSpeech';
import {
  ExitLog,
  PhoneRow,
  ReleaseChannel,
  ShareCrashReports,
  UpdatesHosts,
  UpdatesStatus,
  UpdaterLog,
} from './VersionSection';
import { VoiceAgent } from './VoiceAgentSection';
import { VoiceDevicesRows } from './devices/VoiceDevices';
import { VoiceOnlyAppSection } from './VoiceOnlyAppSection';
import { SpeakersRows } from './VoiceProfilesSection';
import { VoiceUsage } from './VoiceUsage';
import { CallSoundVolume } from './CallSoundVolume';

const Updates = (): React.ReactElement => <UpdatesStatus />;

export type PhoneCustomId = CustomIdsFor<'phone'>;

export const CUSTOM_ROWS: { [K in PhoneCustomId]: React.ComponentType } = {
  'providers-accounts': ProviderAccounts,
  'model-endpoints': ModelEndpoints,
  'acp-agents': AcpAccounts,
  'server-info': ServerInfoRows,
  'server-move': ServerMoveRow,
  'hosts-list': HostsList,
  'host-add': HostAdd,
  'devices-list': DevicesList,
  'devices-link': DeviceLink,
  'devices-screens': ScreensSection,
  'devices-tv': TvSection,
  'provider-keys': ProviderKeys,
  'mcp-builtin': McpBuiltin,
  'mcp-servers': McpServers,
  'mcp-claude': ClaudeMcpGroups,
  'notifications-master': NotificationsMaster,
  'notifications-devices': NotificationsDevices,
  'notifications-os-blocked': NotificationsBlocked,
  'background-account-select': BackgroundAccount,
  'small-job-models-input': SmallJobModels,
  'session-history': SessionHistory,
  'access-screens': AccessScreens,
  'access-files': AccessFiles,
  'access-folders': AccessFolders,
  'read-aloud-voice': ReadAloudVoice,
  'read-aloud-rate': ReadAloudSpeed,
  'memories-browser': MemoriesBrowser,
  'prompts-editor': PromptsEditor,
  'manager-auto': ManagerAuto,
  'manager-home': ManagerHome,
  'manager-finished-status': ManagerFinishedStatus,
  'manager-session': ManagerSession,
  'voice-agent': VoiceAgent,
  'direct-call-setup': DirectCallSetup,
  'flux-eager': FluxEager,
  'voice-devices': VoiceDevicesRows,
  'voice-profiles': SpeakersRows,
  'call-full-screen-ring': FullScreenRing,
  'voice-usage': VoiceUsage,
  'call-sound-volume': CallSoundVolume,
  'voice-only-app': VoiceOnlyAppSection,
  'tts-voice': TtsVoice,
  'tts-deepinfra-model': TtsDeepInfraModel,
  'tts-elevenlabs-model': TtsElevenLabsModel,
  'dictation-engines': DictationEngines,
  'dictation-tidy': DictationTidy,
  'meeting-engine-keys': MeetingEngineKeys,
  'provider-own-settings': ProviderOwnSettings,
  'claude-settings-json': ClaudeSettingsJson,
  'hooks-list': HooksList,
  'computer-hosts': ComputerUseList,
  'identity-status': IdentityStatus,
  'identity-cloudflare': IdentityCloudflare,
  'updates-status': Updates,
  'release-channel': ReleaseChannel,
  'updates-hosts': UpdatesHosts,
  'updates-phone': PhoneRow,
  'updates-exit-log': ExitLog,
  'updates-updater-log': UpdaterLog,
  'issue-reporting': IssueReporting,
  'share-crash-reports': ShareCrashReports,
  'report-problem': ReportProblem,
  'account-device': AccountDevice,
  'account-details': AccountDetails,
  'account-connection': AccountConnection,
  'account-handover': AccountHandover,
};

/** Custom rows that are a card or cards of their own, so the page does not wrap them in one. */
export const OWN_CARD: ReadonlySet<PhoneCustomId> = new Set<PhoneCustomId>([
  'providers-accounts',
  'acp-agents',
  'model-endpoints',
  'mcp-builtin',
  'mcp-servers',
  'mcp-claude',
  'access-screens',
  'access-files',
  'access-folders',
  'hooks-list',
  'computer-hosts',
  'memories-browser',
  'prompts-editor',
  'report-problem',
]);
