// The hook that keeps a Codex chat from this host's keys (spec/10 § The authority of a turn): Codex runs a
// command of ours before each tool call, in every approval mode, and is refused by its exit code.

import { createHash } from 'node:crypto';
import { resolveKeyGuard } from './bootResolve.js';
import { patchHomeFrom } from './config.js';
import { CODEX_KEY_GUARD_ENV, type CodexKeyGuardSettings } from './keyGuard.js';
import { prompts } from './promptStore.js';

/** What Codex calls the first hook given on its command line. */
const HOOK_KEY = '/<session-flags>/config.toml:pre_tool_use:0:0';
const TIMEOUT_SEC = 30;

/** Anything that stops the guard from answering refuses the call: Codex lets one through on any code but 2. */
function guardCommand(): string {
  const { command, args } = resolveKeyGuard();
  return `${[command, ...args].map((a) => `"${a}"`).join(' ')} || exit 2`;
}

/** What the guard is told, through the environment Codex starts it with. */
export function codexKeyGuardEnv(): Record<string, string> {
  const settings: CodexKeyGuardSettings = {
    patchHome: patchHomeFrom(process.env),
    refusal: prompts.text('denial.host-keys'),
  };
  return { [CODEX_KEY_GUARD_ENV]: JSON.stringify(settings) };
}

/**
 * Codex's settings for the hook. Codex runs a hook only once its exact definition is trusted, by this
 * hash; the user's own hooks keep the trust they have.
 */
export function codexKeyGuardConfig(): string[] {
  const command = guardCommand();
  const definition = {
    event_name: 'pre_tool_use',
    hooks: [{ async: false, command, timeout: TIMEOUT_SEC, type: 'command' }],
    matcher: '*',
  };
  const hash = createHash('sha256').update(JSON.stringify(definition)).digest('hex');
  return [
    `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(command)},timeout=${TIMEOUT_SEC}}]}]`,
    `hooks.state={${JSON.stringify(HOOK_KEY)}={trusted_hash="sha256:${hash}"}}`,
  ];
}

interface HookListing {
  data?: { hooks?: { key?: string; enabled?: boolean; trustStatus?: string }[] }[];
}

/** Codex skips a hook it does not trust without a word, so a chat starts only once it says it will run this one. */
export async function requireCodexKeyGuard(
  client: { request(method: string, params: Record<string, unknown>): Promise<object> },
  cwd: string,
): Promise<void> {
  const listed = (await client.request('hooks/list', { cwds: [cwd] })) as HookListing;
  const hook = listed.data?.flatMap((d) => d.hooks ?? []).find((h) => h.key === HOOK_KEY);
  if (hook?.enabled !== true || hook.trustStatus !== 'trusted') {
    throw new Error(
      `Codex will not run the hook that keeps a chat from this computer's keys (${hook === undefined ? 'not listed' : `enabled: ${String(hook.enabled)}, trust: ${hook.trustStatus}`}), so the chat was not started. A policy on this computer may allow only managed hooks.`,
    );
  }
}
