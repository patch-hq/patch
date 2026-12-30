// What a person is told when an agent asks for a part of Patch made for a person (`account.interface`): fixed
// words chosen here for the route, never from the agent and never from a value in the request. The request itself
// (its method and path, and what it sends) is shown under the title. One table for the server's routes and one for
// the host's own control routes, read by the card's title wherever it is made; a test of each side walks its real
// routes and fails for any that can raise the card and has no words here.
//
// The key is the method and the route pattern, as each side's own route table writes it. House style as the other
// titles: sentence case, starts with a verb, "See" for a read, "computers" for hosts, under 45 characters.

/** The server's routes (`packages/server/src/caller/routes.ts`). */
export const SERVER_ROUTE_WORDS: Readonly<Record<string, string>> = {
  // Signing in, pairing and credentials
  'POST /api/auth/pair/start': 'Start pairing a new device',
  'GET /api/auth/signin/pending': 'See devices waiting to sign in',
  'POST /api/auth/signin/:id/approve': 'Let a waiting device sign in',
  'POST /api/auth/signin/:id/deny': 'Turn away a waiting device',
  'POST /api/auth/revoke': 'Sign a device out of your account',
  'GET /api/auth/me': 'See which account you are signed in to',
  'PUT /api/auth/folders': 'Change your list of project folders',
  'POST /api/auth/daemon/pair/start': 'Make a code to add a computer',
  'POST /api/auth/daemon/join/start': 'Make a code to add a computer',
  'GET /api/auth/daemon/join/status': 'See how adding a computer is going',

  // Chats
  'POST /api/chats/:chatId/attachment': "Attach a file to a chat's next message",
  'DELETE /api/chats/:chatId/attachment/:id': "Take a file off a chat's next message",
  'POST /api/chats/:chatId/attachments/detach': "Take files off a chat's next message",
  'POST /api/new-chat-drafts/:draftId/attachment': 'Attach a file to a new chat',
  'DELETE /api/new-chat-drafts/:draftId/attachment/:id': 'Take a file off a new chat',
  'POST /api/new-chat-drafts/:draftId/promote': 'Start a chat from a draft',
  'DELETE /api/cards/:id': 'Dismiss a card on your screens',
  'GET /api/batch': 'See your batch of chats to check',
  'POST /api/batch/start': 'Start a batch of chats to check',
  'POST /api/batch/end': 'End your batch of chats',
  'DELETE /api/batch/members/:chatId': 'Take a chat out of your batch',
  'POST /api/batch/check-in-now': 'Check in on your batch now',
  'POST /api/batch/opened': 'Mark a chat in your batch as opened',
  'POST /api/calls/command': 'Control your voice call',
  'POST /api/chats/:chatId/tts': 'Turn text into spoken audio',
  'POST /api/chats': 'Start a new chat',
  'GET /api/chats/folders': 'See the folders your chats are in',
  'GET /api/chats/:id': "See a chat's latest messages",
  'GET /api/chats/:id/history': "Read a chat's whole history",
  'GET /api/chats/:id/background-task-stats': 'See how background commands are doing',
  'POST /api/chats/:id/delegates/:delegateId/:action': 'Control a helper agent in a chat',
  'GET /api/chats/:id/watch/:taskId/output': 'Read what a background command printed',
  'POST /api/chats/:id/watch/:taskId/check-in': 'Change how often a background command reports',
  'POST /api/chats/:id/goal-draft': "Draft a goal from a chat's history",
  'GET /api/skills': 'See the skills in a folder',
  'GET /api/models': 'See the AI models you can use',
  'POST /api/chats/:id/stop': 'Stop a chat',
  'POST /api/chats/:id/resume-now': 'Carry on a chat before its limit resets',
  'POST /api/chats/:id/model': "Change a chat's model",
  'POST /api/chats/:id/snooze': 'Snooze a chat',
  'POST /api/chats/:id/snooze/back-clear': "Clear a chat's Back mark",
  'POST /api/chats/:id/pin': 'Pin a chat',
  'POST /api/chats/:id/goal': "Set a chat's goal",
  'POST /api/chats/:id/todos': "Set a chat's tasks",
  'POST /api/chats/:id/rename': 'Rename a chat',
  'POST /api/chats/:id/trust-folder': "Trust a chat's folder",
  'POST /api/chats/:id/untrust-folder': "Stop trusting a chat's folder",
  'POST /api/chats/:id/reminder': 'Set a reminder for a chat',
  'POST /api/chats/:id/loop': 'Set a chat to repeat',
  'POST /api/chats/:id/send-to': 'Send a message to a chat',
  'POST /api/threads/:thread/send-to': 'Send a message to a thread',
  'POST /api/chats/:id/continue-turn': "Carry on a chat's failed turn",
  'POST /api/chats/:id/rotate': 'Start a chat afresh',
  'DELETE /api/chats/:id': 'Delete a chat',
  'POST /api/chats/:id/restore': 'Bring a deleted chat back',
  'POST /api/chats/:id/archive': 'Archive a chat',
  'POST /api/chats/:id/hide': 'Hide a chat',
  'POST /api/chats/:id/disable': 'Switch a chat off',
  'POST /api/chats/query': 'Find your chats',
  'POST /api/chats/bulk': 'Change several chats at once',
  'GET /api/chats/counts': 'See how many chats you have',
  'GET /api/chats/asks': 'See what your chats are waiting to ask you',
  'GET /api/chats': 'See your chats',
  'POST /api/chats/read': 'Mark chats as read',
  'POST /api/chats/unread': 'Mark chats as unread',
  'GET /api/chats/search': 'Search what is in your chats',
  'GET /api/chats/:chatId/context': 'See what a chat has been given',
  'GET /api/chats/:chatId/context/blob/:sha': 'Read a file a chat has been given',
  'POST /api/chats/:id/continue': 'Draft a new chat that carries on a chat',
  'POST /api/chats/:id/move': 'Draft moving a chat somewhere else',
  'GET /api/chats/:chatId/jobs': 'See the jobs a chat made',

  // Artifacts, pads, views and reports
  'POST /api/reports/agent': 'Add a report for you to read',
  'POST /api/app-items/post': 'Post to an app you connected',
  'GET /api/reports': 'See your reports',
  'GET /api/reports/:id': 'Read a report',
  'POST /api/reports/:id/done': 'Mark a report as done',
  'POST /api/reports/done': "Mark a chat's reports as done",
  'POST /api/chats/:chatId/artifact/:artifactId/view': 'Open an artifact on your screen',
  'GET /api/chats/:chatId/artifact/:artifactId/share': 'See how an artifact is shared',
  'PUT /api/chats/:chatId/artifact/:artifactId/share': 'Share an artifact by a public link',
  'DELETE /api/chats/:chatId/artifact/:artifactId/share': 'Stop sharing an artifact',
  'POST /api/captures': 'Save a copy of what your app shows',
  'GET /api/pads': 'See your Pads',
  'GET /api/pads/library': 'See screens from your earlier Pads',
  'POST /api/pads': 'Start a new Pad',
  'POST /api/pads/:id/screens': 'Add a screen to a Pad',
  'POST /api/media/links': 'Make a link to a media file',
  'GET /api/pads/:id': 'See a Pad',
  'PATCH /api/pads/:id': 'Change a Pad',
  'DELETE /api/pads/:id': 'Delete a Pad',
  'POST /api/chats/:chatId/artifact/:artifactId/action': 'Press a button on a page for you',
  'POST /api/chats/:id/decisions/:decisionId': 'Answer a decision card for you',
  'POST /api/pads/:id/send': 'Send your changes to a Pad for you',
  'POST /api/views/:id/marks': 'Mark an item in a view for you',
  'POST /api/views/:id/send': 'Send your marks in a view for you',
  'POST /api/voice/note': 'Send a voice note as you',
  'GET /api/views': 'See your views',
  'GET /api/views/:id': 'See a view',
  'DELETE /api/views/:id': 'Delete a view',
  'POST /api/views/agent': 'Show you a view',
  'GET /api/artifacts': 'See the artifacts you have made',
  'GET /api/artifact-templates': 'See your artifact templates',
  'GET /api/artifact-templates/:id': 'See an artifact template',
  'POST /api/artifact-templates': 'Save an artifact template',
  'POST /api/artifact-templates/:id/used': 'Note that an artifact template was used',
  'DELETE /api/artifact-templates/:id': 'Delete an artifact template',
  'GET /api/chats/:id/artifacts': "See a chat's artifacts",
  'GET /api/chats/:id/artifacts/:artifactId': "Read one of a chat's artifacts",
  'POST /api/chats/:id/artifacts/archive': "Hide or show a chat's artifacts",
  'PUT /api/chats/:id/artifacts/:artifactId/data': "Change an artifact's data",

  // Voice, timers and hardware
  'POST /api/timers': 'Manage your timers',
  'GET /api/tv': 'See your TV settings',
  'PUT /api/tv/bedtime': 'Change your TV bedtime',
  'PUT /api/tv/pin': 'Change your TV PIN',
  'POST /api/devices': 'Make a sign-in token for a device',
  'POST /api/devices/:id/diag': 'Run a check on a device',
  'POST /api/devices/log-pull': "Read a device's log",
  'POST /api/speak-test': 'Make one of your devices speak',
  'POST /api/voice/transcribe': 'Turn your speech into text',
  'POST /api/voice/turn-check': 'Check whether you have finished speaking',
  'POST /api/voice/voiceprint': 'Save your voice to recognise you by',
  'GET /api/voice/recent-voices': 'See voices heard recently',

  // Computers, folders and what runs on them
  'GET /api/browser-use': 'See agent screen use on your computers',
  'POST /api/browser-use/:hostId/stop': "Stop an agent using a computer's screen",
  'PUT /api/browser-use/:hostId/screen-mode': "Set how agents may use a computer's screen",
  'POST /api/browser-use/:hostId/open-permission': "Open a computer's permission settings",
  'GET /api/activity': 'See what your chats have been doing',
  'GET /api/daemon/healthz': 'See whether your computers are online',
  'GET /api/host/healthz': 'See whether your computers are online',
  'GET /api/daemon/install-command': 'See the command that adds a computer',
  'GET /api/host/install-command': 'See the command that adds a computer',
  'GET /api/hosts': 'See your computers',
  'DELETE /api/hosts/:hostId': 'Remove a computer from your account',
  'POST /api/hosts/components/install': 'Install a part on a computer',
  'POST /api/hosts/components/remove': 'Remove a part from a computer',
  'POST /api/folders/add': 'Add a project folder to a computer',
  'POST /api/folders/remove': 'Remove a project folder from a computer',
  'POST /api/hosts/update': 'Update a computer',
  'POST /api/hosts/rename': 'Rename a computer',
  'GET /api/folders': 'See your project folders',
  'GET /api/folders/browse': 'Look through folders on a computer',
  'POST /api/folders/create': 'Create a folder on a computer',
  'GET /api/hosts/:hostId/files': 'List files on a computer',
  'GET /api/hosts/:hostId/files/content': 'Read a file on a computer',
  'GET /api/hosts/:hostId/files/head': "Read a file's last committed version",
  'GET /api/hosts/:hostId/files/status': 'See which files have changed on a computer',
  'GET /api/hosts/:hostId/files/raw': 'Fetch an image or PDF from a computer',
  'GET /api/hosts/:hostId/session-history': 'See how much chat memory a computer holds',
  'POST /api/hosts/:hostId/session-history/clear': "Clear chats' memory on a computer",
  'GET /api/hosts/:hostId/files/places': "See a computer's usual places",
  'GET /api/hosts/:hostId/files/recent': 'See recent file changes on a computer',
  'POST /api/hosts/:hostId/files/create': 'Create a file on a computer',
  'POST /api/hosts/:hostId/files/mkdir': 'Make a folder on a computer',
  'POST /api/hosts/:hostId/files/delete': 'Delete a file on a computer',
  'POST /api/hosts/:hostId/files/rename': 'Rename a file on a computer',
  'PUT /api/hosts/:hostId/files/content': 'Write to a file on a computer',
  'GET /api/hosts/:hostId/log': "Read a computer's log",
  'POST /api/hosts/:hostId/mcp-app': 'Use a connected tool on a computer',
  'POST /api/update-all': 'Update every computer',
  'PUT /api/release-channel': 'Change which releases you follow',
  'GET /api/hosts/backends': 'See which AI tools your computers have',
  'GET /api/presence': 'See which devices are online',

  // Moving the server
  'GET /api/server-move/preflight': 'Check whether your server can be moved',
  'GET /api/server-move': 'See how moving your server is going',
  'POST /api/server-move': 'Move your server to another computer',
  'POST /api/server-move/cancel': 'Cancel moving your server',
  'POST /api/server-move/confirm': 'Confirm moving your server',

  // Settings, accounts and provider keys
  'GET /api/memories': 'See your saved memories',
  'GET /api/memories/:id': 'Read one of your memories',
  'PUT /api/memories/:id': 'Rewrite one of your memories',
  'DELETE /api/memories/:id': 'Delete one of your memories',
  'GET /api/settings/shared': 'See your shared settings',
  'PATCH /api/settings/shared': 'Change your shared settings',
  'GET /api/accounts/:backendId': 'See your AI accounts',
  'POST /api/accounts/:backendId': 'Add an AI account',
  'POST /api/accounts/claude-code/signin': 'Start signing in to Claude',
  'POST /api/accounts/claude-code/signin/complete': 'Finish signing in to Claude',
  'POST /api/accounts/codex/signin': 'Start signing in to ChatGPT',
  'PATCH /api/accounts/:backendId/:accountId': 'Change an AI account',
  'POST /api/accounts/:backendId/:accountId/disconnect': 'Sign an AI account out',
  'DELETE /api/accounts/:backendId/:accountId': 'Remove an AI account',
  'PUT /api/accounts/:backendId/order': 'Reorder your AI accounts',
  'PUT /api/accounts/:backendId/strategy': 'Change how an AI account is chosen',
  'PUT /api/providers/keys/:keyId': "Set an AI provider's key",
  'DELETE /api/providers/keys/:keyId': "Remove an AI provider's key",
  'PUT /api/providers/keys/anthropic/workspace': 'Change the workspace a key is for',
  'POST /api/accounts/acp/:agentId': 'Add an AI account',
  'PUT /api/accounts/acp/:agentId/strategy': 'Change how an AI account is chosen',
  'PATCH /api/accounts/acp/:agentId/:accountId': 'Change an AI account',
  'PUT /api/accounts/acp/:agentId/order': 'Reorder your AI accounts',
  'PUT /api/accounts/acp/:agentId/:accountId/key': "Replace an AI account's key",
  'DELETE /api/accounts/acp/:agentId/:accountId': 'Remove an AI account',
  'PUT /api/providers/endpoints/:endpointId/key': "Set an AI provider's key",
  'DELETE /api/providers/endpoints/:endpointId/key': "Remove an AI provider's key",
  'POST /api/mcp-oauth/start': 'Start signing in to a connected tool',
  'DELETE /api/mcp-oauth': 'Sign out of a connected tool',
  'PUT /api/mcp-token': "Set a connected tool's token",
  'DELETE /api/mcp-token': "Remove a connected tool's token",
  'GET /api/web-bot-auth': 'See the web identity agents browse with',
  'GET /api/settings': 'See your settings',
  'PATCH /api/settings': 'Change your settings',
  'GET /api/relay': 'See whether remote access is on',

  // Jobs, webhooks and hooks
  'GET /api/job-alerts': 'See your job alerts',
  'DELETE /api/job-alerts/:jobId': 'Dismiss a job alert',
  'GET /api/addresses': 'See your webhooks',
  'GET /api/addresses/:id': 'See a webhook',
  'PATCH /api/addresses/:id': 'Change a webhook',
  'GET /api/jobs': 'See your jobs',
  'GET /api/jobs/:id': 'See a job',
  'POST /api/jobs': 'Create a job',
  'PATCH /api/jobs/:id': 'Change a job',
  'DELETE /api/jobs/:id': 'Delete a job',
  'POST /api/jobs/:id/enable': 'Turn a job on',
  'POST /api/jobs/:id/disable': 'Turn a job off',
  'POST /api/jobs/:id/run': 'Run a job now',
  'PUT /api/jobs/:id/outside-access': 'Change what outside content may do in a job',
  'GET /api/jobs/:id/runs': "See a job's past runs",
  'GET /api/jobs/:id/webhooks': 'See what the webhooks of a job received',
  'GET /api/jobs/:id/queue': 'See the runs waiting for a job',
  'POST /api/jobs/recurrence/translate': 'Turn words into a job schedule',
  'POST /api/addresses': 'Create a webhook',
  'DELETE /api/addresses/:id': 'Delete a webhook',
  'POST /api/addresses/:id/rotate-secret': 'Make a new secret for a webhook',
  'POST /api/addresses/:id/arm-handshake': "Let the next sender set a webhook's secret",
  'POST /api/addresses/:id/end-previous-secret': "Stop accepting a webhook's old secret",
  'PUT /api/addresses/:id/groups': "Change a webhook's groups",
  'GET /api/addresses/:id/requests': 'See what a webhook received',
  'GET /api/webhook-groups/:id/requests': 'See what a group of webhooks received',
  'GET /api/webhook-requests/:requestId': 'Read one thing a webhook received',
  'GET /api/webhook-groups': 'See your groups of webhooks',
  'POST /api/webhook-groups': 'Create a group of webhooks',
  'PATCH /api/webhook-groups/:id': 'Rename a group of webhooks',
  'DELETE /api/webhook-groups/:id': 'Delete a group of webhooks',
  'POST /api/webhook-groups/:id/addresses': 'Add webhooks to a group',
  'POST /api/webhook-groups/:id/addresses/remove': 'Take webhooks out of a group',
  'GET /api/webhook-subscriptions': 'See which jobs wait on a webhook',
  'DELETE /api/webhook-subscriptions/:jobId': 'Stop a job waiting on a webhook',

  // What agents may do
  'GET /api/permissions/allowances': 'See what is always allowed in your chats',
  'DELETE /api/permissions/allowances/:chatId/:area': 'Stop always allowing something in a chat',
  'GET /api/apps': 'See your connected apps',
  'POST /api/apps': 'Connect an app',
  'DELETE /api/apps/:id': 'Remove a connected app',
  'GET /api/hooks': 'See your hooks',
  'GET /api/hooks/:id': 'See a hook',
  'POST /api/hooks': 'Create a hook',
  'PATCH /api/hooks/:id': 'Change a hook',
  'DELETE /api/hooks/:id': 'Delete a hook',
  'POST /api/hooks/:id/enable': 'Turn a hook on',
  'POST /api/hooks/:id/disable': 'Turn a hook off',
  'POST /api/hooks/check': 'Try your hooks on a message',

  // Notifications and the Manager
  'GET /api/notifications': 'See your notifications',
  'POST /api/notifications/read': 'Mark your notifications as read',
  'POST /api/manager/finished/send-now': 'Send finished chats to the Manager now',
  'GET /api/manager/finished': 'See finished chats waiting for the Manager',

  // Support
  'GET /api/issue-reporting': 'See whether bug reports are switched on',
  'PUT /api/issue-reporting': 'Switch automatic bug reports on or off',
  'POST /api/issue-reports': 'File a bug report on GitHub',
  'POST /api/client-crashes': 'Send a crash report',
  'GET /api/client-crashes': 'See crash reports',
  'GET /api/problem-report': 'See what a problem report would hold',
  'POST /api/problem-report/log': 'Read logs for a problem report',

  // The apps and the server
  'GET /api/version': 'See which version of Patch you run',
  'GET /api/server': 'See details of your Patch server',
};

