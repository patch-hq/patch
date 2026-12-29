// Who may call each route: the one table. The key is the method and the Fastify
// route pattern; the value is the scopes that open it (a caller needs any one),
// or `'public'` for a route that takes no caller and checks the request itself:
// a signed link, a webhook secret, a pairing code, a socket that authenticates
// in its first frame, the diag token, static files, health.
//
// `'local'` is for the server's administrator, on the server's own machine with
// its local-admin secret. The authority checks both, and no agent may ask.
//
// An entry ending in `/*` also covers every route registered beneath it (the
// files of a static directory).
//
// A route that is not here stops the server from starting, so a new route is
// closed to everyone until its line is written. `host` is what a person at a
// host's own command line can do.
//
// A chat's agent may ask for any route here (spec/10 § Callers). A plain list
// of scopes is a part of Patch made for a person, which the agent asks for as
// that; `agent(scopes, stance)` says something else: `'open'`, `'never'`, or
// what the person is asked. A route that admits a host, or only a person, must say.

import type { CheckWhen } from '../check/guard.js';
import type { Scope } from './caller.js';
import {
  asItself,
  ordinaryRead,
  parentsOnly,
  tells,
  type AgentStance,
} from '../permissions/stance.js';
import {
  approveSignIn,
  changeAccounts,
  changeHook,
  changeKey,
  changeMemory,
  changeServer,
  changeSettings,
  changeTvBedtime,
  deviceToken,
  joinCode,
  pairDevice,
  refuseSignIn,
  reportBug,
  revoke,
  seeSignIns,
  switchBugReports,
} from '../permissions/subjects/account.js';
import {
  askInterface,
  changeArtifactData,
  changeChat,
  changeChats,
  changeDelegate,
  deleteTemplate,
  listChats,
  readChat,
  saveTemplate,
  sendToChat,
  sendToThread,
  snoozeChat,
  startChat,
  startDraft,
  stopChat,
  trustFolder,
  useCall,
} from '../permissions/subjects/chats.js';
import {
  browseFolder,
  callMcpTool,
  changeComponents,
  changeFolders,
  changeScreen,
  clearSessionHistory,
  createFile,
  createFolder,
  deleteFile,
  diagnoseDevice,
  readFile,
  readFileLists,
  makeFolder,
  readDeviceLog,
  readReportLog,
  readLog,
  removeComputer,
  renameComputer,
  renameFile,
  updateComputer,
  writeFile,
} from '../permissions/subjects/computers.js';
import {
  changeJob,
  createJob,
  editJob,
  jobOutsideAccess,
  listJobs,
  readJob,
  runJob,
} from '../permissions/subjects/jobs.js';
import {
  armWebhook,
  changeWebhook,
  createGroup,
  createWebhook,
  readJobRequests,
  readRequest,
  readRequests,
  readWebhook,
  readWebhooks,
} from '../permissions/subjects/webhooks.js';

/** A route with one of these scopes says what an agent may do there: a plain list would open it to an allowed one. */
export const STATED = ['host', 'person'] as const;

export interface AgentRoute {
  scopes: readonly Scope[];
  agent: AgentStance;
  /** A person's app calling this needs its device's check, when the check is required (`check/gate.ts`). */
  check?: CheckWhen;
}
export type RouteAccess =
  | readonly Exclude<Scope, (typeof STATED)[number]>[]
  | AgentRoute
  | 'public'
  | 'local';

const agent = (scopes: readonly Scope[], stance: AgentStance): AgentRoute => ({
  scopes,
  agent: stance,
});

/** The route, which a person's app calls only with its device's check (spec/10 § Device check). */
const checked = (route: AgentRoute, when: CheckWhen = 'always'): AgentRoute => ({
  ...route,
  check: when,
});

/** The person speaking or answering, which only the app they do it in can say: a mark, a Send, a voice note. */
const saidByThePerson = agent(['person'], 'never');

/** What an app or a device does as itself: its push token, its key, its log, its own call. No agent is one. */
const asItsOwnSurface = (scopes: readonly Scope[]): AgentRoute => agent(scopes, 'never');

