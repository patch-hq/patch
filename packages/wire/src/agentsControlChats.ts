// The account switch `agentsControlChats`: its words, shared by Settings and by every refusal that names it.

export const AGENTS_CONTROL_CHATS_LABEL = 'Let agents reach other chats, folders and computers';

export const AGENTS_CONTROL_CHATS_HINT =
  'Off, an agent works in its own folder, with the chats it started and the chat that started it.';

/** What an agent is told when `action` needs the switch and it is off. */
export const agentsControlChatsOff = (action: string): string =>
  `${action} needs a person to turn on Settings → Agent → ${AGENTS_CONTROL_CHATS_LABEL} on a Patch surface. An agent cannot turn it on.`;

/** The `sourceChatId` a host sends for its own caller, a person at its command line, whom the switch does not govern. */
export const HOST_CALLER_ID = 'cli';