/** The host's own control routes (`packages/host/src/control`) that an agent's turn may be asked about. */
export const HOST_ROUTE_WORDS: Readonly<Record<string, string>> = {
  'GET /accounts': 'See your AI accounts',
  'GET /internal/accounts': 'See your AI accounts',
  'POST /internal/screens': 'Show things on your screens and TV',
  'POST /internal/timers': 'Manage your timers',
  'POST /internal/pad': 'Show you a design to react to',
  'GET /host': 'See details of this computer',
  'GET /folders': "See this computer's project folders",
  'GET /backends': 'See which AI tools this computer has',
  'GET /models': 'See the AI models this computer offers',
  'GET /internal/hosts': 'See your computers',
  'GET /internal/manager': 'See how the Manager is set up',
  'POST /internal/notify': 'Send you a notification or speak aloud',
  'POST /internal/phone': 'Control your phone',
  'POST /internal/report': 'Add a report for you to read',
  'POST /internal/app-post': 'Post to an app you connected',
};

type Kind = 's' | 'p' | 'w';
interface Pattern {
  words: string;
  /** Each segment: a fixed one, any one, or (last only) the rest. */
  kinds: Kind[];
  parts: string[];
}

const RANK: Record<Kind, number> = { s: 0, p: 1, w: 2 };