export const ROUTES = {
  // Signing in, pairing and credentials
  'POST /api/auth/push/register': asItsOwnSurface(['account']),
  'DELETE /api/auth/push/register': asItsOwnSurface(['account']),
  'POST /api/auth/account': 'local',
  'POST /api/auth/pair/start': checked(agent(['mint'], pairDevice)),
  'POST /api/auth/pair/complete': 'public',
  'POST /api/auth/renew': 'public',
  'POST /api/auth/device-key': asItsOwnSurface(['account', 'voice', 'screen', 'device']),
  'POST /api/auth/pair/code/start': 'public',
  'POST /api/auth/pair/code/finish': 'public',
  'POST /api/auth/signin/request': 'public',
  'GET /api/auth/signin/:id/state': 'public',
  'POST /api/auth/signin/:id/cancel': 'public',
  'POST /api/auth/signin/:id/redeem': 'public',
  'POST /api/auth/local/credential': 'local',
  'POST /api/auth/local/pair': 'local',
  'POST /api/auth/local/recover': 'local',
  'GET /api/auth/signin/pending': agent(['person'], seeSignIns),
  'POST /api/auth/signin/:id/approve': checked(agent(['mint'], approveSignIn)),
  'POST /api/auth/signin/:id/deny': agent(['person'], refuseSignIn),
  'POST /api/auth/revoke': agent(['account', 'voice', 'screen'], revoke),
  'GET /api/auth/me': agent(['account', 'voice', 'screen', 'host'], askInterface),
  'PUT /api/auth/folders': ['account'],
  'POST /api/auth/daemon/pair/start': agent(['mint'], joinCode),
  'POST /api/auth/daemon/join/start': agent(['mint'], joinCode),
  'GET /api/auth/daemon/join/status': ['account'],
  'POST /api/auth/daemon/join/status': agent(['account'], 'open'),
  'POST /api/auth/daemon/join/progress': 'public',
  'POST /api/auth/daemon/register/complete': 'public',

  // Chats
  'POST /api/chats/:chatId/attachment': agent(
    ['account'],
    tells(parentsOnly(changeChat('Add a file to its next message'))),
  ),
  'GET /api/chats/:chatId/attachment/:id': 'public',
  'DELETE /api/chats/:chatId/attachment/:id': agent(
    ['account'],
    parentsOnly(changeChat('Take a file off its next message')),
  ),
  'POST /api/chats/:chatId/attachments/detach': agent(
    ['account'],
    parentsOnly(changeChat('Take files off its next message')),
  ),
  'POST /api/new-chat-drafts/:draftId/attachment': ['account'],
  'GET /api/new-chat-drafts/:draftId/attachment/:id': 'public',
  'DELETE /api/new-chat-drafts/:draftId/attachment/:id': ['account'],
  'POST /api/new-chat-drafts/:draftId/promote': agent(['account'], tells(startDraft)),
  'DELETE /api/cards/:id': ['account'],
  'GET /api/batch': ['account'],
  'POST /api/batch/start': ['account'],
  'POST /api/batch/end': ['account'],
  'DELETE /api/batch/members/:chatId': ['account'],
  'POST /api/batch/check-in-now': ['account'],
  'POST /api/batch/opened': ['account'],
  'POST /api/calls/command': agent(['person'], tells(parentsOnly(useCall))),
  'POST /api/chats/:chatId/tts': ['account'],
  'POST /api/chats': agent(['account'], tells(startChat)),
  'GET /api/chats/folders': ['account'],
  'GET /api/chats/:id': agent(['account', 'voice', 'host'], readChat('recent')),
  'GET /api/chats/:id/history': agent(['account'], readChat('history')),
  'GET /api/chats/:id/background-task-stats': agent(['account'], readChat('diagnostics')),
  'POST /api/chats/:id/delegates/:delegateId/:action': agent(['account'], changeDelegate),
  'GET /api/chats/:id/watch/:taskId/output': agent(['account'], readChat('diagnostics')),
  'POST /api/chats/:id/watch/:taskId/check-in': agent(
    ['account'],
    changeChat('Change how often a background command reports'),
  ),
  'POST /api/chats/:id/goal-draft': agent(['account'], readChat('history')),
  'GET /api/skills': ['account'],
  'GET /api/models': agent(['account', 'host'], askInterface),
  'POST /api/chats/:id/stop': agent(['account'], stopChat),
  // `host` here and on continue-turn: `patch chats resume-now|model|continue` typed at one
  // computer's terminal for a chat on another. The host's control socket refuses a chat's agent the
  // remote half (`control/chats.ts`), since these are not gated by which chat asks.
  'POST /api/chats/:id/resume-now': agent(
    ['account', 'host'],
    changeChat('Carry on now, before its limit resets'),
  ),
  'POST /api/chats/:id/model': agent(['account', 'host'], changeChat('Change its model')),
  'POST /api/chats/:id/snooze': agent(['account'], snoozeChat),
  'POST /api/chats/:id/snooze/back-clear': agent(['account'], changeChat('Clear its Back mark')),
  'POST /api/chats/:id/pin': agent(['account', 'host'], changeChat('Pin it')),
  'POST /api/chats/:id/goal': agent(['account'], tells(parentsOnly(changeChat('Set its goal')))),
  'POST /api/chats/:id/todos': agent(['account'], tells(parentsOnly(changeChat('Set its tasks')))),
  'POST /api/chats/:id/rename': agent(['account', 'host'], changeChat('Rename it')),
  'POST /api/chats/:id/trust-folder': agent(['person'], trustFolder),
  'POST /api/chats/:id/untrust-folder': agent(['account'], changeChat('Stop trusting its folder')),
  'POST /api/chats/:id/reminder': agent(
    ['account'],
    tells(parentsOnly(changeChat('Set its reminder'))),
  ),
  'POST /api/chats/:id/loop': agent(['account'], tells(parentsOnly(changeChat('Set its loop')))),
  'POST /api/chats/:id/send-to': agent(['account'], tells(parentsOnly(sendToChat))),
  'POST /api/threads/:thread/send-to': agent(['account'], tells(parentsOnly(sendToThread))),
  'POST /api/chats/:id/continue-turn': agent(
    ['account', 'host'],
    changeChat('Carry on its failed turn'),
  ),
  'POST /api/chats/:id/rotate': agent(['account'], changeChat('Start it afresh')),
  'DELETE /api/chats/:id': agent(['account'], changeChat('Delete it')),
  'POST /api/chats/:id/restore': agent(['account'], changeChat('Bring it back')),
  'POST /api/chats/:id/archive': agent(['account', 'host'], changeChat('Archive it')),
  'POST /api/chats/:id/hide': agent(['account', 'host'], changeChat('Hide it')),
  'POST /api/chats/:id/disable': agent(['account', 'host'], changeChat('Switch it off')),
  'POST /api/chats/:id/decisions/:decisionId': saidByThePerson,
  'POST /api/chats/query': ['account'],
  'POST /api/chats/bulk': agent(['account'], changeChats),
  'GET /api/chats/counts': ['account'],
  'GET /api/chats': agent(['account', 'voice', 'screen', 'host'], listChats('chats')),
  'POST /api/chats/read': ['account'],
  'POST /api/chats/unread': ['account'],
  'GET /api/chats/search': ['account'],
  'GET /api/chats/:chatId/blob/:sha': 'public',
  'GET /api/chats/:chatId/context': agent(['account'], readChat('history')),
  'GET /api/chats/:chatId/context/blob/:sha': agent(['account'], readChat('files')),
  'POST /api/chats/:id/continue': agent(
    ['account'],
    tells(changeChat('Draft a new chat that carries it on')),
  ),
  'POST /api/chats/:id/move': agent(
    ['account', 'host'],
    tells(changeChat('Draft moving it to another folder or computer')),
  ),
  'GET /api/chats/:chatId/jobs': agent(['account'], readChat('diagnostics')),

  // Artifacts, pads, views and reports
  'POST /api/reports/agent': agent(['account', 'host'], tells(asItself)),
  'GET /api/reports': ['account'],
  'GET /api/reports/:id': ['account'],
  'POST /api/reports/:id/done': ['account'],
  'POST /api/reports/done': ['account'],
  'POST /api/chats/:chatId/artifact/:artifactId/view': agent(
    ['account', 'screen'],
    changeChat('Open an artifact'),
  ),
  'POST /api/chats/:chatId/artifact/:artifactId/action': agent(['person', 'screen'], 'never'),
  'GET /api/chats/:chatId/artifact/:artifactId/share': agent(['account'], readChat('files')),
  'PUT /api/chats/:chatId/artifact/:artifactId/share': agent(
    ['account'],
    changeChat('Share an artifact by a public link', 'not-enough'),
  ),
  'DELETE /api/chats/:chatId/artifact/:artifactId/share': agent(
    ['account'],
    changeChat('Stop sharing an artifact'),
  ),
  'GET /api/chats/:chatId/artifact/:artifactId': 'public',
  'GET /api/chats/:chatId/artifact/:artifactId/storage': 'public',
  'POST /api/chats/:chatId/artifact/:artifactId/storage': 'public',
  'PUT /api/chats/:chatId/artifact/:artifactId/storage': 'public',
  'POST /api/captures': ['account'],
  'GET /api/pads': ['account'],
  'GET /api/pads/library': ['account'],
  'POST /api/pads': ['account'],
  'POST /api/pads/:id/screens': ['account'],
  'POST /api/pads/:id/send': saidByThePerson,
  'POST /api/media/links': ['account'],
  'GET /api/pads/:id': ['account'],
  'PATCH /api/pads/:id': ['account'],
  'DELETE /api/pads/:id': ['account'],
  'GET /api/padx/sw.js': 'public',
  'GET /api/padx/:id/:link': 'public',
  'GET /api/padx/:id/:link/': 'public',
  'GET /api/padx/:id/:link/editor.js': 'public',
  'GET /api/padx/:id/:link/editor.css': 'public',
  'GET /api/padx/:id/:link/queue.js': 'public',
  'GET /api/padx/:id/:link/dictation.js': 'public',
  'GET /api/padx/:id/:link/message-bar.js': 'public',
  'GET /api/padx/:id/:link/pad-view.js': 'public',
  'GET /api/padx/:id/:link/marks.css': 'public',
  'GET /api/padx/:id/:link/frame-link.js': 'public',
  'GET /api/padx/:id/:link/shared.js': 'public',
  'GET /api/padx/:id/:link/icon.svg': 'public',
  'GET /api/padx/:id/:link/f/*': 'public',
  'GET /api/padx/:id/:link/pictures/:name': 'public',
  'GET /api/padx/:id/:link/thumb/:name': 'public',
  'GET /api/shared/:key': 'public',
  'GET /api/shared/:key/': 'public',
  'GET /api/padx/:id/:link/api': 'public',
  'POST /api/padx/:id/:link/api/send': 'public',
  'POST /api/padx/:id/:link/api/changes': 'public',
  'PATCH /api/padx/:id/:link/api/changes/:change': 'public',
  'DELETE /api/padx/:id/:link/api/changes/:change': 'public',
  'POST /api/padx/:id/:link/api/screens': 'public',
  'GET /api/views': ['account'],
  'GET /api/views/:id': ['account'],
  'POST /api/views/:id/marks': saidByThePerson,
  'POST /api/views/:id/send': saidByThePerson,
  'DELETE /api/views/:id': ['account'],
  'POST /api/views/agent': agent(['account', 'host'], tells(asItself)),
  'GET /api/artifacts': ['account'],
  'GET /api/artifact-templates': agent(['account', 'host'], ordinaryRead),
  'GET /api/artifact-templates/:id': agent(['account', 'host'], ordinaryRead),
  'POST /api/artifact-templates': agent(['account', 'host'], saveTemplate),
  'POST /api/artifact-templates/:id/used': agent(['host'], asItself),
  'DELETE /api/artifact-templates/:id': agent(['account'], deleteTemplate),
  'GET /api/chats/:chatId/artifact/:artifactId/thumb': 'public',
  'GET /api/chats/:id/artifacts': agent(['account', 'screen', 'host'], readChat('files')),
  'GET /api/chats/:id/artifacts/:artifactId': agent(['account'], readChat('files')),
  'POST /api/chats/:id/artifacts/archive': agent(
    ['account', 'host'],
    changeChat('Hide or show artifacts'),
  ),
  'OPTIONS /api/chats/:chatId/artifact/:artifactId/storage': 'public',
  'GET /api/chats/:chatId/artifact/:artifactId/live': 'public',
  'PUT /api/chats/:id/artifacts/:artifactId/data': agent(
    ['account', 'host'],
    tells(changeArtifactData),
  ),

  // Voice, timers and hardware
  'POST /api/timers': ['account', 'screen', 'device'],
  'GET /api/tv': ['account'],
  'PUT /api/tv/bedtime': agent(['account'], changeTvBedtime),
  'PUT /api/tv/pin': agent(['person'], 'never'),
  'GET /device/control': 'public',
  'POST /api/devices': checked(agent(['mint'], deviceToken)),
  'POST /api/devices/:id/diag': agent(['account'], diagnoseDevice),
  'POST /api/devices/log-pull': agent(['account', 'host'], readDeviceLog),
  'POST /api/devices/log-upload/:requestId': asItsOwnSurface(['account', 'voice', 'screen']),
  'POST /api/speak-test': agent(['account', 'host'], askInterface),
  'GET /audio/:sessionId': 'public',
  // Not for a voice device or a TV: the server picks a device's chat and mints for it (`device-control.ts`).
  'POST /api/voice/token': asItsOwnSurface(['account', 'voice', 'screen']),
  'POST /api/voice/note': saidByThePerson,
  'POST /api/voice/turn-check': ['account'],
  'POST /api/voice/transcribe': ['account', 'screen'],
  'POST /api/voice/direct/transcribe': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/flux': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/flux/audio': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/speak': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/start': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/reading': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/timing': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/end': asItsOwnSurface(['account', 'voice']),
  'POST /api/voice/direct/turn': asItsOwnSurface(['person', 'voice']),
  'POST /api/voice/voiceprint': ['account'],
  'GET /api/voice/recent-voices': agent(['account', 'host'], askInterface),

  // Hosts, folders and what runs on them
  'GET /api/browser-use': agent(['account', 'host'], askInterface),
  'POST /api/browser-use/:hostId/stop': agent(
    ['account', 'host'],
    changeScreen('Stop the agent using it'),
  ),
  'PUT /api/browser-use/:hostId/screen-mode': agent(
    ['person'],
    changeScreen('Set what agents may do'),
  ),
  'POST /api/browser-use/:hostId/open-permission': agent(
    ['person'],
    changeScreen('Open its permission settings'),
  ),
  'GET /api/activity': agent(['account', 'host'], listChats('activity')),
  'GET /api/daemon/:name': 'public',
  'GET /api/host/:name': 'public',
  'GET /api/daemon/healthz': ['account'],
  'GET /api/host/healthz': ['account'],
  'GET /api/daemon/install-command': ['account'],
  'GET /api/host/install-command': ['account'],
  'GET /api/hosts': agent(['account', 'voice', 'host'], ordinaryRead),
  'DELETE /api/hosts/:hostId': agent(['revoke'], removeComputer),
  'POST /api/hosts/components/install': agent(['account', 'host'], changeComponents('install')),
  'POST /api/hosts/components/remove': agent(['account', 'host'], changeComponents('remove')),
  'POST /api/folders/add': agent(['account', 'host'], changeFolders('add')),
  'POST /api/folders/remove': agent(['account', 'host'], changeFolders('remove')),
  'POST /api/hosts/update': agent(['account', 'host'], updateComputer),
  'POST /api/hosts/rename': agent(['account'], renameComputer),
  'GET /api/hosts/:hostId/session-history': agent(['account', 'host'], ordinaryRead),
  'POST /api/hosts/:hostId/session-history/clear': agent(['account', 'host'], clearSessionHistory),
  'GET /api/folders': agent(['account', 'host'], askInterface),
  'GET /api/folders/browse': agent(['account', 'host'], browseFolder),
  'POST /api/folders/create': agent(['account', 'host'], createFolder),
  'GET /api/hosts/:hostId/files': agent(['account', 'host'], readFile('list')),
  'GET /api/hosts/:hostId/files/content': agent(['account', 'host'], readFile('read')),
  'GET /api/hosts/:hostId/files/head': agent(['account', 'host'], readFile('head')),
  'GET /api/hosts/:hostId/files/status': agent(['account', 'host'], readFile('status')),
  'GET /api/hosts/:hostId/files/raw': agent(['account', 'host'], readFile('raw')),
  'GET /api/hosts/:hostId/files/places': agent(
    ['account', 'host'],
    readFileLists('Its usual places'),
  ),
  'GET /api/hosts/:hostId/files/recent': agent(
    ['account', 'host'],
    readFileLists('Its recent files'),
  ),
  'POST /api/hosts/:hostId/files/create': agent(['account', 'host'], createFile),
  'POST /api/hosts/:hostId/files/mkdir': agent(['account', 'host'], makeFolder),
  'POST /api/hosts/:hostId/files/delete': agent(['account', 'host'], deleteFile),
  'POST /api/hosts/:hostId/files/rename': agent(['account', 'host'], renameFile),
  'PUT /api/hosts/:hostId/files/content': agent(['account', 'host'], writeFile),
  'GET /api/hosts/:hostId/log': agent(['account', 'host'], readLog),
  'POST /api/hosts/:hostId/mcp-app': agent(['account'], callMcpTool),
  'POST /api/update-all': agent(['account'], changeServer('Update every computer')),
  'PUT /api/release-channel': agent(['account'], changeServer('Change which releases it follows')),
  'GET /api/hosts/backends': agent(['account', 'host'], askInterface),
  'GET /api/presence': agent(['account', 'host'], askInterface),

  // Moving the server
  'GET /api/server-move/preflight': ['account'],
  'GET /api/server-move': ['account'],
  'POST /api/server-move': checked(agent(['mint'], changeServer('Move it to another computer'))),
  'POST /api/server-move/cancel': agent(['mint'], changeServer('Cancel its move')),
  'POST /api/server-move/confirm': agent(['mint'], changeServer('Confirm its move')),
  'POST /api/server-move/freeze': agent(['host'], 'never'),
  'GET /api/server-move/manifest': agent(['host'], 'never'),
  'GET /api/server-move/keys': agent(['host'], 'never'),
  'GET /api/server-move/file': agent(['host'], 'never'),
  'POST /api/server-move/progress': agent(['host'], 'never'),
  'POST /api/server-move/commit': agent(['host'], 'never'),
  'POST /api/server-move/release': agent(['host'], 'never'),
  'POST /api/server-move/abort': agent(['host'], 'never'),

  // Settings, accounts and provider keys
  'GET /api/check/state': saidByThePerson,
  'POST /api/check/challenge': saidByThePerson,
  'POST /api/check/requests': saidByThePerson,
  'POST /api/check/requests/:id/allow': checked(saidByThePerson),
  'POST /api/check/requests/:id/deny': saidByThePerson,
  'POST /api/check/reset': 'local',
  'GET /api/memories': agent(['account', 'host'], askInterface),
  'GET /api/memories/:id': agent(['account', 'host'], askInterface),
  'PUT /api/memories/:id': agent(['account'], tells(changeMemory('Rewrite it'))),
  'DELETE /api/memories/:id': agent(['account'], changeMemory('Delete it')),
  'GET /api/settings/shared': agent(['account', 'voice', 'host'], ordinaryRead),
  'PATCH /api/settings/shared': checked(
    agent(['account'], tells(changeSettings)),
    'sensitive-actions',
  ),
  'GET /api/accounts/:backendId': agent(['account'], changeAccounts('List the accounts')),
  'POST /api/accounts/:backendId': agent(['account'], changeAccounts('Add an account')),
  // A sign-in's id is known only from a start a person allowed, so following or stopping it asks nothing more.
  'POST /api/accounts/claude-code/signin': agent(
    ['account'],
    changeAccounts('Start signing in to Claude', 'claude-code'),
  ),
  'GET /api/accounts/claude-code/signin/:signInId': agent(['account'], 'open'),
  'DELETE /api/accounts/claude-code/signin/:signInId': agent(['account'], 'open'),
  'POST /api/accounts/claude-code/signin/complete': agent(
    ['account'],
    changeAccounts('Finish signing in to Claude', 'claude-code'),
  ),
  'POST /api/accounts/codex/signin': agent(
    ['account'],
    changeAccounts('Start signing in to ChatGPT', 'codex'),
  ),
  'GET /api/accounts/codex/signin/:signInId': agent(['account'], 'open'),
  'DELETE /api/accounts/codex/signin/:signInId': agent(['account'], 'open'),
  'PATCH /api/accounts/:backendId/:accountId': agent(
    ['account'],
    changeAccounts('Change an account'),
  ),
  'POST /api/accounts/:backendId/:accountId/disconnect': agent(
    ['account'],
    changeAccounts('Sign an account out'),
  ),
  'DELETE /api/accounts/:backendId/:accountId': agent(
    ['account'],
    changeAccounts('Remove an account'),
  ),
  'PUT /api/accounts/:backendId/order': agent(['account'], changeAccounts('Reorder the accounts')),
  'PUT /api/accounts/:backendId/strategy': agent(
    ['account'],
    changeAccounts('Change how an account is chosen'),
  ),
  'PUT /api/providers/keys/:keyId': agent(['account'], changeKey('Set the key')),
  'DELETE /api/providers/keys/:keyId': agent(['account'], changeKey('Remove the key')),
  'PUT /api/providers/keys/anthropic/workspace': agent(
    ['account'],
    changeKey('Change the workspace it is for', 'anthropic'),
  ),
  'POST /api/accounts/acp/:agentId': agent(['account'], changeAccounts('Add an account')),
  'PUT /api/accounts/acp/:agentId/strategy': agent(
    ['account'],
    changeAccounts('Change how an account is chosen'),
  ),
  'PATCH /api/accounts/acp/:agentId/:accountId': agent(
    ['account'],
    changeAccounts('Change an account'),
  ),
  'PUT /api/accounts/acp/:agentId/order': agent(
    ['account'],
    changeAccounts('Reorder the accounts'),
  ),
  'PUT /api/accounts/acp/:agentId/:accountId/key': agent(
    ['account'],
    changeAccounts("Replace an account's key"),
  ),
  'DELETE /api/accounts/acp/:agentId/:accountId': agent(
    ['account'],
    changeAccounts('Remove an account'),
  ),
  'PUT /api/providers/endpoints/:endpointId/key': agent(['account'], changeKey('Set the key')),
  'DELETE /api/providers/endpoints/:endpointId/key': agent(
    ['account'],
    changeKey('Remove the key'),
  ),
  'POST /api/mcp-oauth/start': agent(['account'], changeKey('Start signing in to the MCP server')),
  'GET /api/mcp-oauth/status/:signInId': agent(['account'], 'open'),
  'GET /api/mcp-oauth/callback': 'public',
  'DELETE /api/mcp-oauth': agent(['account'], changeKey('Sign out of the MCP server')),
  'PUT /api/mcp-token': agent(['account'], changeKey('Set the token')),
  'DELETE /api/mcp-token': agent(['account'], changeKey('Remove the token')),
  'GET /api/web-bot-auth': ['account'],
  'GET /api/settings': ['account', 'voice', 'screen'],
  'PATCH /api/settings': checked(agent(['account'], tells(changeSettings)), 'sensitive-actions'),
  'GET /api/relay': ['account'],

  // Jobs, webhooks and hooks
  'GET /api/job-alerts': ['account'],
  'DELETE /api/job-alerts/:jobId': ['account'],
  'GET /api/addresses': agent(['account'], readWebhooks),
  'GET /api/addresses/:id': agent(['account'], readWebhook),
  'PATCH /api/addresses/:id': agent(['account'], changeWebhook('Change its settings')),
  'GET /api/jobs': agent(['account'], listJobs),
  'GET /api/jobs/:id': agent(['account'], readJob('What it does and when')),
  'POST /api/jobs': agent(['account'], tells(createJob)),
  'PATCH /api/jobs/:id': agent(['account'], tells(editJob)),
  'DELETE /api/jobs/:id': agent(['account'], changeJob('Delete it')),
  'POST /api/jobs/:id/enable': agent(['account'], changeJob('Turn it on')),
  'POST /api/jobs/:id/disable': agent(['account'], changeJob('Turn it off')),
  'POST /api/jobs/:id/run': agent(['account'], tells(runJob)),
  // A command, which an agent runs only as its own host lets it (`patch jobs test-gate`).
  'POST /api/jobs/gate-test': agent(['account'], 'never'),
  'PUT /api/jobs/:id/outside-access': agent(['person'], jobOutsideAccess),
  'GET /api/jobs/:id/runs': agent(['account'], readJob('Its past runs')),
  'GET /api/jobs/:id/webhooks': agent(['account'], readJobRequests),
  'GET /api/jobs/:id/queue': agent(['account'], readJob('The runs waiting')),
  'POST /api/jobs/recurrence/translate': ['account'],
  'POST /api/addresses': agent(['account'], createWebhook),
  'DELETE /api/addresses/:id': agent(['account'], changeWebhook('Delete it')),
  'POST /api/addresses/:id/rotate-secret': agent(['account'], changeWebhook('Make a new secret')),
  'POST /api/addresses/:id/arm-handshake': agent(['person'], armWebhook),
  'POST /api/addresses/:id/end-previous-secret': agent(
    ['account'],
    changeWebhook('Stop accepting its previous secret'),
  ),
  'PUT /api/addresses/:id/groups': agent(['account'], changeWebhook('Change the groups it is in')),
  'GET /api/addresses/:id/requests': agent(['account'], readRequests('webhook')),
  'GET /api/webhook-groups/:id/requests': agent(['account'], readRequests('group')),
  'GET /api/webhook-requests/:requestId': agent(['account'], readRequest),
  'GET /api/webhook-groups': agent(['account'], readWebhooks),
  'POST /api/webhook-groups': agent(['account'], createGroup),
  'PATCH /api/webhook-groups/:id': agent(['account'], changeWebhook('Rename a group', 'group')),
  'DELETE /api/webhook-groups/:id': agent(['account'], changeWebhook('Delete a group', 'group')),
  'POST /api/webhook-groups/:id/addresses': agent(
    ['account'],
    changeWebhook('Add webhooks to a group', 'group'),
  ),
  'POST /api/webhook-groups/:id/addresses/remove': agent(
    ['account'],
    changeWebhook('Take webhooks out of a group', 'group'),
  ),
  'GET /api/webhook-subscriptions': agent(['account'], readWebhooks),
  'DELETE /api/webhook-subscriptions/:jobId': ['account'],

  // What agents may do
  'POST /api/permissions/check': agent(['host'], 'never'),
  'POST /api/permissions/cancel': agent(['host'], 'never'),
  'GET /api/permissions/allowances': agent(['account'], 'never'),
  'DELETE /api/permissions/allowances/:chatId/:area': agent(['account'], 'never'),
  'GET /api/hooks': agent(['account', 'host'], askInterface),
  'GET /api/hooks/:id': agent(['account', 'host'], askInterface),
  'POST /api/hooks': agent(['person'], tells(changeHook('Create a hook'))),
  'PATCH /api/hooks/:id': agent(['person'], tells(changeHook('Change it'))),
  'DELETE /api/hooks/:id': agent(['person'], changeHook('Delete it')),
  'POST /api/hooks/:id/enable': agent(['person'], changeHook('Turn it on')),
  'POST /api/hooks/:id/disable': agent(['person'], changeHook('Turn it off')),
  'POST /api/hooks/check': agent(['account'], changeHook('Try hooks on a message')),
  'GET /api/webhooks/:addressId': 'public',
  'POST /api/webhooks/:addressId': 'public',

  // Notifications and the Manager
  'GET /api/notifications': ['account'],
  'GET /api/chats/asks': ['account'],
  'POST /api/notifications/read': ['account'],
  'POST /api/manager/finished/send-now': agent(['account', 'host'], askInterface),
  'GET /api/manager/finished': agent(['account', 'host'], ordinaryRead),

  // Support
  'POST /internal/diag/voice-device/session': 'public',
  'POST /internal/diag/incoming-call': 'public',
  'POST /internal/diag/permission-request': 'public',
  'POST /internal/diag/voice-inject': 'public',
  'GET /api/issue-reporting': ['account'],
  'PUT /api/issue-reporting': agent(['person'], switchBugReports),
  'POST /api/issue-reports': agent(['person'], reportBug),
  'POST /api/client-crashes': ['account', 'voice', 'screen'],
  'GET /api/client-crashes': ['account'],
  'GET /api/problem-report': ['account'],
  'POST /api/problem-report/log': agent(['account'], readReportLog),
  'POST /internal/diag/jobs/fire-cron': 'public',

  // The apps, their updates and downloads
  'GET /': 'public',
  'GET /api/models/:name': 'public',
  'GET /app/index.html': 'public',
  'GET /app/': 'public',
  'GET /app': 'public',
  'GET /app/*': 'public',
  'GET /api/healthz': 'public',
  'GET /api/download/:name': 'public',
  'GET /api/mobile/updates': 'public',
  'GET /api/desktop/status': 'public',
  'GET /api/desktop/:name': 'public',
  'GET /api/server-release/:name': 'public',
  'GET /ws': 'public',
  'GET /api/web-bundle': 'public',
  'GET /api/version': ['account'],
  'GET /api/server': ['account'],
  'GET /.well-known/http-message-signatures-directory': 'public',
  'GET /agent': 'public',
} as const satisfies Record<string, RouteAccess>;
