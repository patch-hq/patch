// Abstraction over the Claude Code SDK so tests can substitute a canned
// event stream without `vi.mock` shenanigans.
//
// The real backend imports `@anthropic-ai/claude-agent-sdk` lazily — that
// package has a multi-MB native binary install, and we want test runs to
// be free of that. SDK_BACKEND=mock (default in test stack) skips the import
// entirely. SDK_BACKEND=real loads it.

import { type EffortLevel, type MessageCompaction, type RateLimitWindow } from '@patch/wire';
import { DurableTurn, type DurableTurnRequest } from './durableTurn.js';
import { AGENT_SDK_PACKAGE } from './installPaths.js';
import { McpSupervisor } from './mcpSupervisor.js';
import { skillsReloader } from './projectSkills.js';
import { TurnStoppedError } from './turnStopped.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type { Query, SettingSource } from '@anthropic-ai/claude-agent-sdk';
import {
  BedrockRun,
  buildSdkEnv,
  ExtraMcpServer,
  sdkFlagSettings,
} from './providers/claude/env.js';

import {
  createLimitEventMemory,
  createResultCostDelta,
  handledResultToReplay,
  noteStopReason,
  ProcessExit,
} from './providers/claude/limits.js';
import {
  answerToolOptions,
  boundaryHooks,
  claudeEnsure,
  claudeInstallGate,
  forgetClaudeExecutable,
  forkOptsFor,
  hostOpts,
  inferenceProfileOptions,
  oneShotPrompt,
  SHARED_OPTS,
  skillsMissingFromInit,
  systemPromptOption,
  withMcpSupervisor,
} from './providers/claude/options.js';
import {
  buildCanUseTool,
  disallowedToolsFor,
  LiveRun,
  liveRuns,
  permissionModeMismatch,
  permissionModeMismatchEnvelope,
  returnFromPlanMode,
} from './providers/claude/permissions.js';
import { translateSdkMessage } from './providers/claude/translate.js';
import { realVoiceTurn } from './providers/claude/voice.js';

export interface SdkEnvelope {
  /** What we care about per spec/02-host.md "SDK emits a result message". */
  type:
    | 'assistant'
    | 'assistant_delta'
    | 'user'
    | 'result'
    | 'system'
    | 'tool_use'
    | 'tool_result'
    | 'permission'
    | 'error'
    | 'provider_context';
  /**
   * Raw text content for assistant/user messages, or stringified tool
   * args/results. For `assistant_delta` this is the incremental text chunk to
   * append to the in-flight assistant turn (spec/02 — the SDK runs with
   * `includePartialMessages`, so text streams as `text_delta`s ahead of the
   * turn's final `assistant` message).
   */
  content?: string;
  /** Capture this on result messages → meta.sessionId. */
  sessionId?: string;
  /** Tool-call envelope. */
  tool?: { name: string; args: unknown; callId: string };
  toolResult?: { name: string; callId: string; result: unknown; isError?: boolean };
  /** Permission requests (bypassPermissions usually means we don't see these). */
  permission?: { requestId: string; tool: string; args: unknown; description?: string };
  /**
   * Set on the `system` envelope marking a context compression (spec/02
   * § Context compression). `content` is the one-line record; this carries the
   * figures behind it.
   */
  compaction?: MessageCompaction;
  /**
   * Set on the envelope carrying Claude Code's init message when the mode it
   * resolved differs from the one the turn requested AND the mode it landed
   * on is `plan` (spec/02 § Permission mode's plan-mode exception). Every
   * OTHER substitution target throws `PermissionModeDowngradedError` instead
   * of reaching here — `plan` is the one that is not a dead end, so the run
   * carries on and this just tells the host to record it, the same way a
   * human-chosen mode change is recorded.
   */
  permissionModeAutoDowngrade?: { requested: string; effective: 'plan' };
  errorMessage?: string;
  /**
   * The model's thinking, on its own content-less envelope (spec/04 § History
   * keeps it; no surface renders it).
   */
  thinking?: string;
  /**
   * The harness's own id for the message this envelope came from — Claude
   * Code's message `uuid`, a Codex item id. Recorded with the history record so
   * the two stores can be matched, and so a harness re-sending the same message
   * is recognised.
   */
  nativeId?: string;
  /**
   * Set when this envelope carries an SDK `rate_limit_event` for the
   * account's session (5-hour) or week (7-day) window (spec/10 § Surface in
   * Settings — Usage). Only these two windows are surfaced; `seven_day_opus`,
   * `seven_day_sonnet` and `overage` are per-model/overage detail the SDK also
   * emits under the same event and are not what "session, week" asks for, so
   * they translate to a content-less `system` envelope like any other
   * uninteresting message.
   */
  rateLimit?: { scope: 'session' | 'week'; window: RateLimitWindow };
  /**
   * Set on the `provider_context` envelope — one of Claude Code's OWN
   * `type: "attachment"` stream entries (spec/02 § Provider-level context),
   * translated the same way `history.ts`'s `translateAttachment` does for
   * replay so the live and replayed shapes can't drift.
   */
  providerContext?: { providerType: string; label: string; text: string };
  /**
   * What the harness reported about the request it just ran (spec/04 § Handoff
   * budget): the model's real context window and the input tokens of the
   * request. Feeds the model-limits registry and `handoff.verified`.
   */
  tokenUsage?: { contextWindow?: number; inputTokens?: number };
  /** Origin marker — useful for tests that want to assert ordering. */
  raw?: unknown;
}

