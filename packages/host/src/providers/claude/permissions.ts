import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';
import { patchHomeFrom } from '../../config.js';
import { reachesHostKeys } from '../../keyGuard.js';
import { prompts, type PromptStore } from '../../promptStore.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type { CanUseTool, HookCallbackMatcher, Query } from '@anthropic-ai/claude-agent-sdk';

import { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';

/**
 * Native Claude Code tools that are INERT in the host and must be removed from
 * the model's context (principles.md § Tool ownership). The `Cron*` family
 * assumes a resident Claude Code process with its own scheduler — in the host
 * each turn's `query()` runs to completion and exits, and we wire no Claude
 * cron/hooks, so an in-session cron has nothing to fire it. Leaving them visible
 * is a trap: the model is trained to reach for `CronCreate`, "schedules" a
 * reminder, and nothing ever fires. Patch owns durable scheduling via
 * `patch_wake_me` (self-wake, spec/02) and `patch jobs …` (jobs, spec/08).
 *
 * `SendMessage` and `ListAgents` assume a resident multi-agent "team" the SDK's
 * own harness tracks in-process — the host runs one chat as one `query()` per
 * turn, so there is no such roster to message or list; a call would address a
 * teammate that was never created. `ScheduleWakeup` is the same trap as `Cron*`
 * for the identical reason (docs/harness-parity.md): it schedules against a
 * resident process this host does not keep between turns. Patch's equivalent
 * is `patch_send_to` (cross-CHAT, not cross-teammate) and `patch_wake_me`.
 *
 * `Agent` (named `Task` in older Claude Code) and `Workflow` are disallowed:
 * they run inside the SDK process tree, outside Patch's durable lifecycle and
 * parent/child accounting. Patch owns subagents through `patch_agent`.
 *
 * `Monitor` and `TaskStop` are the same trap by a different route: `Monitor`
 * starts a background script inside the turn's own process, so a host
 * restart kills the watcher silently — and even while it's alive, the host
 * has no pid for it (only an inherited output file), so `TaskStop` can't
 * reliably end it either.
 * `patch_watch`/`patch_watch_stop` are the durable equivalent: the host
 * spawns the command directly, holds a real pid, and re-attaches across a
 * restart.
 *
 * `PushNotification` delivers to Claude's own companion app, which the user does
 * not use — never to the user's actual phone. `patch_notify` is the
 * equivalent that reaches him.
 *
 * `disallowedTools` removes them from context entirely (SDK option semantics).
 * `Bash`'s own `run_in_background` flag is switched off in env.ts, and a command
 * that detaches is refused by `detachRefusalHooks` below.
 */
export const DISALLOWED_NATIVE_TOOLS = [
  'Agent',
  'Task',
  'Workflow',
  'CronCreate',
  'CronList',
  'CronDelete',
  'SendMessage',
  'ListAgents',
  'ScheduleWakeup',
  'Monitor',
  'TaskStop',
  'PushNotification',
] as const;

/**
 * A Bash command that starts something meant to outlive it: `nohup`, `setsid` or
 * `disown` where a command begins, or a backgrounded subshell `( … &)`. Nothing
 * reports such a process back to the chat, so the agent would wait on a result
 * that never comes; `patch_watch` is the host-owned way. A plain `&` that lives
 * only as long as the command is left alone.
 */
export function detachesFromBashCall(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  return /(^|[;&|(\n]|\$\()\s*(nohup|setsid|disown)\b|&\s*\)/m.test(command);
}

export function detachDenyMessage(store: PromptStore = prompts): string {
  return store.text('denial.detach');
}

/**
 * Refuses a detaching Bash command. A PreToolUse hook, not `canUseTool`, because the SDK skips
 * `canUseTool` for ordinary calls under `bypassPermissions`, which is how most chats run.
 */
export function detachRefusalHooks(): HookCallbackMatcher[] {
  return [
    {
      matcher: '^Bash$',
      hooks: [
        async (input) =>
          detachesFromBashCall(
            (input as { tool_input?: { command?: unknown } }).tool_input?.command,
          )
            ? {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: detachDenyMessage(),
                },
              }
            : {},
      ],
    },
  ];
}

/**
 * Refuses a call that reaches the host's own keys, from any tool (spec/10 § The authority of a turn). A
 * PreToolUse hook, so it holds under every permission mode. `only` answers, per call, the folders of the
 * Patch home a restricted run may name, or undefined while the run is not restricted.
 */
export function hostKeyHooks(
  only?: () => string[] | undefined,
  patchHome = patchHomeFrom(process.env),
): HookCallbackMatcher[] {
  return [
    {
      hooks: [
        async (input) => {
          const call = input as { tool_name: string; tool_input: unknown; cwd: string };
          const guard = { patchHome, cwd: call.cwd, only: only?.() };
          return reachesHostKeys(call.tool_name, call.tool_input, guard)
            ? {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: prompts.text('denial.host-keys'),
                },
              }
            : {};
        },
      ],
    },
  ];
}

