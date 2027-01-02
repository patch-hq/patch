// The pages: their groups, order, intros, gates and which rows each holds.

import type { SettingId } from './ids.js';
import { EXPERIMENTAL_ENTRIES } from './entries/app.js';
import type { SettingsGroup, SettingsPage } from './types.js';

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  'Setup',
  'Agents',
  'Voice',
  'Advanced',
  'App',
];

/** Old addresses that still land somewhere. */
export const SETTINGS_PAGE_ALIASES: Readonly<Record<string, string>> = {
  usage: 'providers',
};

export const SETTINGS_PAGES: readonly SettingsPage<SettingId>[] = [
  {
    id: 'providers',
    title: 'Providers',
    group: 'Setup',
    intro: 'The AI accounts your chats run on.',
    aliases: ['usage'],
    sections: [{ entries: ['providers-accounts', 'model-endpoints', 'acp-agents'] }],
  },
  {
    id: 'server',
    title: 'Server',
    group: 'Setup',
    intro: 'Where your chats are kept.',
    sections: [
      { entries: ['server-info', 'server-move'] },
      { title: 'Connection', entries: ['server-connection'] },
    ],
  },
  {
    id: 'hosts',
    title: 'Hosts',
    group: 'Setup',
    intro: 'The computers that run your chats.',
    sections: [{ entries: ['hosts-list', 'host-add', 'host-this-mac', 'open-at-login'] }],
  },
  {
    id: 'devices',
    title: 'Linked devices',
    group: 'Setup',
    intro: 'The phones, browsers and desktops signed in to this account.',
    sections: [
      { entries: ['devices-list', 'devices-link'] },
      { title: 'Chats', entries: ['share-app-versions-toggle'] },
      { title: 'Screens', entries: ['devices-screens'] },
      { title: 'TV', entries: ['devices-tv'] },
    ],
  },
  {
    id: 'services',
    title: 'Connected services',
    group: 'Setup',
    intro:
      'Keys for voice, speech and the other outside services Patch uses. Shared by every host.',
    sections: [{ entries: ['provider-keys'] }],
  },
  {
    id: 'mcp',
    title: 'Tools (MCP)',
    group: 'Setup',
    intro: "Outside tools every chat gets on any host, beside Patch's own.",
    sections: [{ entries: ['mcp-builtin', 'mcp-servers', 'mcp-claude'] }],
  },
  {
    id: 'notifications',
    title: 'Notifications',
    group: 'Setup',
    intro: 'When Patch gets your attention, and when it sends to your phone instead.',
    sections: [
      {
        entries: [
          'notifications-master',
          'notifications-devices',
          'send-to-phone-after',
          'browser-notifications',
          'idle-detection',
          'notifications-os-blocked',
        ],
      },
    ],
  },

  {
    id: 'agent',
    title: 'Agent',
    group: 'Agents',
    intro: 'What every new chat starts with, and how agents ask, wait and carry on.',
    sections: [
      {
        title: 'Defaults',
        entries: ['default-model', 'spawn-default-model'],
      },
      {
        title: 'Questions',
        entries: [
          'question-expiry-toggle',
          'question-expiry-seconds',
          'prompt:agent.question-expired',
        ],
      },
      {
        title: 'Background tasks',
        entries: ['watch-check-in-minutes', 'prompt:agent.watch-check-in'],
      },
      { title: 'Chats', entries: ['provider-context-verbosity'] },
    ],
  },
  {
    id: 'agent-access',
    title: 'Agent access',
    group: 'Agents',
    intro: 'What agents may do without asking you.',
    sections: [
      {
        title: 'Agents can',
        entries: [
          'access-patch',
          'access-accounts',
          'access-browser',
          'access-devices',
          'outside-content',
        ],
      },
      { title: 'Use the screen, mouse and keyboard', entries: ['access-screens'] },
      { title: 'Files and commands in new chats', entries: ['access-files'] },
      { title: 'Trusted folders', entries: ['access-folders'] },
    ],
  },
  {
    id: 'chats',
    title: 'Chats',
    group: 'Agents',
    intro: 'Chat titles and status lines, clean-up, and how chats are ordered.',
    sections: [
      {
        title: 'Automatic jobs',
        entries: [
          'auto-job-title-toggle',
          'auto-job-toolRunLabels-toggle',
          'auto-job-sendBackSummary-toggle',
          'background-account-select',
          'small-job-models-input',
        ],
      },
      {
        title: 'Cleanup',
        entries: ['archived-session-history-days', 'session-history'],
      },
      { title: 'Sidebar', entries: ['group-sort-select'] },
      { title: 'Snooze wake times', entries: ['snooze-morning-hour', 'snooze-evening-hour'] },
    ],
  },
  {
    id: 'goals',
    title: 'Goals',
    group: 'Agents',
    intro: "How a chat's goal is judged, and when it stops pushing.",
    sections: [
      {
        title: 'Goals',
        entries: ['prompt:goal.judge.guidance', 'goal-model'],
      },
    ],
  },
  {
    id: 'jobs',
    title: 'Jobs',
    group: 'Agents',
    intro: 'Defaults every job starts from.',
    sections: [
      {
        title: 'Defaults for all jobs',
        entries: ['job-default-model', 'agent-default-model', 'prompt:job.autonomy'],
      },
    ],
  },
  {
    id: 'memories',
    title: 'Memories',
    group: 'Agents',
    intro: 'What Claude Code remembers between chats, on every host.',
    sections: [{ entries: ['harness-memory-enabled'] }, { entries: ['memories-browser'] }],
  },
  {
    id: 'prompts',
    title: 'Prompts',
    group: 'Agents',
    intro: '',
    sections: [{ entries: ['prompts-editor'] }],
  },
  {
    id: 'manager',
    title: 'Manager',
    group: 'Agents',
    intro: "The chat that keeps an eye on all the others: where it runs and what it's told.",
    experimental: 'experimentalManager',
    sections: [
      { title: 'Home', entries: ['manager-auto', 'manager-home'] },
      { title: 'Prompts', entries: ['prompt:agent.manager-prompt'] },
      {
        title: 'Finished chats',
        entries: ['manager-finished-status', 'manager-wake-mode', 'manager-wake-interval'],
      },
      { title: 'Context', entries: ['manager-session'] },
      {
        title: 'Manager',
        entries: ['special-thread-model', 'rotation-enabled', 'rotation-time'],
      },
    ],
  },

  {
    id: 'voice',
    title: 'Voice calls',
    group: 'Voice',
    intro: 'Talking to a chat out loud: the voice engine, how it sounds, and who it recognises.',
    experimental: 'experimentalCalls',
    sections: [
      {
        title: 'Call',
        entries: [
          'call-mode',
          'voice-agent',
          'voice-start-messages',
          'direct-call-setup',
          'prompt:voice.direct-call-reply',
          'manager-address-word',
          'hands-free-follow-up',
          'pause-when-quiet',
          'call-sound-volume',
        ],
      },
      {
        title: 'Fine tuning',
        entries: [
          'direct-vad-threshold',
          'direct-vad-min-speech',
          'direct-turn-complete',
          'stt-no-speech',
          'stt-logprob',
          'direct-interrupt',
          'direct-end-band',
          'direct-pause',
          'direct-turn-end-enabled',
          'direct-turn-end',
          'flux-eot-threshold',
          'flux-eager',
          'flux-eot-timeout',
        ],
      },
      { title: 'Video', entries: ['video-sharpness'] },
      { title: 'Cost', entries: ['call-cost-warn', 'call-cost-stop', 'call-cost-stop-usd'] },
      {
        title: 'Agents calling you',
        entries: ['agents-can-call', 'agent-call-auto-answer', 'call-full-screen-ring'],
      },
      { title: 'Voice devices', entries: ['voice-devices'] },
      { title: 'Who is speaking', entries: ['voice-profiles'] },
      {
        title: 'Instructions',
        entries: [
          'prompt:voice.instructions',
          'prompt:voice.relay.handoff-answer',
          'prompt:voice.relay.chat-reply',
          'prompt:voice.relay.unprompted',
          'prompt:voice.relay.failure',
          'prompt:voice.manager.prompt',
          'prompt:voice.guest',
        ],
      },
      {
        title: 'Spoken alerts',
        entries: ['tts-backend', 'tts-deepinfra-model', 'tts-voice', 'tts-elevenlabs-model'],
      },
      { title: 'Voice-only app', entries: ['voice-only-app'] },
      { title: 'Usage', entries: ['voice-usage'] },
    ],
  },
  {
    id: 'read-aloud',
    title: 'Read aloud',
    group: 'Voice',
    intro: 'Hearing messages in a voice you choose.',
    experimental: 'experimentalReadAloud',
    sections: [{ entries: ['read-aloud-voice', 'read-aloud-rate'] }],
  },
  {
    id: 'dictation',
    title: 'Dictation',
    group: 'Voice',
    intro: 'Speaking instead of typing in the message box.',
    sections: [
      { title: 'Dictate with', entries: ['dictation-engines', 'dictation-tidy'] },
      {
        title: 'When to send',
        entries: ['dictation-turn-detection-toggle', 'dictation-pause'],
      },
      { title: 'Shortcut', entries: ['dictate-chord'] },
    ],
  },
  {
    id: 'meetings',
    title: 'Meetings',
    group: 'Voice',
    intro: "Live notes, actions and research while you're in a meeting.",
    experimental: 'experimentalMeetings',
    sections: [
      {
        entries: ['meeting-engine', 'meeting-engine-keys', 'meeting-names-toggle'],
      },
      {
        title: 'Models',
        entries: ['meeting-analysis-model', 'meeting-cleanup-model', 'meeting-research-model'],
      },
      {
        title: 'Timing',
        entries: ['meeting-analyse-seconds', 'meeting-research-seconds'],
      },
      {
        title: 'Prompts',
        entries: ['prompt:meeting.now', 'prompt:meeting.notes', 'prompt:meeting.actions'],
      },
    ],
  },

  {
    id: 'provider-settings',
    title: 'Provider settings',
    group: 'Advanced',
    intro: "What each provider's own tooling is told, the same on every host.",
    sections: [
      { entries: ['provider-own-settings'] },
      {
        title: 'Added to Claude Code',
        entries: ['prompt:agent.tools-guidance', 'prompt:agent.system-prompt'],
      },
      { entries: ['claude-settings-json'] },
    ],
  },
  {
    id: 'hooks',
    title: 'Hooks',
    group: 'Advanced',
    intro: 'Scripts that run when things happen in a chat.',
    experimental: 'experimentalHooks',
    sections: [{ entries: ['hooks-list'] }],
  },
  {
    id: 'apps',
    title: 'Connected apps',
    group: 'Advanced',
    intro: 'Apps that can send messages to chats and show what agents post back.',
    platforms: ['web'],
    sections: [{ entries: ['connected-apps'] }],
  },
  {
    id: 'computer',
    title: 'Computer use',
    group: 'Advanced',
    intro: 'What agents may do with the apps, screen, mouse and keyboard on each host.',
    experimental: 'experimentalComputerUse',
    sections: [{ entries: ['computer-hosts'] }],
  },
  {
    id: 'identity',
    title: 'Agent identity',
    group: 'Advanced',
    intro: 'How your agent identifies itself to the websites it visits.',
    sections: [
      {
        title: 'Public details',
        entries: ['identity-name', 'identity-description', 'identity-operator', 'identity-contact'],
      },
      { entries: ['identity-status', 'identity-enabled'] },
      { entries: ['identity-cloudflare'] },
    ],
  },

  {
    id: 'shortcuts',
    title: 'Shortcuts',
    group: 'App',
    intro: 'Keyboard shortcuts.',
    platforms: ['web'],
    sections: [{ entries: ['shortcuts-list'] }],
  },
  {
    id: 'updates',
    title: 'Updates',
    group: 'App',
    intro: "The version you're on, and how updates arrive.",
    sections: [
      {
        entries: [
          'updates-status',
          'updates-phone',
          'auto-update-toggle',
          'release-channel',
          'updates-hosts',
        ],
      },
      { title: 'Exits', entries: ['updates-exit-log', 'updates-updater-log'] },
    ],
  },
  {
    id: 'experimental',
    title: 'Experimental features',
    group: 'App',
    intro: "Features that aren't finished yet. Each one has its own switch.",
    sections: [{ entries: Object.keys(EXPERIMENTAL_ENTRIES) as SettingId[] }],
  },
  {
    id: 'bugs',
    title: 'Bug reports',
    group: 'App',
    intro: 'Errors Patch has found, and the reports it has sent.',
    sections: [{ entries: ['issue-reporting', 'share-crash-reports'] }],
  },
  {
    id: 'report',
    title: 'Report a problem',
    group: 'App',
    intro: 'Open a GitHub issue with the versions and logs you choose.',
    sections: [{ entries: ['report-problem'] }],
  },
  {
    id: 'account',
    title: 'Account',
    group: 'App',
    intro: 'This device, your account and the server it talks to.',
    sections: [
      { entries: ['account-device'] },
      { entries: ['account-details', 'account-remote', 'account-connection'] },
      { entries: ['sync-position-toggle'] },
      { entries: ['timezone-select'] },
      { title: 'Handover', entries: ['account-handover'] },
    ],
  },
];