/**
 * One tool offered to a one-shot inference through an in-process tool server,
 * for a caller that wants a structured answer rather than text to parse (the
 * goal judge's `give_verdict`). Never run: the call is the answer, and arrives
 * as a `tool_use` envelope named `mcp__<server>__<name>`.
 */
export interface AnswerTool {
  server: string;
  name: string;
  description: string;
  /** JSON Schema of the arguments (an object schema). */
  inputSchema: Record<string, unknown>;
}

export interface SdkRunOptions {
  prompt: string;
  /** One-shot path only: the structured answer tool (see `AnswerTool`). */
  answerTool?: AnswerTool | undefined;
  /**
   * A tool-less, stateless inference rather than a coding-agent turn. This is
   * for titles, labels and small structured classifications: the real backend
   * strips Claude Code's tool catalogue, project/settings context, default
   * agent prompt, adaptive thinking, streaming and transcript persistence.
   *
   * Keeping this as one profile prevents every cosmetic caller from having to
   * remember the same cost-sensitive set of SDK options.
   */
  inferenceProfile?: 'classifier' | 'research' | 'investigator' | undefined;
  /** Images sent alongside `prompt` as content blocks. One-shot path only. */
  images?: Array<{ mediaType: string; data: string }> | undefined;
  cwd: string;
  /**
   * Chat this turn belongs to. Used to key a PERSISTENT streaming-input SDK
   * session (one warm Claude Code process kept alive per chat) when
   * `PATCH_PERSISTENT_SESSIONS=1` — eliminating the ~1.8s per-turn process
   * spawn. Optional so existing call sites / the mock stay valid; the one-shot
   * path (default) ignores it.
   */
  chatId?: string | undefined;
  resumeSessionId?: string | undefined;
  /**
   * Told when the turn's Claude process group could not be reaped — its
   * processes may still be running. See claudeSpawn.ts.
   */
  onReapRefused?: ((message: string) => void) | undefined;
  /**
   * Run claude under a detached per-turn runner so the turn outlives a host
   * restart, or — with `attach` — carry on a turn a previous host started
   * (durableTurn.ts, spec/02 § Turns outlive the host). One-shot path only.
   */
  durableTurn?: DurableTurnRequest | undefined;
  /**
   * Run this turn as the first turn of a FORK of `resumeSessionId` (spec/04 §
   * Branching — editing a user turn starts a new track). The resumed session is
   * replayed only up to `throughNativeId` (the shared prefix; `null` = fork from an
   * empty context) and the turn lands in a BRAND-NEW session, leaving the parent
   * transcript untouched so the original track stays re-openable.
   */
  fork?: { throughNativeId: string | null } | undefined;
  /**
   * The id the provider records this turn's user message under, for a provider
   * that takes one (`branching.userTurnIds`): Patch records it as the message's
   * `nativeRef`, so a side thread can keep the user's own turn.
   */
  promptId?: string | undefined;
  /**
   * The id a NEW session this turn starts (fresh or forked) is to have, for a
   * provider that lets the caller choose, so the user message's `nativeRef`
   * can name its session before the provider reports it.
   */
  newSessionId?: string | undefined;
  abortController: AbortController;
  /** Caller-provided OAuth access token, baked into env. `''` for a Bedrock account. */
  oauthAccessToken: string;
  /**
   * The turn runs on a Claude on Amazon Bedrock account (spec/10 § Backend
   * credentials): Claude Code is pointed at Bedrock with this AWS profile and
   * no Claude credential. Mutually exclusive with a token and a model endpoint.
   */
  bedrock?: BedrockRun | undefined;
  /**
   * Told what Claude Code says the run cost (`total_cost_usd` on its `result`),
   * including a result that reports an error. How a Bedrock account's spend is
   * counted (spec/10 § Spending caps).
   */
  onResultCost?: ((costUsd: number) => void) | undefined;
  /**
   * The most this run may spend, in US dollars: Claude Code stops the query
   * when it is exceeded (`error_max_budget_usd`). Set on every Bedrock run, so
   * a monthly cap holds while turns are running (spec/10 § Spending caps).
   */
  maxBudgetUsd?: number | undefined;
  /** Resolved credit source for this turn. */
  accountId?: string;
  mcpServer?: { command: string; args: string[]; env: Record<string, string> };
  /** SDK `options.model` override (CLI `--model` pass-through; spec/13). */
  model?: string | undefined;
  /**
   * SDK `options.effort` — Claude's thinking-effort level (spec/04 § Effort).
   * Only ever set for a Claude-backend turn; a Codex turn never carries one.
   */
  effort?: EffortLevel | undefined;
  /**
   * Per-host system prompt override (Task 3). When non-empty, passed as
   * `options.systemPrompt` to the SDK query, replacing the SDK default.
   */
  systemPrompt?: string | undefined;
  /**
   * The patch-tools guidance (`toolsPrompt.ts`), or the user's edit of it.
   * Appended to whichever prompt is in force rather than replacing it.
   */
  toolsPrompt?: string | undefined;
  /**
   * Per-host skills to enable (Task 3). Passed as `options.skills`.
   * `'all'` enables every discovered skill; an array enables only those named.
   */
  skills?: string[] | 'all' | undefined;
  /**
   * spec/14 § Agent behavior — the Memory toggle. Claude applies it through
   * the SDK's `settings` flag layer (`autoMemoryEnabled`), the highest-priority
   * settings source, so flipping it is a per-turn override and never a write to
   * a settings file another chat might be reading. Absent: the provider's own.
   */
  memoryEnabled?: boolean;
  /**
   * SDK `options.settingSources` — which filesystem settings layers to load
   * (user/project/local). Omitted ⇒ the SDK default, so every existing call
   * site is unchanged. `[]` loads none (a bare run). Honoured on both the
   * one-shot and the live/persistent session paths.
   */
  settingSources?: SettingSource[] | undefined;
  /**
   * The host's enabled MCP servers (Settings → MCP; `mcpServers.ts`), wired
   * in AFTER `patch` — by `buildSdkEnv` here, and as `config.mcp_servers` by
   * `codexBackend.ts`. Only alongside `mcpServer`: a caller that configured no
   * tools server gets none of these either. Absent/empty ⇒ `patch` alone.
   */
  extraMcpServers?: ExtraMcpServer[] | undefined;
  /**
   * The user turned Patch's own tools server off on this host (Settings → MCP).
   * `patch` is then left out of the wired servers; the rest of the list still
   * goes in. Only meaningful alongside `mcpServer`.
   */
  patchMcpOff?: boolean | undefined;
  /**
   * SDK `options.permissionMode` (spec/13). Defaults to `'auto'`
   * (spec/02-host.md) when unset.
   */
  permissionMode?: 'auto' | 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | undefined;
  /**
   * Tools the user has switched OFF for this chat in the surface's Tools panel
   * (patch/todo.md — "allow the user to turn them on and off"). Merged ON TOP of
   * the always-inert `DISALLOWED_NATIVE_TOOLS` so a disabled tool is removed from
   * the model's context for the turn. Omitted/empty ⇒ every tool available.
   */
  disabledTools?: string[] | undefined;
  /**
   * Gates a tool call that needs a permission decision under the turn's
   * `permissionMode` (spec/02 § Permission mode) — wired to the real SDK's own
   * `canUseTool` (`oneShotRun`/`openPersistSession`) and to the mock's blocking
   * dev triggers (e.g. `[[bash-permission]]`). The caller (chatRunner.ts)
   * supplies this for EVERY mode; the underlying SDK decides whether to
   * actually invoke it, based on ITS OWN per-mode rules AND its own safety
   * checks: `auto`'s model classifier resolves an ordinary prompt itself
   * without reaching here, `acceptEdits` calls it for everything except
   * pre-approved file edits, and `bypassPermissions` normally never calls it
   * — but the SDK can still escalate a rare safety-check case (e.g. a write
   * to a "sensitive file") through this same callback even under `auto` or
   * `bypassPermissions`, so it is never safe to omit this based on mode.
   */
  /**
   * Called after each batch of tool calls and before the model's next step
   * (the SDK's `PostToolBatch` hook). Returns text to put in front of the agent
   * at that point, or undefined when there is nothing waiting. This is how a
   * message sent mid-turn reaches the agent at the next tool boundary instead
   * of after the whole turn.
   */
  onToolBoundary?: () => string | undefined | Promise<string | undefined>;
  onPermissionRequest?: (req: {
    tool: string;
    args: Record<string, unknown>;
    description?: string;
    /** The SDK's own explanation of why it escalated (`auto`'s classifier verdict). */
    decisionReason?: string;
  }) => Promise<{
    approve: boolean;
    updatedInput?: Record<string, unknown>;
    /**
     * What to tell the AGENT about a refusal, when "the user denied this" is
     * not what happened. An unanswered `AskUserQuestion` expires
     * (chatRunner.ts § `answerExpiryPlan`), and reporting that as a
     * denial would have the agent act on a decision the user never made.
     * Internal to the host — the wire protocol carries no deny reason.
     */
    denyMessage?: string;
    /**
     * The surface picked "Yes, allow all `tool` during this session" (spec/15
     * § Chat detail, option 2 — `approve_with_session_allow` on the wire).
     * `buildCanUseTool` turns this into an `updatedPermissions` rule with
     * `destination: 'session'`, so the SDK itself stops escalating `tool` to
     * `canUseTool` for the rest of the session.
     */
    sessionAllow?: boolean;
  }>;
  /**
   * The private config dir the provider runs under for this chat, if it keeps
   * one (the provider's `configDir` trait). Claude's is the chat's own
   * `~/.patch/chats/<chatId>/claude` (spec/04 § History), run as
   * `CLAUDE_CONFIG_DIR`, so the one conversation file is read and written in
   * place on every turn and resume. Absent for the mock and for any caller not
   * passing it: Claude then uses its own default config dir.
   */
  configDir?: string;
  /**
   * An Anthropic-compatible model endpoint the turn runs against instead of
   * Anthropic (spec/02 § Provider adapters): Claude Code is pointed at it with
   * `ANTHROPIC_BASE_URL`, and `model` is the endpoint's own name for the model.
   * No Claude account is used.
   */
  modelEndpoint?: { baseUrl: string; key?: string };
}

