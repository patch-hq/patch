// The fields Patch Voice and a screen are given of the account (`sent.ts` says of which events). A
// field that is not named here never reaches either.

import {
  DEFAULT_AUTO_JOBS,
  DEFAULT_SHARED_SETTINGS,
  QUESTION_EXPIRY_SECONDS_DEFAULT,
  type AuthOkHost,
  type HostInfoEvent,
  type SharedSettings,
  type WireEvent,
} from '@patch/wire';

export const pick = <T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): Pick<T, K> =>
  Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  ) as Pick<T, K>;

// ---- Hosts ----

export type HostReport = Omit<HostInfoEvent, 'type'>;

/** What a call, dictation and a host's name on the page are drawn from. */
const HOST_SHOWN = [
  'hostId',
  'hostName',
  'platform',
  'arch',
  'hostVersion',
  'compat',
  'components',
  'ttsBackend',
  'ttsVoices',
  'voiceCatalog',
  'voiceLocal',
] as const satisfies readonly (keyof HostReport)[];

type RequiredOf<T> = { [K in keyof T as undefined extends T[K] ? never : K]: T[K] };
/** What else a surface refuses a host's report without, saying nothing of the host. */
const HOST_BLANK: Omit<RequiredOf<HostReport>, (typeof HOST_SHOWN)[number]> = {
  updateAvailable: false,
  permissionModeDefault: 'default',
  backends: [],
  voiceUsage: {
    monthUsd: 0,
    monthCalls: 0,
    allUsd: 0,
    allCalls: 0,
    monthTokens: 0,
    allTokens: 0,
    monthSubscriptionTokens: 0,
    allSubscriptionTokens: 0,
    monthCredits: 0,
    allCredits: 0,
  },
  autoJobs: DEFAULT_AUTO_JOBS,
  questionExpiry: false,
  questionExpirySeconds: QUESTION_EXPIRY_SECONDS_DEFAULT,
  harnessMemoryEnabled: false,
  claudeMcp: [],
  keepAwakeOnAc: false,
  mcpTools: {},
};

export const hostReport = (host: HostReport): HostReport => ({
  ...HOST_BLANK,
  ...pick(host, HOST_SHOWN),
});

export const hostRow = (row: AuthOkHost): AuthOkHost => ({
  ...pick(row, ['hostId', 'online', 'lastSeenAt', 'registeredName']),
  host: row.host && hostReport(row.host),
  accounts: [],
});

// ---- Calls ----

/** A call without the words an agent rang with. */
export const callRecord = (record: Extract<WireEvent, { type: 'call.record' }>['record']) =>
  pick(record, [
    'callId',
    'kind',
    'chatId',
    'state',
    'pauseReason',
    'endReason',
    'autoAnswer',
    'surfaceId',
    'surfaceKind',
    'sessionId',
    'startedAt',
    'readFrom',
    'lostAt',
    'rev',
  ]);

// ---- Chats ----

/** A chat in Patch Voice's list: who and where it is, and its state. */
const VOICE_ROW = [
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

/** What a screen's list and thread add: the words under a chat's name, and what its badge is worked out from. */
const SCREEN_ROW = [
  ...VOICE_ROW,
  'preview',
  'lastMessagePreview',
  'lastSeq',
  'lastMessageSeq',
  'readSeq',
  'subagentOf',
  'jobId',
  'model',
  'chatStatus',
  'statusSummary',
  'statusKind',
  'statusDeclared',
  'backgroundTasks',
  'runningAgents',
  'pendingWake',
  'goalSet',
  'waitingForWakeSince',
] as const;

/** A chat's REST row or its `chat.state`, which say the same of it. */
export interface ChatRow {
  chatId: string;
  chatStatus?: { state: string; since: number } | null | undefined;
}

const rowOf = (row: object, keys: readonly string[]): object =>
  pick(row as Record<string, unknown>, ['type', ...keys]);

/** The status is its state and when it began; the reason, message and limit text stay out. */
export const voiceRow = (row: ChatRow): object => ({
  ...rowOf(row, VOICE_ROW),
  ...(row.chatStatus && { chatStatus: pick(row.chatStatus, ['state', 'since']) }),
});
export const screenRow = (row: ChatRow): object => rowOf(row, SCREEN_ROW);

// ---- Settings ----

/** The settings a call reads: how it is placed, spoken, heard and priced, and the app's address. */
const VOICE_SETTINGS = [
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
] as const satisfies readonly (keyof SharedSettings)[];

export const voiceSettings = (settings: SharedSettings): object => pick(settings, VOICE_SETTINGS);

/** What a screen's page reads: how a call and dictation run there, and whether the owner trusts who speaks to it. */
const SCREEN_SETTINGS = [
  ...VOICE_SETTINGS,
  'callSoundVolume',
  'deviceDictation',
  'voiceTrustedDevices',
] as const satisfies readonly (keyof SharedSettings)[];

/** Every other setting reads as its default, since the page takes the settings whole. */
export const screenSettings = (settings: SharedSettings): SharedSettings => ({
  ...DEFAULT_SHARED_SETTINGS,
  ...pick(settings, SCREEN_SETTINGS),
});
