// Agents: what new chats start with, how chats and jobs behave, goals, memory
// and the Manager.

import {
  ACCESS_ROW_LABELS,
  CONTROL_PATCH_HINT,
  ACCESS_SETTINGS,
  ACCESS_SETTING_LABELS,
  ACCOUNTS_ALLOW_WARNING,
  type SettingGroup,
} from '../../access/group.js';
import {
  OUTSIDE_CONTENT_LABEL,
  OUTSIDE_CONTENT_OPTION_LABELS,
  OUTSIDE_CONTENT_WARNING,
} from '../../sensitive/setting.js';
import { AUTO_JOB_LABEL } from '../../autoJobs.js';
import { CONTEXT_NOTES_LABELS, MANAGER_WAKE_INTERVAL_CHOICES } from '../../events.js';
import { choice, custom, local, model, number, prompt, time, toggle } from '../define.js';
import { hourOptions, minutesLabel } from '../choices.js';

const webAndDesktop = ['web'] as const;

// One group's row on Agent access: off, ask or allow. Allowing accounts is put to the person first.
const accessRow = (group: SettingGroup) =>
  choice({
    path: `agentAccess.${group}`,
    label: ACCESS_ROW_LABELS[group],
    ...(group === 'patch' ? { hint: CONTROL_PATCH_HINT } : {}),
    control: { web: 'select', phone: 'picker' },
    options: ACCESS_SETTINGS.map((value) => ({
      value,
      label: ACCESS_SETTING_LABELS[value],
      ...(group === 'accounts' && value === 'allow' ? { confirm: ACCOUNTS_ALLOW_WARNING } : {}),
    })),
  });

export const AGENT_ENTRIES = {
  'default-model': model({ path: 'defaultModel', label: 'Model for new chats' }),
  'spawn-default-model': model({
    path: 'spawnDefaultModel',
    label: 'Model for chats agents start',
  }),
  'question-expiry-toggle': toggle({
    path: 'questionExpiry',
    label: 'Expire unanswered questions',
  }),
  'question-expiry-seconds': number({
    path: 'questionExpirySeconds',
    label: 'Expire after',
    unit: 'seconds',
  }),
  'prompt:agent.question-expired': prompt({
    promptId: 'agent.question-expired',
    title: 'When a question times out',
  }),
  'access-patch': accessRow('patch'),
  'access-accounts': accessRow('accounts'),
  'access-browser': accessRow('browser'),
  'access-devices': accessRow('devices'),
  'access-screens': custom({ label: 'Use the screen, mouse and keyboard' }),
  'access-files': custom({ label: 'Files and commands in new chats' }),
  'access-folders': custom({ label: 'Trusted folders' }),
  'outside-content': choice({
    path: 'outsideContent',
    label: OUTSIDE_CONTENT_LABEL,
    control: { web: 'select', phone: 'picker' },
    options: [
      { value: 'ask', label: OUTSIDE_CONTENT_OPTION_LABELS.ask },
      {
        value: 'settings',
        label: OUTSIDE_CONTENT_OPTION_LABELS.settings,
        confirm: OUTSIDE_CONTENT_WARNING,
      },
    ],
  }),
  'watch-check-in-minutes': number({
    path: 'watchCheckInMinutes',
    label: 'Check in every',
    unit: 'minutes',
  }),
  'prompt:agent.watch-check-in': prompt({
    promptId: 'agent.watch-check-in',
    title: 'Check-in message',
  }),
  'provider-context-verbosity': choice({
    path: 'providerContextVerbosity',
    label: 'Context notes',
    options: Object.entries(CONTEXT_NOTES_LABELS).map(([value, label]) => ({
      value: value as keyof typeof CONTEXT_NOTES_LABELS,
      label,
    })),
  }),

  'auto-job-title-toggle': toggle({ path: 'autoJobs.title', label: AUTO_JOB_LABEL.title }),
  'auto-job-toolRunLabels-toggle': toggle({
    path: 'autoJobs.toolRunLabels',
    label: AUTO_JOB_LABEL.toolRunLabels,
  }),
  'auto-job-sendBackSummary-toggle': toggle({
    path: 'autoJobs.sendBackSummary',
    label: AUTO_JOB_LABEL.sendBackSummary,
  }),
  'background-account-select': custom({ label: 'Account' }),
  'small-job-models-input': custom({ label: 'Models' }),
  'archived-session-history-days': number({
    path: 'archivedSessionHistoryDays',
    label: 'Keep session history for archived chats',
    hint: "After a chat has been archived this long, the provider's memory of it is cleared. Patch's own record of the chat is always kept. A cleared chat can still be read, but can't be continued with the provider's full memory.",
    unit: 'days',
    min: 1,
    default: 0,
    off: { value: 0, label: 'Forever' },
  }),
  'session-history': custom({ label: 'Session history stored' }),
  'group-sort-select': local({ label: 'Order projects by', platforms: webAndDesktop }),
  'snooze-morning-hour': choice({
    path: 'snoozeMorningHour',
    label: 'Morning',
    options: hourOptions,
  }),
  'snooze-evening-hour': choice({
    path: 'snoozeEveningHour',
    label: 'Evening',
    options: hourOptions,
  }),

  'goal-model': model({
    path: 'goalModel',
    label: 'Judge model',
    hint: 'Judges every chat, whatever model the chat runs.',
  }),
  'prompt:goal.judge.guidance': prompt({
    promptId: 'goal.judge.guidance',
    title: 'Judge instructions',
    emptyLabel: 'None',
  }),

  'job-default-model': model({ path: 'jobDefaultModel', label: 'Default model for jobs' }),
  'agent-default-model': model({ path: 'agentDefaultModel', label: 'Default model for agents' }),
  'prompt:job.autonomy': prompt({ promptId: 'job.autonomy', title: 'Autonomy prompt' }),

  'harness-memory-enabled': toggle({
    path: 'harnessMemoryEnabled',
    label: 'Remember between chats',
  }),
  'memories-browser': custom({ label: 'Memories' }),

  'prompts-editor': custom({ label: 'Prompts' }),

  'manager-auto': custom({ label: 'Auto manager' }),
  'manager-home': custom({ label: 'Home' }),
  'prompt:agent.manager-prompt': prompt({ promptId: 'agent.manager-prompt', title: 'Prompt' }),
  'manager-finished-status': custom({ label: 'Finished chats' }),
  'manager-wake-mode': choice({
    path: 'managerWake',
    label: 'Send to the Manager',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'each', label: 'Each one' },
      { value: 'batched', label: 'Batched' },
    ],
  }),
  'manager-wake-interval': choice({
    path: 'managerWakeIntervalMinutes',
    label: 'Every',
    options: MANAGER_WAKE_INTERVAL_CHOICES.map((value) => ({ value, label: minutesLabel(value) })),
    disabledWhen: (s) => s.managerWake !== 'batched',
    control: { web: 'slider', phone: 'chips' },
  }),
  'manager-session': custom({ label: 'This session' }),
  'special-thread-model': model({ path: 'specialThreadModel', label: 'Model' }),
  'rotation-enabled': toggle({ path: 'rotationEnabled', label: 'Start a fresh session daily' }),
  'rotation-time': time({ path: 'rotationTime', label: 'At' }),
} as const;