const READ_TOOLS = /^(Read|Grep|Glob)$/;

/** The path a Read, Grep or Glob call names, or null when it names none (the search then runs in the folder). */
function readTarget(tool: unknown, input: Record<string, unknown>): string | null {
  const given = input['file_path'] ?? input['path'];
  if (typeof given === 'string') return given;
  const pattern = input['pattern'];
  if (typeof pattern !== 'string') return null;
  return tool === 'Glob' || isAbsolute(pattern) ? pattern : null;
}

/** Whether a read of `target` stays inside `folder`: followed through symlinks where the path exists, as written where it does not. */
export function readsInside(folder: string, target: string): boolean {
  const root = realpathSync(folder);
  const written = resolve(root, target);
  const real = existsSync(written) ? realpathSync(written) : written;
  return real === root || real.startsWith(root + sep);
}

/** Refuses a Read, Grep or Glob that names a path outside `folder`. A PreToolUse hook, so it holds under every permission mode. */
export function confineReadsHooks(folder: string): HookCallbackMatcher[] {
  return [
    {
      matcher: READ_TOOLS.source,
      hooks: [
        async (input) => {
          const { tool_name: tool, tool_input: args } = input as {
            tool_name?: unknown;
            tool_input?: Record<string, unknown>;
          };
          const target = readTarget(tool, args ?? {});
          const inside =
            target === null || readsInside(folder, target.replace(/[*?[{].*$/, '') || '.');
          return inside
            ? {}
            : {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: `Reads are limited to ${folder}.`,
                },
              };
        },
      ],
    },
  ];
}

/**
 * The full `disallowedTools` set for a turn: the always-inert native tools
 * (`DISALLOWED_NATIVE_TOOLS`) plus any the user has switched OFF for this chat
 * (`opts.disabledTools`, patch/todo.md — "turn them on and off"). Deduped so a
 * user disabling a Cron tool doesn't produce a duplicate entry.
 */
export function disallowedToolsFor(opts: SdkRunOptions): string[] {
  return [...new Set([...DISALLOWED_NATIVE_TOOLS, ...(opts.disabledTools ?? [])])];
}

/** `patch_watch` as Claude Code names it. It runs a shell command, so it is asked about as one. */
export const WATCH_TOOL = 'mcp__patch__patch_watch';

/** Whether an allow rule in one of Claude Code's settings files covers `patch_watch`. One that cannot be read may. */
function ruleAllowsWatch(settingsFiles: string[]): boolean {
  const covers = (rule: string): boolean =>
    rule === 'mcp__patch' ||
    (/^mcp__patch__[\w*-]+$/.test(rule) &&
      new RegExp(`^${rule.replace(/\*+/g, '.*')}$`).test(WATCH_TOOL));
  return settingsFiles.some((file) => {
    if (!existsSync(file)) return false;
    try {
      const { permissions } = JSON.parse(readFileSync(file, 'utf8')) as {
        permissions?: { allow?: string[] };
      };
      return permissions?.allow?.some(covers) ?? false;
    } catch {
      return true;
    }
  });
}

/**
 * Sends a `patch_watch` call to `canUseTool`, over any standing allow rule for the tool: every call in the
 * modes that ask before a command, and in auto one that such a rule would let past the classifier. Claude
 * Code drops a rule that allows any Bash command in auto, and not one for this tool. A PreToolUse hook's
 * `ask` is what outranks the rules, and nothing sends the call back to the classifier.
 */
export function watchAskHooks(
  currentMode: () => NonNullable<SdkRunOptions['permissionMode']>,
  settingsFiles: () => string[],
): HookCallbackMatcher[] {
  const asks = (mode: ReturnType<typeof currentMode>): boolean =>
    mode === 'default' ||
    mode === 'acceptEdits' ||
    (mode === 'auto' && ruleAllowsWatch(settingsFiles()));
  return [
    {
      matcher: `^${WATCH_TOOL}$`,
      hooks: [
        async () =>
          asks(currentMode())
            ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } }
            : {},
      ],
    },
  ];
}

/** A `patch_watch` call as the Bash command it runs, for the permission card. */
function watchAsBash(input: Record<string, unknown>): {
  tool: string;
  args: Record<string, unknown>;
  description: string;
} {
  return {
    tool: 'Bash',
    args: {
      command: input['command'],
      ...(input['cwd'] !== undefined ? { cwd: input['cwd'] } : {}),
      description: input['description'],
    },
    description: 'Watch in the background',
  };
}

