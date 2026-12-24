/** What one goal check may use: the host counts the chat reads; the SDK counts steps. */
export const JUDGE_LIMITS = {
  /** Bytes the chat-reading tools may return in one check. */
  readBytes: 200 * 1024,
  /** Calls the chat-reading tools may take in one check. */
  readCalls: 30,
  /** Steps one check may take, native tools included. */
  steps: 40,
} as const;

/** The built-in tools a judge chat has. */
export const JUDGE_NATIVE_TOOLS = ['Read', 'Grep', 'Glob'];

/** The Patch tools a judge chat is offered, as other chats know them. Any other is never offered. */
export const JUDGE_TOOL_NAMES = [
  'patch_peek',
  'patch_history',
  'patch_search_chats',
  'judge_status',
] as const;

/** The same tools as the SDK names them, each allowed without asking, since nobody can approve one. */
export const JUDGE_PATCH_TOOLS = JUDGE_TOOL_NAMES.map((name) => `mcp__patch__${name}`);
