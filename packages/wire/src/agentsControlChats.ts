// The retired switch `agentsControlChats`, which Sensitive actions replaced (`sensitive/setting.ts`). What is
// left is the words the checks that still name it use, until each moves to the new system.

/** What an agent is told when `action` needs the switch and it is off. */
export const agentsControlChatsOff = (action: string): string =>
  `${action} needs a person to set Settings → Agents → Sensitive actions to Always allow on a Patch surface. An agent cannot change it.`;

/** The `sourceChatId` a host sends for its own caller, a person at its command line, whom the switch does not govern. */
export const HOST_CALLER_ID = 'cli';