export interface SdkBackend {
  /** Spawn a query — returns an async iterable of envelope events. */
  run(opts: SdkRunOptions): AsyncIterable<SdkEnvelope>;
}

/**
 * What a Claude backend adds for a Local voice call's text model
 * (audio/cascade-claude.ts): one round's words as they stream, the tool calls
 * the voice's toolbox is to run, and the tokens used.
 */
export interface VoiceTurnBackend {
  voiceTurn(opts: VoiceTurnOptions): AsyncIterable<VoiceTurnEvent>;
}

/** One round of a voice call's text model run through Claude Code. */
export interface VoiceTurnOptions {
  /**
   * The conversation so far, as the one user message this round answers, one
   * content block per part: a round that starts with the last round's parts
   * is read back from the prompt cache.
   */
  parts: string[];
  systemPrompt: string;
  model: string;
  effort: EffortLevel;
  /** The voice's tools, with their JSON schemas as the model is to see them. */
  tools: { name: string; description: string; parameters: Record<string, unknown> }[];
  cwd: string;
  abortController: AbortController;
  oauthAccessToken: string;
  bedrock?: BedrockRun | undefined;
}

export type VoiceTurnEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_calls'; calls: { id: string; name: string; args: string }[] }
  | {
      type: 'usage';
      /** Input read, cache reads and cache writes counted apart; output written. */
      tokens: { input: number; cacheRead: number; cacheWrite: number; output: number };
    };

