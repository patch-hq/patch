// Agents: what new chats start with, how chats and jobs behave, goals, memory
// and the Manager.

import { AUTO_JOB_LABEL } from '../../autoJobs.js';
import { HANDS_FREE_FOLLOW_UP_CHOICES } from '../../audio.js';
import {
  CONTEXT_NOTES_LABELS,
  DEFAULT_CLEANUP_PERIOD_DAYS,
  MANAGER_WAKE_INTERVAL_CHOICES,
  NEEDS_YOU_REMINDER_CHOICES,
} from '../../events.js';
import { GOAL_STRICTNESS_LABELS, strictnessFromSetting } from '../../goals.js';
import { permissionModeStartNote } from '../../permissionModeCopy.js';
import { choice, custom, local, model, number, prompt, text, time, toggle } from '../define.js';
import { hourOptions, minutesLabel, offOrCount, permissionModeOptions } from '../choices.js';

const webAndDesktop = ['web'] as const;
const phoneOnly = ['phone'] as const;

export const AGENT_ENTRIES = {
  'default-model': model({ path: 'defaultModel', label: 'Model for new chats' }),
  'permission-default': choice({
    path: 'permissionModeDefault',
    label: 'Permission mode',
    hint: (s) => permissionModeStartNote(s.permissionModeDefault),
    options: permissionModeOptions,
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
  'agents-control-chats-toggle': toggle({
    path: 'agentsControlChats',
    label: 'Let agents control chats',
    hint: 'An agent can snooze another chat, for example when you ask the Manager to.',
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
  'cleanup-period-days': number({
    path: 'cleanupPeriodDays',
    label: 'Delete old chats and worktrees after',
    unit: 'days',
    min: 1,
    default: DEFAULT_CLEANUP_PERIOD_DAYS,
    off: { value: 0, label: 'Never' },
  }),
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
  'read-aloud-rate': local({ label: 'Read aloud speed', platforms: phoneOnly }),

  'goal-model': model({
    path: 'goalModel',
    label: 'Judge model',
    hint: 'Judges every chat, whatever model the chat runs.',
  }),
  'needs-you-reminder': choice({
    path: 'needsYouReminderMinutes',
    label: 'Remind me when a chat needs me',
    hint: 'Until I answer or open it. Never while it is snoozed.',
    options: NEEDS_YOU_REMINDER_CHOICES.map((value) => ({
      value,
      label: value === 0 ? 'Off' : `Every ${minutesLabel(value)}`,
    })),
  }),
  'goal-stringency': choice({
    path: 'goalStringency',
    label: 'Default judge',
    options: ([1, 2, 3] as const).map((value) => {
      const strictness = GOAL_STRICTNESS_LABELS[strictnessFromSetting(value)];
      return { value, label: `${value} · ${strictness.label}`, hint: strictness.detail };
    }),
  }),
  'prompt:goal.judge.core': prompt({ promptId: 'goal.judge.core', title: 'Judge instructions' }),
  'prompt:goal.judge.guidance': prompt({
    promptId: 'goal.judge.guidance',
    title: 'Extra guidance',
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

  'manager-home': custom({ label: 'Home' }),
  'prompt:agent.manager-prompt': prompt({ promptId: 'agent.manager-prompt', title: 'Prompt' }),
  'prompt:voice.manager.prompt': prompt({ promptId: 'voice.manager.prompt', title: 'Call prompt' }),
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
  'manager-context-window': number({
    path: 'managerContextWindow',
    label: 'Start fresh after',
    unit: 'messages',
    hint: (s) => `Keeps the last ${Math.max(1, Math.floor(s.managerContextWindow / 2))}`,
  }),
  'special-thread-model': model({ path: 'specialThreadModel', label: 'Model' }),
  'rotation-enabled': toggle({ path: 'rotationEnabled', label: 'Start a fresh session daily' }),
  'rotation-time': time({ path: 'rotationTime', label: 'At' }),
  'manager-address-word': text({ path: 'addressWord', label: 'Address word' }),
  'hands-free-follow-up': choice({
    path: 'handsFreeFollowUpSeconds',
    label: 'Hands-free follow-up',
    options: HANDS_FREE_FOLLOW_UP_CHOICES.map((value) => ({
      value,
      label: offOrCount('s')(value),
    })),
  }),
} as const;