/**
 * Bridges `SdkRunOptions.onPermissionRequest` to the real SDK's own
 * `canUseTool` gate, translating the host's simplified
 * `{approve, updatedInput?}` into the SDK's `PermissionResult` shape. A deny
 * carries the host's own `denyMessage` where it has one — an expired
 * question is not a refusal, and saying so is the difference between the agent
 * re-asking and the agent acting on a decision nobody made. Otherwise the
 * message is fixed unless the user typed a reason, which arrives as `denyMessage`
 * (spec/03 `chat.permission_response` `reason`).
 */
export function buildCanUseTool(
  onPermissionRequest: NonNullable<SdkRunOptions['onPermissionRequest']>,
  currentMode: () => NonNullable<SdkRunOptions['permissionMode']>,
): CanUseTool {
  return async (toolName, input, sdkCtx) => {
    const watch = toolName === WATCH_TOOL;
    const result = await onPermissionRequest({
      ...(watch
        ? watchAsBash(input)
        : {
            tool: toolName,
            args: input,
            ...(sdkCtx.description !== undefined ? { description: sdkCtx.description } : {}),
            ...(sdkCtx.description !== undefined && sdkCtx.description === input['description']
              ? { agentWords: true as const }
              : {}),
          }),
      ...(sdkCtx.decisionReason ? { decisionReason: sdkCtx.decisionReason } : {}),
    });
    // The card was Bash-shaped: the tool keeps its own input, and there is no rule to add.
    if (watch && result.approve) return { behavior: 'allow', updatedInput: input };
    // An approved ExitPlanMode returns the process to the chat's mode inside the
    // approval itself, so the agent's next tool call cannot race the switch
    // (`returnFromPlanMode` follows the tool_result, which can arrive too late).
    // Read AFTER the approval, not before: "Approve & resume bypass" changes
    // the chat's mode alongside the approval.
    const modeNow = currentMode();
    if (result.approve && toolName === 'ExitPlanMode' && modeNow !== 'plan') {
      return {
        behavior: 'allow',
        updatedInput: result.updatedInput ?? input,
        updatedPermissions: [{ type: 'setMode', mode: modeNow, destination: 'session' }],
      };
    }
    // spec/15 § Chat detail, option 2 — "allow all <tool> during this
    // session": the surface sent `approve_with_session_allow`
    // (chatRunner.ts `permissions.request`/`permissions.respond`), so this
    // call is approved AND the SDK is told to add its own standing rule for
    // the tool, `destination: 'session'` — the SDK stops escalating it to
    // `canUseTool` for the rest of THIS session, rather than Patch tracking a
    // second, parallel always-allow set of its own.
    if (result.approve && result.sessionAllow === true) {
      return {
        behavior: 'allow',
        updatedInput: result.updatedInput ?? input,
        updatedPermissions: [
          { type: 'addRules', rules: [{ toolName }], behavior: 'allow', destination: 'session' },
        ],
      };
    }
    return result.approve
      ? { behavior: 'allow', updatedInput: result.updatedInput ?? input }
      : { behavior: 'deny', message: result.denyMessage ?? 'Permission denied by user' };
  };
}

/**
 * The turn asked for one permission mode and Claude Code is running another —
 * and the mode it landed on is NOT `plan` (spec/02 § Permission mode's
 * plan-mode exception; see `permissionModeMismatchEnvelope` below for that
 * case, which does not throw this).
 *
 * Claude Code resolves `--permission-mode` against its OWN gates — the
 * server-side `tengu_auto_mode_config` circuit breaker, and whether the chosen
 * model supports the mode at all — and where a mode is unavailable it does not
 * refuse: it quietly substitutes another mode and carries on. `auto` on an old
 * CLI build, or `auto` on a model with `supportsAutoMode: false`, both land on
 * `default`.
 *
 * `default` asks the user to approve every tool call that is not already on an
 * allowlist. For an unattended job chat that is not a degraded mode, it is a
 * dead one: nobody is watching the chat it stalls in. And the substitution is
 * invisible — the turn looks like it is running, the agent looks like it is
 * thinking, and the only symptom is that the work never finishes.
 *
 * So patch refuses the turn instead (NO FALLBACK, spec/02 § Permission mode).
 * A chat that cannot run in the mode it was given is a chat that must say so.
 */
export class PermissionModeDowngradedError extends Error {
  constructor(
    readonly requested: string,
    readonly effective: string,
    readonly model?: string,
    readonly claudeCodeVersion?: string,
  ) {
    super(`Claude Code changed permission mode '${requested}' to '${effective}'. Turn refused.`);
    this.name = 'PermissionModeDowngradedError';
  }
}

