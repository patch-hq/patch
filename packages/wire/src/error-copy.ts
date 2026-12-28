// The one owner of error wording (spec/14 § Toasts, spec/15 § Toasts).
//
// Every user-facing error title — the bold line of a toast, the one-line
// headline of an inline failure — is made here, and only here. A call site
// cannot invent one: `pushError` takes an `ErrorTitle`, and an `ErrorTitle`
// can only come out of this module (its brand is a symbol this file does not
// export), so a raw `err.message` or a template literal does not type-check.
//
// House style: a short label, not a sentence. "Archive failed", "Host
// offline", "Not signed in", "Couldn’t load chats". Four words at most, no
// full stop, contractions, nothing about internals. The raw code or message
// the failure carried goes in the toast's detail line, never the title.
//
// NO FALLBACK: an unrecognised code never becomes the title and is never
// dropped — the site's generic label stands in the title and the original
// code + message travels as the detail.

declare const titleBrand: unique symbol;

/** A user-facing error title. Only this module makes one. */
export interface ErrorTitle {
  readonly [titleBrand]: true;
  readonly text: string;
}

function title(text: string): ErrorTitle {
  return { text } as unknown as ErrorTitle;
}

/**
 * Verbs for the "<Verb> failed" titles. Closed: add one here, in house style,
 * rather than passing a string at a call site.
 */
const FAILED_VERBS = [
  'archive',
  'unarchive',
  'delete',
  'rename',
  'pin',
  'unpin',
  'hide',
  'show',
  'snooze',
  'unsnooze',
  'restore',
  'revoke',
  'remove',
  'save',
  'search',
  'send',
  'share',
  'copy',
  'paste',
  'stop',
  'edit',
  'create',
  'update',
  'run',
  'mark done',
  'mark read',
  'mark unread',
  'reject',
  'promote',
  'unqueue',
  'upload',
  'attach',
  'annotate',
  'photo',
  'transcription',
  'dictation',
  'read aloud',
  'voice note',
  'permission',
  'switch track',
  'move',
  'download',
  'install',
  'sign-in',
  'check-in',
  'set goal',
  'draft goal',
  'clear goal',
  'set reminder',
  'trust folder',
  'untrust folder',
  'clear reminder',
  'clear snooze',
  'clear context',
  'start loop',
  'stop loop',
  'start batch',
  'drop from batch',
  'end batch',
  'dismiss wake',
  'save wake',
  'update tasks',
  'replace host',
  'check host',
  'move Manager',
  'clear session',
  'add task',
  'switch model',
  'call response',
  'full screen',
  'screenshot',
  'timer',
  'dismiss',
  'set up',
  'convert',
  'open',
  'sign out',
  'change screen control',
  'open System Settings',
  'export',
  'load',
  'toggle',
  'save settings',
] as const;

export type FailedVerb = (typeof FAILED_VERBS)[number];

/** Whether `s` is one of the verbs `errorCopy.failed` knows. */
export function isFailedVerb(s: string): s is FailedVerb {
  return (FAILED_VERBS as readonly string[]).includes(s);
}

