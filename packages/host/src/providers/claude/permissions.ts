import { isAbsolute, join } from 'node:path';
import { readSidecar, type DocMode } from '../../docSidecar.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type { CanUseTool, Query } from '@anthropic-ai/claude-agent-sdk';

import { SdkEnvelope, SdkRunOptions } from '../../sdkBackend.js';

/**
 * Native Claude Code tools that are INERT in the host and must be removed from
 * the model's context (principles.md § Tool ownership). The `Cron*` family
 * assumes a resident Claude Code process with its own scheduler — in the host
 * each turn's `query()` runs to completion and exits, and we wire no Claude
 * cron/hooks, so an in-session cron has nothing to fire it. Leaving them visible
 * is a trap: the model is trained to reach for `CronCreate`, "schedules" a
 * reminder, and nothing ever fires. Patch owns durable scheduling via
 * `patch_wake_me` (self-wake, spec/02) and `patch_job_*` (jobs, spec/08).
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
 * has no pid for it (only an inherited output file, like the `Bash`
 * `run_in_background` case below), so `TaskStop` can't reliably end it either.
 * `patch_watch`/`patch_watch_stop` are the durable equivalent: the host
 * spawns the command directly, holds a real pid, and re-attaches across a
 * restart.
 *
 * `PushNotification` delivers to Claude's own companion app, which the user does
 * not use — never to the user's actual phone. `patch_notify` is the
 * equivalent that reaches him.
 *
 * `disallowedTools` removes them from context entirely (SDK option semantics).
 * Note `Bash`'s `run_in_background` flag is handled separately, in
 * `buildCanUseTool` below — Bash stays allowed for everything else it does, so
 * a blanket disallow here would be wrong; only the one flag is dead.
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
 * Native tools whose OWN backgrounding flag (`run_in_background: true`) is
 * disabled, per `buildCanUseTool` below. Keyed here rather than inline so the
 * deny check and its rationale live in one place. Native Agent/Task are
 * removed wholesale above; Patch's own patch_agent handles subagents.
 */
const RUN_IN_BACKGROUND_TOOLS = new Set(['Bash']);

/**
 * A Bash command that signals intent to outlive the agent turn: `nohup`,
 * `setsid` or `disown`. The per-turn claude process runs under
 * `systemd-run --scope` in the work slice (workSlice.ts), and that scope is torn
 * down when the TURN ends — a cgroup kill, so detaching from the process group
 * does not help. Background processes survive across tool calls inside one turn
 * (so a plain `&` is left alone) but die at turn end, and `pgrep -f` can match
 * the agent's own command line, making a dead process look alive.
 */
export function detachesFromBashCall(command: unknown): boolean {
  if (typeof command !== 'string') return false;
  return /(^|[\s;&|(])(nohup|setsid|disown)(\s|$)/.test(command);
}

function detachDenyMessage(): string {
  return (
    'nohup/setsid/disown will not make this outlive the turn: the turn runs in a systemd scope that ' +
    'is torn down when the turn ends (a cgroup kill), taking every process in it. Use ' +
    'patch_watch(command, description, timeoutSec) instead — the host owns the process, it survives ' +
    'the turn, and patch_watch_output shows what it has printed so far (e.g. an `aws sso login ' +
    '--use-device-code` URL and code). A plain `&` that only needs to live within this turn is fine.'
  );
}

/**
 * The message shown to the AGENT (not the user) when it reaches for native
 * backgrounding. Doubles as the "point the agent at patch_watch" guidance this
 * codebase would otherwise need more system prompt for (patch appends only the
 * tools guidance, see the comment on `SHARED_OPTS`) — delivered
 * exactly when it's relevant instead of prepended to every turn.
 */
function backgroundToolDenyMessage(toolName: string): string {
  return (
    `${toolName}'s run_in_background is disabled. The SDK spawns that process INSIDE its own ` +
    'process tree, so the host never gets a real pid for it — only an inherited output file it ' +
    "can find indirectly (via lsof) — which means it can't be killed reliably and can't survive a " +
    'host restart (backgroundTaskStats.ts). Use patch_watch(command, description) instead: the ' +
    'host spawns it directly, holds a real pid, can kill it outright, re-attaches to it across a ' +
    'restart, and delivers a message into this chat when it finishes.'
  );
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

/**
 * spec/14 § Document editor — Propose/Comment mode: `Edit`/`Write` on a `.md`
 * file whose sidecar mode is `propose` or `comment` is refused, naming the
 * mode, rather than landing a direct change the mode exists to prevent. A
 * fixed policy check, same reasoning (and same BEFORE-`onPermissionRequest`
 * placement) as the `run_in_background` one below — it must hold under
 * `bypassPermissions` too, not just whichever mode would otherwise escalate to
 * the user. `null` means this call is none of its business (not Edit/Write,
 * not a `.md` path, or the mode is `change`) and falls through to the normal
 * gate. Reads the sidecar synchronously off disk — same process, same cost as
 * any other `fs` call on the chat's own folder.
 */
function denyForDocMode(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
): { behavior: 'deny'; message: string } | null {
  if (toolName !== 'Edit' && toolName !== 'Write') return null;
  const filePath = input['file_path'];
  if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.md')) return null;
  const abs = isAbsolute(filePath) ? filePath : join(cwd, filePath);
  let mode: DocMode;
  try {
    mode = readSidecar(abs).mode;
  } catch {
    // A sidecar that fails to parse is a bug to surface loudly elsewhere
    // (docSidecar.ts's own read path), not a reason to block an edit here.
    return null;
  }
  if (mode === 'change') return null;
  const tool = toolName === 'Edit' ? 'patch_doc_suggest' : 'patch_doc_suggest or patch_doc_comment';
  return {
    behavior: 'deny',
    message:
      `This document is open in ${mode} mode — direct ${toolName} is refused. ` +
      `Use ${tool} instead, or ask the user to switch the document back to Change mode.`,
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
 *
 * Also where `Bash`'s native `run_in_background` is refused outright,
 * BEFORE `onPermissionRequest` is even asked — this is a fixed host policy
 * (backgroundTaskStats.ts's "we can never get a pid for this" limitation), not
 * a per-mode approval decision, so it must not depend on whether the SDK would
 * have escalated an ordinary call to the user under this turn's permission
 * mode. `canUseTool` is the same choke point the SDK already escalates its own
 * rare safety-check calls through even under `auto`/`bypassPermissions` (see
 * the sensitive-file case in sdkBackend's mock), so a fixed policy check here
 * runs on the same terms.
 */
export function buildCanUseTool(
  onPermissionRequest: NonNullable<SdkRunOptions['onPermissionRequest']>,
  cwd: string,
  currentMode: () => NonNullable<SdkRunOptions['permissionMode']>,
): CanUseTool {
  return async (toolName, input, sdkCtx) => {
    if (RUN_IN_BACKGROUND_TOOLS.has(toolName) && input['run_in_background'] === true) {
      return { behavior: 'deny', message: backgroundToolDenyMessage(toolName) };
    }
    if (toolName === 'Bash' && detachesFromBashCall(input['command'])) {
      return { behavior: 'deny', message: detachDenyMessage() };
    }
    const docDenial = denyForDocMode(toolName, input, cwd);
    if (docDenial !== null) return docDenial;
    const result = await onPermissionRequest({
      tool: toolName,
      args: input,
      ...(sdkCtx.description !== undefined ? { description: sdkCtx.description } : {}),
      ...(sdkCtx.decisionReason ? { decisionReason: sdkCtx.decisionReason } : {}),
    });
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