/**
 * Reads the effective permission mode off Claude Code's `system`/`init`
 * message.
 *
 * `init` is the FIRST message of every query and carries the mode Claude Code
 * actually resolved, so this catches a substitution before a single tool call
 * has run. Returns the effective mode ONLY when it differs from what was
 * requested; `undefined` means either the modes match, or the message carries
 * nothing to check (not an `init` message, or a CLI too old to report the
 * field at all — that is not the same as a mismatch, and inventing one would
 * fail every turn on that host).
 */
export function permissionModeMismatch(
  msg: unknown,
  requested: string,
): { effective: string; model?: string; claudeCodeVersion?: string } | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'system' || m['subtype'] !== 'init') return undefined;
  const effective = m['permissionMode'];
  if (typeof effective !== 'string') return undefined;
  if (effective === requested) return undefined;
  return {
    effective,
    ...(typeof m['model'] === 'string' ? { model: m['model'] } : {}),
    ...(typeof m['claude_code_version'] === 'string'
      ? { claudeCodeVersion: m['claude_code_version'] }
      : {}),
  };
}

/**
 * Turns a mismatch `permissionModeMismatch` found into either an envelope
 * noting the plan-mode exception, or a thrown `PermissionModeDowngradedError`
 * for every other target (spec/02 § Permission mode).
 */
export function permissionModeMismatchEnvelope(
  requested: string,
  found: { effective: string; model?: string; claudeCodeVersion?: string },
): SdkEnvelope {
  const { effective } = found;
  if (effective !== 'plan') {
    throw new PermissionModeDowngradedError(
      requested,
      effective,
      found.model,
      found.claudeCodeVersion,
    );
  }
  return { type: 'system', permissionModeAutoDowngrade: { requested, effective: 'plan' } };
}

export interface LiveRun {
  mode: NonNullable<SdkRunOptions['permissionMode']>;
  query?: Pick<Query, 'setPermissionMode'>;
}

/** The turn in flight for each chat, so a mode change can reach its process. */
export const liveRuns = new Map<string, LiveRun>();

/**
 * Track a turn in flight for `chatId` so `setLiveRunPermissionMode` reaches it.
 * For backends with no process to message (Codex): they read `live.mode` at each
 * decision. Call `release` when the turn ends.
 */
export function trackLiveRun(
  chatId: string,
  mode: NonNullable<SdkRunOptions['permissionMode']>,
): { live: { mode: NonNullable<SdkRunOptions['permissionMode']> }; release: () => void } {
  const live: LiveRun = { mode };
  liveRuns.set(chatId, live);
  return {
    live,
    release: () => {
      if (liveRuns.get(chatId) === live) liveRuns.delete(chatId);
    },
  };
}

/**
 * Move a running plan-mode turn onto `mode` now (e.g. "Approve & resume
 * bypass" on a plan-mode card). No-op for a turn in any other mode, and when the
 * chat has no turn in flight: the change applies from the next turn, which
 * starts on the chat's stored mode.
 */
export async function setLiveRunPermissionMode(
  chatId: string,
  mode: NonNullable<SdkRunOptions['permissionMode']>,
): Promise<void> {
  const live = liveRuns.get(chatId);
  if (!live) return;
  // A switch made while a turn runs applies from the NEXT turn: it never
  // reaches, fails or interrupts the turn in flight. The one exception is a
  // turn sitting in `plan`, which is how "Approve & resume bypass" moves the
  // process out of plan.
  if (live.mode !== 'plan') return;
  live.mode = mode;
  try {
    await live.query?.setPermissionMode(mode);
  } catch (err) {
    // The process closed while the change was in flight: the turn ended, which
    // is the "no turn in flight" case above — the next turn starts on `mode`.
    // Anything else is a real failure and still throws.
    if (err instanceof Error && err.message === 'Query closed before response received') return;
    throw err;
  }
}

/**
 * The agent's own `ExitPlanMode`, once approved, leaves the running process on
 * whatever mode Claude Code picks — not necessarily the one the chat was asked
 * to run under. chatRunner puts the chat's displayed mode back; this puts the
 * process back, so a `bypassPermissions` chat stops asking for approval on
 * every tool call after a plan.
 */
export async function returnFromPlanMode(
  q: Pick<Query, 'setPermissionMode'>,
  envs: readonly SdkEnvelope[],
  requestedMode: NonNullable<SdkRunOptions['permissionMode']>,
): Promise<void> {
  if (requestedMode === 'plan') return;
  const exited = envs.some(
    (e) =>
      e.type === 'tool_result' &&
      e.toolResult?.name === 'ExitPlanMode' &&
      e.toolResult.isError !== true,
  );
  if (exited) await q.setPermissionMode(requestedMode);
}