/** Fixed titles. Keyed so a call site names a meaning, not a wording. */
const TITLES = {
  // Connection and sign-in.
  notConnected: 'Not connected',
  hostOffline: 'Host offline',
  hostNotAnswering: 'Host not answering',
  hostRefused: 'Host refused',
  badRequest: 'Request not valid',
  hostNotFound: 'Host not found',
  hostUnnamed: 'Host has no name',
  versionMismatch: 'Versions out of step',
  serverTooOld: 'Server out of date',
  notSignedIn: 'Not signed in',
  signedOut: 'Signed out',
  pairingLinkUsed: 'Pairing link already used',
  pairingLinkRefused: 'Pairing link refused',
  pairingLinkExpired: 'Pairing link expired',
  pairingLinkUnchecked: 'Couldn’t check link',
  notAllowed: 'Not allowed',
  accountDisconnected: 'Account disconnected',
  noAccountKey: 'No account key',
  // Things that are gone.
  folderNotFound: 'Folder not found',
  chatNotFound: 'Chat not found',
  noModelList: 'No model list',
  noModelAvailable: 'No model available',
  noHostOnline: 'No host online',
  noEarlierMessage: 'Nothing to retry',
  // What to choose.
  chooseHost: 'Choose a host',
  chooseModel: 'Choose a model',
  chooseFolder: 'Choose a folder',
  chooseTime: 'Choose a time',
  // Loading.
  loadChatsFailed: 'Couldn’t load chats',
  loadProjectsFailed: 'Couldn’t load projects',
  loadSettingsFailed: 'Couldn’t load settings',
  loadToolsFailed: 'Couldn’t load tool switches',
  loadModelsFailed: 'Couldn’t load models',
  loadListFailed: 'Couldn’t load list',
  loadFilesFailed: 'Couldn’t load files',
  loadSkillsFailed: 'Couldn’t load skills',
  openSkillFailed: 'Couldn’t open skill',
  loadJobsFailed: 'Couldn’t load jobs',
  // Saving.
  settingsNotSaved: 'Couldn’t save settings',
  draftNotSaved: 'Draft not saved',
  draftNotSavedToServer: 'Draft not synced',
  draftReplaced: 'Draft replaced by a newer edit',
  // Starting and opening.
  chatNotStarted: 'Couldn’t start chat',
  chatNotCreated: 'Couldn’t create chat',
  chatNotDuplicated: 'Couldn’t duplicate chat',
  folderNotOpened: 'Couldn’t open folder',
  folderNotCreated: 'Couldn’t create folder',
  linkedChatFailed: 'Linked chat failed',
  jobNotRun: 'Couldn’t run job',
  padNotCreated: 'Couldn’t create pad',
  // Voice, calls and capture.
  callNotStarted: 'Couldn’t start call',
  callNotSwitched: 'Couldn’t switch call',
  callFailed: 'Call failed',
  cameraOff: 'Camera off',
  videoFailed: 'Video failed',
  videoUnavailable: 'Video unavailable',
  cameraFailed: 'Camera failed',
  micFailed: 'Microphone failed',
  recordingFailed: 'Recording failed',
  nothingRecorded: 'Nothing recorded',
  noRoomToRecord: 'No space to record',
  meetingAudioDropped: 'Meeting audio dropped',
  noteAtLongest: 'Note at its longest',
  nothingHeard: 'Nothing heard',
  tooShort: 'Too short',
  liveTranscriptOff: 'Live transcript off',
  wordsInNewDraft: 'Saved to new draft',
  dictationBusy: 'Still transcribing',
  readyChipOff: 'Live Update off',
  readyChipFailed: 'Ready chip failed',
  readyWidgetFailed: 'Unread widget failed',
  terminalFailed: 'Terminal failed',
  fileEditorFailed: 'File editor failed',
  couldntOpen: 'Couldn’t open page',
  connectionSetupFailed: 'Connection setup failed',
  speakerNamesOff: 'No speaker names',
  meetingNotStarted: 'Couldn’t start meeting',
  meetingNotResumed: 'Couldn’t resume meeting',
  speechModelFailed: 'Speech model failed',
  speechKeyFailed: 'Couldn’t save key',
  micListFailed: 'Couldn’t list microphones',
  // What the host says went wrong on an audio session (audio-errors.ts).
  voiceCouldntStart: 'Voice couldn’t start',
  voiceTimedOut: 'Voice timed out',
  voiceBusy: 'Voice is busy',
  voiceFailed: 'Voice failed',
  voiceNotSetUp: 'Voice not set up',
  voiceNotInstalled: 'Voice not installed',
  voiceSettingUnavailable: 'Setting not available',
  voiceToolFailed: 'Voice tool failed',
  cantHearYou: 'Can’t hear you',
  cantSpeak: 'Can’t speak',
  micSilent: 'Microphone silent',
  geminiFailed: 'Gemini failed',
  openaiFailed: 'OpenAI failed',
  elevenlabsFailed: 'ElevenLabs failed',
  localVoiceFailed: 'Local voice failed',
  updateNeeded: 'Update needed',
  callEnded: 'Call ended',
  callDropped: 'Call dropped',
  toolsUnavailable: 'Tools unavailable',
  outOfCredits: 'Out of credits',
  costLimitReached: 'Cost limit reached',
  videoNotSupported: 'Video not supported',
  // Switching.
  modelNotSwitched: 'Model not switched',
  effortNotSwitched: 'Effort not switched',
  accountNotSwitched: 'Account not switched',
  modeNotSwitched: 'Approval mode not switched',
  effortUnavailable: 'No effort levels',
  // Input that needs fixing.
  nameNeeded: 'Name needed',
  scheduleNeeded: 'Schedule needed',
  scheduleUnreadable: 'Couldn’t read schedule',
  appendNeedsContinue: 'Append needs continue',
  promptNeeded: 'Prompt needed',
  textNeeded: 'Message needs text',
  invalidValue: 'Invalid value',
  invalidCommand: 'Invalid command',
  notFoundMatch: 'No match',
  severalMatches: 'Several matches',
  unknownLevel: 'Unknown level',
  // Messages.
  notSent: 'Not sent',
  notDelivered: 'Not delivered',
  messageGone: 'Message gone',
  messageSent: 'Already sent',
  messageBlocked: 'Message blocked',
  queueRefused: 'Not queued',
  // The rest.
  cantCallDirect: 'Can’t call direct',
  backForwardBlocked: 'Can’t go back',
  layoutUnreadable: 'Tabs reset',
  pageNotFound: 'Page not found',
  noUnread: 'No unread chats',
  padNoNoteBox: 'No note box open',
  dictationFailed: 'Dictation failed',
  noRecentDiff: 'No recent diff',
  timeInPast: 'Time in the past',
  keepDictatingOff: 'Can’t keep dictating',
  cantAttach: 'Can’t attach files',
  loopIncomplete: 'Loop incomplete',
  modelNotFound: 'Model not found',
  localHostFailed: 'Couldn’t read local host',
  noLocalHost: 'No local host',
  noChatFocused: 'No chat focused',
  favouritesNotSaved: 'Favourites not saved',
  pushFailed: 'Notifications failed',
  idleDetectionFailed: 'Idle detection failed',
  usageRefreshFailed: 'Usage refresh failed',
  phoneControlFailed: 'Phone control failed',
  meetingAudioNotSent: 'Meeting audio not sent',
  meetingAudioStopped: 'System audio stopped',
  meetingPermissions: 'Couldn’t check permissions',
  settingsNotLoadedYet: 'Settings not loaded',
} as const satisfies Record<string, string>;

