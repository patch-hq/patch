// The account setting Sensitive actions (spec/10 § Callers) and the words that go with it.

import { z } from 'zod';

export const SENSITIVE_ACTIONS_MODES = ['off', 'ask', 'always'] as const;
export const SensitiveActionsMode = z.enum(SENSITIVE_ACTIONS_MODES);
export type SensitiveActionsMode = z.infer<typeof SensitiveActionsMode>;

export const SENSITIVE_ACTIONS_LABEL = 'Sensitive actions';

export const SENSITIVE_ACTIONS_OPTION_LABELS: Record<SensitiveActionsMode, string> = {
  off: 'Off',
  ask: 'Ask',
  always: 'Always allow',
};

export const ALWAYS_ALLOW_HINT = 'Dangerous: agents can change accounts, keys and computers';

export const ALWAYS_ALLOW_WARNING = {
  title: 'Let agents do anything in Patch?',
  message:
    'Any chat could change your accounts, keys, jobs and computers without asking. A malicious web page could take advantage of that.',
  action: 'Always allow',
} as const;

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

/** Settings only a person on an app may change. A write that names one is refused for every other caller, inside a larger write too. */
export const PROTECTED_SETTING_PATHS: readonly string[] = ['sensitiveActions', 'outsideContent'];

/** The switch this setting replaced. Older apps still write it, and are refused with a message to update. */
export const RETIRED_SETTING_PATHS: readonly string[] = ['agentsControlChats'];

/** Whether an older peer, which knows only `agentsControlChats`, is told agents may reach everything. */
export const agentsControlChatsFor = (mode: SensitiveActionsMode): boolean => mode === 'always';

/** The protocol from which a host asks the server about sensitive actions, and a server answers `approval_required`. */
export const SENSITIVE_ACTIONS_PROTOCOL = 27;