const PATTERNS = new Map<string, Pattern[]>();
for (const [key, words] of [
  ...Object.entries(SERVER_ROUTE_WORDS),
  ...Object.entries(HOST_ROUTE_WORDS),
]) {
  const [method = '', route = ''] = key.split(' ');
  const parts = route.split('/').slice(1);
  const kinds = parts.map((p): Kind => (p === '*' ? 'w' : p.startsWith(':') ? 'p' : 's'));
  PATTERNS.set(method, [...(PATTERNS.get(method) ?? []), { words, kinds, parts }]);
}

const decoded = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** Whether `a` is the more specific of two patterns that both fit: the first segment that differs decides. */
const beats = (a: Pattern, b: Pattern): boolean => {
  for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
    const [x, y] = [RANK[a.kinds[i]!], RANK[b.kinds[i]!]];
    if (x !== y) return x < y;
  }
  return false;
};

/**
 * The words for a request, found from its method and path as the router would reach a route: a query is
 * ignored, an escaped segment is read as the character it stands for, and a fixed segment beats a parameter.
 * A request that reaches no route in the tables is an error, never a generic title: the tests of both route
 * tables fail first.
 */
export function interfaceTitle(method: string, url: string): string {
  const verb = method === 'HEAD' ? 'GET' : method;
  const path = url.split(/[?#]/, 1)[0]!;
  if (!path.startsWith('/')) throw new Error(`No words for ${verb} ${path}: it is not a path`);
  const parts = path.split('/').slice(1).map(decoded);
  let best: Pattern | undefined;
  for (const candidate of PATTERNS.get(verb) ?? []) {
    const { kinds, parts: fixed } = candidate;
    const open = kinds[kinds.length - 1] === 'w';
    if (open ? parts.length < kinds.length - 1 : parts.length !== kinds.length) continue;
    const fits = kinds.every(
      (kind, i) => kind === 'w' || (kind === 'p' ? parts[i] !== '' : fixed[i] === parts[i]),
    );
    if (fits && (best === undefined || beats(candidate, best))) best = candidate;
  }
  if (best === undefined) {
    throw new Error(
      `No words for ${verb} ${path}: add its route to packages/wire/src/sensitive/interface.ts`,
    );
  }
  return best.words;
}