export type TitleKey = keyof typeof TITLES;

/** A named next step a failure can offer. The surface supplies what it does. */
export type ErrorStep =
  | 'settings'
  | 'retry'
  | 'voice-settings'
  | 'set-up-voice'
  | 'mic-settings'
  | 'report-problem';

export const STEP_LABEL: Record<ErrorStep, string> = {
  settings: 'Settings',
  retry: 'Retry',
  'voice-settings': 'Voice settings',
  'set-up-voice': 'Set up voice',
  'mic-settings': 'Microphone settings',
  'report-problem': 'Report a problem',
};

/** Where a coded failure happened: the same code can want a different title. */
export type ErrorSite = 'models' | 'spawn' | 'browse' | 'host';

export interface HumanError {
  title: ErrorTitle;
  /** The original code + message, for the detail line. '' when there was none. */
  detail: string;
  /** The next step to offer as the toast's action, when there is one. */
  step: ErrorStep | null;
}

interface Copy {
  title: TitleKey;
  /** Overrides `title` when the failure blocked a spawn. */
  onSpawn?: TitleKey;
  step?: ErrorStep;
}

// Ordered: the first code found in the failure wins. Matching is by substring
// because the code arrives sometimes as the whole string, sometimes embedded in
// a longer message.
const CODES: ReadonlyArray<readonly [string, Copy]> = [
  ['oauth_unavailable', { title: 'notSignedIn', step: 'settings' }],
  ['unauthenticated', { title: 'notSignedIn', step: 'settings' }],
  ['account_not_found', { title: 'accountDisconnected', step: 'settings' }],
  ['no_model_catalogue', { title: 'noModelList', onSpawn: 'chooseModel' }],
  ['no_machine_chosen', { title: 'chooseHost' }],
  ['daemon_timeout', { title: 'hostNotAnswering' }],
  ['host_offline', { title: 'hostOffline' }],
  ['unknown_host', { title: 'hostNotFound' }],
  ['folder_not_found', { title: 'folderNotFound' }],
  ['chat_not_found', { title: 'chatNotFound' }],
  ['bad_client_frame', { title: 'badRequest' }],
];

// An unrecognised code is never the title — it goes in the detail alone.
const GENERIC: Record<ErrorSite, TitleKey> = {
  models: 'loadModelsFailed',
  spawn: 'chatNotStarted',
  browse: 'folderNotOpened',
  host: 'hostRefused',
};

export const errorCopy = {
  /** "Archive failed". The thrown message travels as the detail. */
  failed(verb: FailedVerb): ErrorTitle {
    return title(`${verb.charAt(0).toUpperCase()}${verb.slice(1)} failed`);
  },
  /** A fixed title by meaning. */
  title(key: TitleKey): ErrorTitle {
    return title(TITLES[key]);
  },
  /**
   * Turn a coded failure into a short title plus its keepable detail.
   *
   * `code` is the machine-readable code where the caller has one separately
   * (a `chat.error`'s `errorCode`, a REST body's `error`); `message` is the
   * prose that came with it. Either may be absent.
   */
  fromCode(
    failure: { code?: string | undefined; message?: string | undefined },
    site: ErrorSite,
  ): HumanError {
    const code = (failure.code ?? '').trim();
    const message = (failure.message ?? '').trim();
    const detail =
      code !== '' && message !== '' && code !== message ? `${code}: ${message}` : code || message;
    const haystack = `${code} ${message}`;
    for (const [needle, copy] of CODES) {
      if (haystack.includes(needle)) {
        const key = (site === 'spawn' && copy.onSpawn) || copy.title;
        return { title: title(TITLES[key]), detail, step: copy.step ?? null };
      }
    }
    return { title: title(TITLES[GENERIC[site]]), detail, step: null };
  },
} as const;

/**
 * The detail line: the raw code or message on ONE line (the surface shows the
 * full text on hover). Null when there is nothing to show.
 */
export function errorDetailLine(raw: string | undefined | null): string | null {
  if (raw === undefined || raw === null) return null;
  const line = raw.replace(/\s+/g, ' ').trim();
  return line === '' ? null : line;
}

/** The `code` a server answer carries when the thing asked about does not exist (with status 404). A bare 404 may be a proxy's, so it is never read as this. */
export const NOT_FOUND_CODE = 'not_found';
