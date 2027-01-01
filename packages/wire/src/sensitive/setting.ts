// The old Sensitive actions setting, which apps and hosts from before agent access still read, and Work started by webhooks.

import { z } from 'zod';

export const SENSITIVE_ACTIONS_MODES = ['off', 'ask', 'always'] as const;
export const SensitiveActionsMode = z.enum(SENSITIVE_ACTIONS_MODES);
export type SensitiveActionsMode = z.infer<typeof SensitiveActionsMode>;

/** What a turn a webhook started is held to: it asks about everything, or follows the account's settings. */
export const OUTSIDE_CONTENT_MODES = ['ask', 'settings'] as const;
export const OutsideContentMode = z.enum(OUTSIDE_CONTENT_MODES);
export type OutsideContentMode = z.infer<typeof OutsideContentMode>;

export const OUTSIDE_CONTENT_LABEL = 'Work started by webhooks';

export const OUTSIDE_CONTENT_OPTION_LABELS: Record<OutsideContentMode, string> = {
  ask: 'Always ask',
  settings: 'Use my settings',
};

export const OUTSIDE_CONTENT_WARNING = {
  title: 'Let webhooks start work without asking?',
  message:
    'Messages, emails and comments written by other people can wake your chats and jobs. Someone could use one to trick an agent, and you would not be asked first.',
  action: 'Use my settings',
} as const;

/** The protocol from which a host asks the server about sensitive actions, and a server answers `approval_required`. */
export const SENSITIVE_ACTIONS_PROTOCOL = 27;