/**
 * Lazy real backend — imports the SDK on first run. Fails loudly if the
 * package or OAuth is missing (NO FALLBACKS).
 */
export function createRealSdkBackend(): SdkBackend & VoiceTurnBackend {
  return {
    run(opts: SdkRunOptions) {
      return realRun(opts);
    },
    voiceTurn(opts: VoiceTurnOptions) {
      return realVoiceTurn(opts);
    },
  };
}

type SdkModule = typeof import('@anthropic-ai/claude-agent-sdk');

let sdkModule: SdkModule | undefined;

/** `~/.patch`, matching config.ts. Read here so loadSdk needs no plumbing. */
/**
 * Load the agent SDK (spec/02 § Agent backends).
 *
 * A bare specifier, because the SDK is the host's own library dependency and
 * TRAVELS WITH IT: the artifact carries it in a `node_modules` beside
 * `host.mjs` (scripts/build-host.mjs), and a source checkout has it in the
 * monorepo's. It is not something a host is expected to have, and nothing
 * installs it per host any more.
 *
 * What the host DOES supply is the Claude Code binary the SDK drives — see
 * `claudeExecutable.ts`. The two are separate on purpose: ~4 MB of library in
 * the artifact, ~200 MB of CLI already on the host.
 */
export async function loadSdk(): Promise<SdkModule> {
  if (sdkModule) return sdkModule;
  sdkModule = (await import(AGENT_SDK_PACKAGE).catch((err: unknown) => {
    throw new Error(
      `${AGENT_SDK_PACKAGE} could not be loaded (${(err as Error).message}). It ships inside the ` +
        'host artifact, so this build is incomplete — reinstall the host. For a stack that ' +
        'must not run real turns, set SDK_BACKEND=mock.',
    );
  })) as SdkModule;
  return sdkModule;
}

async function* oneShotRun(opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> {
  const { query } = await loadSdk();
  const { env, mcpServers } = buildSdkEnv(opts);
  // Before anything starts: a settings file that would override the account refuses the run.
  const settings = sdkFlagSettings(opts);
  const durable = opts.durableTurn ? new DurableTurn(opts.durableTurn) : undefined;
  await durable?.awaitPreviousRunnerGone();
  const sup = mcpServers === undefined ? undefined : new McpSupervisor({});
  let claudeExit: ProcessExit | undefined;
  // The chat's mode can change while this process is running (the composer's
  // mode control, or "Approve & resume bypass" on a plan-mode card). `live`
  // is what every later decision in this turn reads, and `setLiveRunPermissionMode`
  // is how a change reaches the process itself.
  const live: LiveRun = { mode: opts.permissionMode ?? 'auto' };
  // The mode this turn was ASKED to start in. Claude Code's `init` reports the
  // mode it started in, so that is what it is checked against — never `live.mode`,
  // which a mid-turn switch may already have moved.
  const startedMode = live.mode;
  // A skill added or edited mid-turn reaches this process at the next tool
  // boundary (a new process on the next turn reads them anyway).
  const reloadSkills = skillsReloader(opts.cwd, () => q.reloadPlugins());
  const boundaryOpts = {
    onToolBoundary: async () => {
      await reloadSkills();
      return opts.onToolBoundary?.();
    },
  };
  const q: Query = query({
    prompt: oneShotPrompt(opts),
    options: {
      cwd: opts.cwd,
      abortController: opts.abortController,
      resume: opts.resumeSessionId,
      ...forkOptsFor(opts),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.maxBudgetUsd !== undefined ? { maxBudgetUsd: opts.maxBudgetUsd } : {}),
      ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
      permissionMode: live.mode,
      ...(opts.onPermissionRequest
        ? {
            canUseTool: buildCanUseTool(opts.onPermissionRequest, opts.cwd, () => live.mode),
          }
        : {}),
      ...SHARED_OPTS,
      ...hostOpts(opts, durable, undefined, (e) => {
        claudeExit = e;
      }),
      ...withMcpSupervisor(boundaryHooks(boundaryOpts), sup),
      disallowedTools: disallowedToolsFor(opts),
      env,
      mcpServers,
      ...systemPromptOption(opts),
      ...(opts.skills !== undefined ? { skills: opts.skills } : {}),
      settings,
      ...(opts.settingSources !== undefined ? { settingSources: opts.settingSources } : {}),
      ...inferenceProfileOptions(opts),
      ...(await answerToolOptions(opts.answerTool)),
    },
  });
  live.query = q;
  sup?.bind(q);
  if (opts.chatId !== undefined) liveRuns.set(opts.chatId, live);
  const toolNames = new Map<string, string>();
  const limitEvents = createLimitEventMemory();
  let sawResult = false;
  let lastStopReason: string | undefined;
  let sessionId: string | undefined;
  let skippedResult: SdkEnvelope | undefined;
  const costDelta = createResultCostDelta();
  try {
    for await (const msg of q) {
      if ((msg as { type?: unknown } | null)?.type === 'result') sawResult = true;
      lastStopReason = noteStopReason(msg, lastStopReason);
      const sid = (msg as { session_id?: unknown } | null)?.session_id;
      if (typeof sid === 'string' && sid !== '') sessionId = sid;
      // A reattached turn replays claude's whole output so the per-turn state
      // below is rebuilt; what the previous host already handled is skipped.
      const plan = durable?.plan(msg) ?? { offset: undefined, skip: 0 };
      limitEvents.note(msg);
      const envs = translateSdkMessage(msg, toolNames);
      skippedResult = skippedResult ?? handledResultToReplay(envs, plan.skip);
      // Read even on a replayed result the previous host already reported, so
      // a later result in this same process counts only what it added.
      const cost = costDelta(msg);
      if (plan.skip === -1) continue;
      // Counted before an error result throws: a failed run still cost what it cost.
      if (cost !== undefined) opts.onResultCost?.(cost);
      // A process that listed its skills before one was added would answer
      // "unknown command" for it; reload now, before the prompt is handled.
      if (skillsMissingFromInit(msg, opts.cwd).length > 0) await q.reloadPlugins();
      const mismatch = permissionModeMismatch(msg, startedMode);
      limitEvents.assertNotAnError(msg);
      if (mismatch !== undefined && plan.skip === 0) {
        yield permissionModeMismatchEnvelope(startedMode, mismatch);
      }
      // Recorded as each envelope is handled — the consumer handles it before
      // asking for the next — so a restart resumes exactly after it. Streaming
      // deltas are only kept in memory (written out as this process exits):
      // losing one to a hard kill re-sends a fragment of live text, nothing more.
      const persist = (msg as { type?: unknown } | null)?.type !== 'stream_event';
      for (const [i, env] of envs.entries()) {
        if (i < plan.skip) continue;
        yield env;
        if (plan.offset !== undefined) durable?.noteConsumed(plan.offset, i + 1, persist);
      }
      if (plan.offset !== undefined) durable?.noteConsumed(plan.offset, -1, persist);
      await returnFromPlanMode(q, envs, live.mode);
    }
    // The previous host handled the `result` before it went down, so the skip
    // above swallowed it. The turn did finish; the consumer must still hear so.
    if (skippedResult !== undefined) yield skippedResult;
    // Claude's own record of the end is a `result`, or a main-thread reply that
    // stated end_turn before the process exited cleanly. With neither, the
    // process ended without saying how the turn went.
    if (!sawResult && !opts.abortController.signal.aborted) {
      const exit = durable?.endedWithoutResult() ?? claudeExit;
      const diedBadly = exit !== undefined && (exit.code !== 0 || exit.signal !== null);
      if (lastStopReason === 'end_turn' && !diedBadly) {
        yield { type: 'result', sessionId };
        return;
      }
      throw new TurnStoppedError();
    }
  } finally {
    durable?.release();
    sup?.stop();
    if (opts.chatId !== undefined && liveRuns.get(opts.chatId) === live) {
      liveRuns.delete(opts.chatId);
    }
  }
}

async function* realRun(opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> {
  // A query process belongs to exactly one turn. Letting an environment flag
  // keep it (and every MCP child it spawned) warm after the result made
  // finished work indistinguishable from leaked work and multiplied sharply
  // when interrupted chats resumed together. Context continuity already lives
  // in the provider session id, so every completed iterator now tears its own
  // process tree down through the SDK's normal one-shot lifecycle.
  if (claudeInstallGate) {
    await claudeInstallGate;
    forgetClaudeExecutable();
  }
  if (claudeEnsure) {
    const problem = await claudeEnsure();
    if (problem !== undefined) throw new Error(problem);
  }
  yield* oneShotRun(opts);
}
