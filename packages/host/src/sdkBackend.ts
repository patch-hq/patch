// Abstraction over the Claude Code SDK so tests can substitute a canned
// event stream without `vi.mock` shenanigans.
//
// The real backend imports `@anthropic-ai/claude-agent-sdk` lazily — that
// package has a multi-MB native binary install, and we want test runs to
// be free of that. SDK_BACKEND=mock (default in test stack) skips the import
// entirely. SDK_BACKEND=real loads it.

import { spawnClaudeInGroup } from './claudeSpawn.js';
import { DurableTurn, type DurableTurnRequest } from './durableTurn.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import {
  isAnthropicApiKey,
  taskNotificationSummary,
  type BedrockRegionPrefix,
  type EffortLevel,
  type MessageCompaction,
  type RateLimitWindow,
} from '@patch/wire';
import {
  compactionFromSdkMetadata,
  compactionSummaryLine,
  TRANSCRIPT_METADATA_KEY,
} from './compaction.js';
import { AGENT_SDK_PACKAGE } from './installPaths.js';
import { encodeFolder, translateAttachment } from './history.js';
import { resolveClaudeExecutable } from './claudeExecutable.js';
import { discoverSkills, skillsReloader } from './projectSkills.js';
import { McpSupervisor, MCP_START_TIMEOUT_MS, supervisorHooks } from './mcpSupervisor.js';
import { readSidecar, type DocMode } from './docSidecar.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).
import type {
  CanUseTool,
  HookCallbackMatcher,
  Options,
  Query,
  SDKUserMessage,
  SettingSource,
  SpawnedProcess,
  SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk';

/** A little over the longest hand-off (`timeoutSeconds` max 3600). */
const MCP_TOOL_TIMEOUT_MS = 3_660_000;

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
   * Told the tokens (and the cost, when it carries one) of a `result`, for
   * counting what the host's own AI jobs use (autoJobUsage.ts). Unlike
   * `onResultCost` these are the result's own figures, which for a one-shot
   * query is the whole run.
   */
  onResultUsage?: ((usage: ResultUsage) => void) | undefined;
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

/** A controllable backend used by tests. Push events; iterate; close. */
export interface MockSdkBackend extends SdkBackend, VoiceTurnBackend {
  /** Configure the next run's event stream. Each `run()` consumes one queued script. */
  enqueue(events: SdkEnvelope[]): void;
  lastOptions(): SdkRunOptions | undefined;
  /** The next `voiceTurn()`'s events; a thrown error is an `Error` entry. */
  enqueueVoiceTurn(events: Array<VoiceTurnEvent | Error>): void;
  voiceTurns(): VoiceTurnOptions[];
}

export interface MockSdkBackendOptions {
  /**
   * Root that mirrors Claude Code's `~/.claude/projects` layout. When set, the
   * mock writes a real JSONL session file here per turn, as Claude Code does,
   * so a session can be found, resumed and forked like a real one. WHEN UNSET
   * (the unit-test default) the mock persists nothing and stays a pure
   * in-memory echo. The live host passes its configured root (see index.ts).
   */
  claudeProjectsRoot?: string;
  /**
   * How long (ms) the mock holds the `working` state per turn AFTER emitting
   * its content but BEFORE its result (a turn is over when the result lands).
   * This is an abortable wait: a `patch_stop`
   * on the chat aborts the controller and the run unwinds immediately. It gives
   * the live stack a genuine running-query window so stop-a-running-query is
   * exercisable (not just stop-an-idle-chat). The real SDK has such a window
   * inherently. Default 0 (unit tests stay fast/synchronous); the live host
   * sets it via `PATCH_MOCK_TURN_DELAY_MS`.
   */
  turnDelayMs?: number;
}

/**
 * How Claude Code persists a user turn that is a slash-command / skill
 * invocation: NOT the text it was handed, but a
 * <command-message>/<command-name>/<command-args> wrapper whose args are
 * everything after the command name, TRIMMED — the separator that followed the
 * name and any surrounding whitespace are discarded. Verified against a real
 * transcript (a prompt of `/ha-update\n\n<body> ` was persisted with args
 * carrying neither the leading newlines nor the trailing space).
 *
 * The mock reproduces that rewrite so its session file matches what Claude
 * Code would have written for the same prompt.
 *
 * A command NAME is required, not a bare leading slash, so an absolute path
 * (`/tmp/x`) stays a plain user turn exactly as real Claude Code leaves it.
 * The mock has no command registry, so any well-formed `/name` invocation is
 * treated as a real command.
 */
export function claudeCodePersistedUserTurn(prompt: string): string {
  const m = /^\/([A-Za-z0-9][\w:-]*)(?=\s|$)/.exec(prompt);
  if (m === null) return prompt;
  const name = m[1] as string;
  const args = prompt.slice(m[0].length).trim();
  const head = `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`;
  return args.length > 0 ? `${head}\n<command-args>${args}</command-args>` : head;
}

/** Append one Claude-Code-shaped JSONL line (role + text) to the transcript. */
function appendTranscriptLine(
  path: string,
  role: 'user' | 'assistant',
  text: string,
  uuid?: string,
): string {
  return appendTranscriptEntry(
    path,
    { type: role, message: { role, content: [{ type: 'text', text }] } },
    uuid,
  );
}

/**
 * Append one raw Claude-Code JSONL entry (already in on-disk shape).
 *
 * Every entry carries a `uuid`, exactly as real Claude Code writes — that uuid
 * is the addressable fork point (`resumeSessionAt`) the branching feature
 * resolves a forked turn against (spec/04 § Branching). Without it the mock's
 * transcript would be un-forkable and the fork path un-exercisable off the real
 * SDK.
 */
function appendTranscriptEntry(
  path: string,
  entry: Record<string, unknown>,
  uuid: string = randomUUID(),
): string {
  appendFileSync(path, JSON.stringify({ uuid, ...entry }) + '\n', 'utf8');
  return uuid;
}

/**
 * Mock-side session fork: copy the parent transcript's shared prefix (every
 * entry up to and INCLUDING `throughNativeId`) into a fresh session file, so the
 * new track starts with the shared history and the parent file is untouched.
 * `throughNativeId: null` forks from an empty context. Mirrors what the real SDK's
 * `forkSession` + `resumeSessionAt` does on disk.
 */
function forkTranscript(
  projectsRoot: string,
  cwd: string,
  parentSessionId: string,
  newSessionId: string,
  throughNativeId: string | null,
): void {
  const dir = join(projectsRoot, encodeFolder(cwd));
  mkdirSync(dir, { recursive: true });
  const parentPath = join(dir, `${parentSessionId}.jsonl`);
  const newPath = join(dir, `${newSessionId}.jsonl`);
  if (throughNativeId === null || !existsSync(parentPath)) {
    writeFileSync(newPath, '', 'utf8');
    return;
  }
  const lines = readFileSync(parentPath, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0);
  const prefix: string[] = [];
  for (const line of lines) {
    prefix.push(line);
    const parsed: unknown = JSON.parse(line);
    const uuid =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)['uuid']
        : undefined;
    if (uuid === throughNativeId) break;
  }
  writeFileSync(newPath, prefix.length > 0 ? prefix.join('\n') + '\n' : '', 'utf8');
}

/**
 * Persist a single SDK envelope to the mock's session file in the SAME shape
 * Claude Code writes, and return the entry's uuid (the envelope's `nativeId`).
 *
 * Block shapes mirror real Claude Code JSONL:
 *   - assistant text   → assistant message, content `[{type:'text', text}]`
 *   - tool call        → assistant message, content `[{type:'tool_use', id, name, input}]`
 *   - tool result      → user message, content `[{type:'tool_result', tool_use_id, content}]`
 *   - permission       → assistant message, content `[{type:'tool_use', id, name, input}]`
 *                        (Claude Code records the proposed call; the surface
 *                        re-derives the approve/deny affordance on replay).
 */
function appendEnvelopeToTranscript(path: string, ev: SdkEnvelope): string | undefined {
  if ((ev.type === 'assistant' || ev.type === 'user') && ev.content) {
    return appendTranscriptLine(path, ev.type, ev.content);
  }
  if (ev.type === 'tool_use' && ev.tool) {
    return appendTranscriptEntry(path, {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: ev.tool.callId, name: ev.tool.name, input: ev.tool.args },
        ],
      },
    });
  }
  if (ev.type === 'tool_result' && ev.toolResult) {
    return appendTranscriptEntry(path, {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: ev.toolResult.callId,
            content: ev.toolResult.result,
            ...(ev.toolResult.isError ? { is_error: true } : {}),
          },
        ],
      },
    });
  }
  if (ev.type === 'permission' && ev.permission) {
    return appendTranscriptEntry(path, {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: ev.permission.requestId,
            name: ev.permission.tool,
            input: ev.permission.args,
            ...(ev.permission.description !== undefined
              ? { description: ev.permission.description }
              : {}),
          },
        ],
      },
    });
  }
  if (ev.type === 'system' && ev.compaction) {
    // Claude Code's own on-disk shape for a boundary (spec/02 § Context
    // compression): a top-level `system` entry, camelCase metadata, no message
    // block.
    return appendTranscriptEntry(path, {
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Conversation compacted',
      [TRANSCRIPT_METADATA_KEY]: {
        trigger: ev.compaction.trigger,
        preTokens: ev.compaction.preTokens,
        ...(ev.compaction.postTokens !== undefined ? { postTokens: ev.compaction.postTokens } : {}),
        ...(ev.compaction.durationMs !== undefined ? { durationMs: ev.compaction.durationMs } : {}),
      },
    });
  }
  // `result` / other `system` envelopes carry no chat-visible content — skip.
  return undefined;
}

/** Wait `ms`, resolving early (without throwing) if the abort signal fires. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Split text into small word-ish chunks so the mock streams several
 * `assistant_delta`s per turn (mirroring real token streaming). Whitespace is
 * kept with the preceding word so concatenating the chunks reproduces the
 * input exactly. Always returns at least one chunk for non-empty input.
 */
// This function's ONE call site (below, `chunkForStreaming(reply)`) always
// passes `reply`, the template literal `` `[mock] echo: ${runOpts.prompt}` ``
// — a non-empty, non-whitespace-only string regardless of `runOpts.prompt`
// (even an empty or all-whitespace prompt still leaves the literal
// "[mock] echo: " text). So both branches below are defensive-only and
// unreachable through the real call site; kept general-purpose/self-defending
// rather than exported solely to unit-test these edge cases directly.
function chunkForStreaming(text: string): string[] {
  /* v8 ignore next -- see the file comment above: `text` is never empty here */
  if (text.length === 0) return [];
  const chunks = text.match(/\S+\s*/g);
  /* v8 ignore next -- see the file comment above: `chunks` is never null/empty here */
  return chunks && chunks.length > 0 ? chunks : [text];
}

export function createMockSdkBackend(opts: MockSdkBackendOptions = {}): MockSdkBackend {
  const queue: SdkEnvelope[][] = [];
  const voiceQueue: Array<Array<VoiceTurnEvent | Error>> = [];
  const voiceSeen: VoiceTurnOptions[] = [];
  let last: SdkRunOptions | undefined;
  // Only persist a transcript when a root is explicitly configured. Unit tests
  // construct the mock with no options => no on-disk writes, pure echo.
  const projectsRoot = opts.claudeProjectsRoot;
  const turnDelayMs =
    opts.turnDelayMs ??
    (process.env['PATCH_MOCK_TURN_DELAY_MS'] !== undefined &&
    process.env['PATCH_MOCK_TURN_DELAY_MS'] !== ''
      ? Number(process.env['PATCH_MOCK_TURN_DELAY_MS'])
      : 0);

  return {
    enqueue(events) {
      queue.push(events);
    },
    lastOptions() {
      return last;
    },
    enqueueVoiceTurn(events) {
      voiceQueue.push(events);
    },
    voiceTurns() {
      return voiceSeen;
    },
    async *voiceTurn(turn) {
      voiceSeen.push(turn);
      const events = voiceQueue.shift();
      if (events === undefined) throw new Error('mock sdk backend: no voice turn queued');
      for (const e of events) {
        if (e instanceof Error) throw e;
        yield e;
      }
    },
    async *run(runOpts) {
      last = runOpts;
      // Stable session id across a resumed chat: reuse the resume id so the
      // transcript accumulates turns in ONE JSONL file (older events to page).
      const freshSessionId = (): string =>
        `mock-session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      // spec/04 § Branching — a FORK never continues the parent session: it
      // gets its own id, seeded with the shared prefix, so the parent track is
      // left exactly as it was and stays switchable-to.
      const isFork = runOpts.fork !== undefined;
      const sessionId =
        !isFork && runOpts.resumeSessionId && runOpts.resumeSessionId.length > 0
          ? runOpts.resumeSessionId
          : (runOpts.newSessionId ?? freshSessionId());
      if (isFork && projectsRoot !== undefined) {
        forkTranscript(
          projectsRoot,
          runOpts.cwd,
          runOpts.resumeSessionId ?? '',
          sessionId,
          runOpts.fork!.throughNativeId,
        );
      }

      // Dev/test trigger for the REAL blocking permission gate (unlike
      // `[[permission]]` below, which only emits the wire event without
      // blocking this generator — see its comment). This one actually calls
      // `runOpts.onPermissionRequest` and awaits it, mirroring how the real
      // SDK's `canUseTool` blocks the query iterator until the host resolves
      // the request, so the host's awaiting-permission -> resolve -> running
      // -> idle transition is exercisable end-to-end without the real SDK.
      // `onPermissionRequest` is wired for every mode now (chatRunner.ts), so
      // this mock mirrors the real SDK's OWN per-mode decision for an
      // ordinary tool call rather than just checking presence: `auto` and
      // `bypassPermissions` resolve an ordinary Bash call themselves, so the
      // call runs unblocked exactly as it would under those modes.
      const ordinaryCallBlocks =
        runOpts.permissionMode === 'default' ||
        runOpts.permissionMode === 'acceptEdits' ||
        runOpts.permissionMode === 'plan';
      if (runOpts.prompt.includes('[[bash-permission]]')) {
        const bashArgs = { command: 'echo hi' };
        const callId = `mock-bash-${Math.random().toString(36).slice(2, 8)}`;
        yield { type: 'assistant' as const, content: "I'd like to run a command." };
        if (runOpts.onPermissionRequest && ordinaryCallBlocks) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'Bash',
            args: bashArgs,
            description: 'Run: echo hi',
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'Bash',
                callId,
                // Carry the host's `denyMessage` where it has one, exactly as
                // the real adapter does (`toSdkPermissionResult`): an expiry is
                // not the user refusing, and a mock that flattens the two
                // cannot exercise the difference.
                result: decision.denyMessage ?? 'Permission denied by user',
                isError: true,
              },
            };
            yield { type: 'assistant' as const, content: "Okay, I won't run that." };
            yield { type: 'result' as const, sessionId };
            return;
          }
        }
        yield { type: 'tool_use' as const, tool: { name: 'Bash', args: bashArgs, callId } };
        yield {
          type: 'tool_result' as const,
          toolResult: { name: 'Bash', callId, result: 'hi\n' },
        };
        yield { type: 'assistant' as const, content: `[mock] echo: ${runOpts.prompt}` };
        yield { type: 'result' as const, sessionId };
        return;
      }

      // Dev/test trigger for the SDK's rare safety-check escalation (e.g. a
      // write to a "sensitive file") — unlike `[[bash-permission]]` above,
      // this one calls `onPermissionRequest` UNCONDITIONALLY, regardless of
      // `permissionMode`, because that's exactly what we proved live: the
      // real SDK can invoke its `canUseTool` gate for this class of request
      // even under `auto`/`bypassPermissions`, where an ordinary tool call
      // would never reach it.
      if (runOpts.prompt.includes('[[sensitive-file-permission]]')) {
        const editArgs = { file_path: '.claude/settings.json', content: '{}' };
        const callId = `mock-write-${Math.random().toString(36).slice(2, 8)}`;
        yield { type: 'assistant' as const, content: "I'd like to write a sensitive file." };
        if (runOpts.onPermissionRequest) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'Write',
            args: editArgs,
            description: 'Write: .claude/settings.json (sensitive file)',
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'Write',
                callId,
                result: 'Permission denied by user',
                isError: true,
              },
            };
            yield { type: 'assistant' as const, content: "Okay, I won't write that." };
            yield { type: 'result' as const, sessionId };
            return;
          }
        }
        yield { type: 'tool_use' as const, tool: { name: 'Write', args: editArgs, callId } };
        yield {
          type: 'tool_result' as const,
          toolResult: { name: 'Write', callId, result: 'ok' },
        };
        yield { type: 'assistant' as const, content: `[mock] echo: ${runOpts.prompt}` };
        yield { type: 'result' as const, sessionId };
        return;
      }

      // Dev/test trigger for the agent's built-in `AskUserQuestion` (spec/02
      // § Questions are not approvals). Like the sensitive-file trigger this
      // calls `onPermissionRequest` UNCONDITIONALLY — the real tool reaches
      // `canUseTool` under every permission mode, because there is nothing to
      // auto-approve: the permission layer IS the thing that collects the
      // answer. The tool then echoes back whatever `answers` it finds on its
      // (possibly updated) input, so this mock runs the returned `updatedInput`
      // rather than the args it proposed — which is exactly the mechanism the
      // host's answer substitution has to satisfy.
      if (runOpts.prompt.includes('[[ask-user-question]]')) {
        const askArgs: Record<string, unknown> = {
          questions: [
            {
              header: 'Library',
              question: 'Which date library should we use?',
              multiSelect: false,
              options: [
                { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
                { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
              ],
            },
          ],
        };
        const callId = `mock-ask-${Math.random().toString(36).slice(2, 8)}`;
        // `[[late-ask]]`: the agent works for a moment before it asks, so a message
        // typed meanwhile is queued BEFORE the question is raised.
        if (runOpts.prompt.includes('[[late-ask]]')) {
          await abortableDelay(150, runOpts.abortController.signal);
        }
        if (runOpts.onPermissionRequest) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'AskUserQuestion',
            args: askArgs,
            description: 'Ask the user a question',
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'AskUserQuestion',
                callId,
                result: decision.denyMessage ?? 'Permission denied by user',
                isError: true,
              },
            };
            // `[[linger]]`: the agent keeps working after a refusal (a real
            // agent writes a reply), until something aborts it.
            if (runOpts.prompt.includes('[[linger]]')) {
              await abortableDelay(60_000, runOpts.abortController.signal);
            }
            yield { type: 'result' as const, sessionId };
            return;
          }
          const input = decision.updatedInput ?? askArgs;
          const answers = (input['answers'] ?? {}) as Record<string, string>;
          yield {
            type: 'tool_use' as const,
            tool: { name: 'AskUserQuestion', args: input, callId },
          };
          yield {
            type: 'tool_result' as const,
            toolResult: {
              name: 'AskUserQuestion',
              callId,
              result: `User has answered your questions: ${Object.entries(answers)
                .map(([q, a]) => `${q}: ${a}`)
                .join('; ')}`,
            },
          };
        }
        yield { type: 'result' as const, sessionId };
        return;
      }

      const reply = `[mock] echo: ${runOpts.prompt}`;
      // Deterministic dev triggers so the FULL wire-event stream (tool calls,
      // tool results, permission prompts) is reachable on the live mock stack —
      // not just plain assistant messages. A prompt that contains one of these
      // markers makes the mock emit the corresponding envelopes, exactly as the
      // real SDK would, so every surface's renderer (TUI, web, mobile) can be
      // verified against genuinely-streamed events. WHEN a test enqueues its own
      // script (queue non-empty) that wins; these triggers only shape the
      // DEFAULT script.
      const prompt = runOpts.prompt;
      const defaultScript: SdkEnvelope[] = [];
      if (prompt.includes('[[tool]]')) {
        const callId = `mock-call-${Math.random().toString(36).slice(2, 8)}`;
        defaultScript.push(
          { type: 'assistant' as const, content: "I'll read the file." },
          {
            type: 'tool_use' as const,
            tool: { name: 'Read', args: { file_path: 'src/layout.ts' }, callId },
          },
          {
            type: 'tool_result' as const,
            toolResult: { name: 'Read', callId, result: 'export const layout = {};' },
          },
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      } else if (prompt.includes('[[multi-edit]]')) {
        // G3-5 dev trigger: a SINGLE agent turn that edits MULTIPLE files, so
        // the web diff editor's change-set rail (spec/14 § Diff editor: "lists
        // every file in the same edit (one or many)") has a real multi-file
        // edit to list + navigate between. Each Edit is applied to disk so a
        // subsequent file.write save (and HEAD/agent-baseline diff) has a real
        // target. The files are distinct so the rail shows >1 entry.
        const edits: Array<{ path: string; oldStr: string; newStr: string }> = [
          { path: 'note.txt', oldStr: 'hello world\n', newStr: 'hello patch\n' },
          { path: 'src/layout.ts', oldStr: 'const a = 1;\n', newStr: 'const a = 2;\n' },
          { path: 'README.md', oldStr: '# Project\n', newStr: '# Project (patched)\n' },
        ];
        defaultScript.push({ type: 'assistant' as const, content: "I'll edit several files." });
        for (const ed of edits) {
          const callId = `mock-edit-${Math.random().toString(36).slice(2, 8)}`;
          defaultScript.push(
            {
              type: 'tool_use' as const,
              tool: {
                name: 'Edit',
                args: { file_path: ed.path, old_string: ed.oldStr, new_string: ed.newStr },
                callId,
              },
            },
            {
              type: 'tool_result' as const,
              toolResult: { name: 'Edit', callId, result: 'ok' },
            },
          );
          try {
            const editTarget = join(runOpts.cwd, ed.path);
            mkdirSync(dirname(editTarget), { recursive: true });
            writeFileSync(editTarget, ed.newStr, 'utf8');
          } catch {
            // Best-effort dev convenience; the tool_call line still renders.
          }
        }
        defaultScript.push(
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      } else if (prompt.includes('[[edit]]')) {
        // G3 dev trigger: emit an APPLIED file-edit tool call (Edit) so the
        // web diff editor's "click a tool-call line → Monaco diff" path is
        // exercisable on the live mock stack. The mock also writes the file to
        // disk so a subsequent file.write save has a real on-disk target.
        const callId = `mock-edit-${Math.random().toString(36).slice(2, 8)}`;
        defaultScript.push(
          { type: 'assistant' as const, content: "I'll edit the file." },
          {
            type: 'tool_use' as const,
            tool: {
              name: 'Edit',
              args: {
                file_path: 'note.txt',
                old_string: 'hello world\n',
                new_string: 'hello patch\n',
              },
              callId,
            },
          },
          {
            type: 'tool_result' as const,
            toolResult: { name: 'Edit', callId, result: 'ok' },
          },
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
        try {
          const editTarget = join(runOpts.cwd, 'note.txt');
          mkdirSync(dirname(editTarget), { recursive: true });
          writeFileSync(editTarget, 'hello patch\n', 'utf8');
        } catch {
          // Best-effort dev convenience; the tool_call line still renders.
        }
      } else if (prompt.includes('[[permission]]')) {
        defaultScript.push(
          { type: 'assistant' as const, content: "I'd like to edit a file." },
          {
            type: 'permission' as const,
            permission: {
              requestId: `mock-perm-${Math.random().toString(36).slice(2, 8)}`,
              tool: 'Edit',
              args: {
                file_path: 'src/layout.ts',
                old_string: 'const a = 1;',
                new_string: 'const a = 2;',
              },
              description: 'Edit src/layout.ts',
            },
          },
          { type: 'result' as const, sessionId },
        );
      } else {
        // Stream the reply as token-ish deltas first (mirroring the real SDK
        // under includePartialMessages), THEN the durable assistant message —
        // so the mock dev stack exercises the SAME progressive-render path the
        // real backend drives. The deltas are live-only; only the final
        // assistant message is persisted to the transcript.
        for (const chunk of chunkForStreaming(reply)) {
          defaultScript.push({ type: 'assistant_delta' as const, content: chunk });
        }
        defaultScript.push(
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      }
      // The real SDK closes every turn with a `result`, and the host treats a
      // stream that ends without one as a dropped connection. A script that
      // ends without one is given the same closing frame.
      const queued = queue.shift();
      const script: SdkEnvelope[] =
        queued === undefined || queued.some((e) => e.type === 'result')
          ? (queued ?? defaultScript)
          : [
              ...queued,
              {
                type: 'result' as const,
                sessionId: [...queued].reverse().find((e) => e.sessionId)?.sessionId ?? sessionId,
              },
            ];

      // Persist this turn to the session file BEFORE streaming, as Claude Code
      // does. Only when a projects root is configured (live host); unit tests
      // skip.
      // Each entry's id rides on the envelope as `nativeId`, as the real SDK's
      // message uuid does.
      const entryIds = new Map<SdkEnvelope, string>();
      if (projectsRoot !== undefined) {
        const dir = join(projectsRoot, encodeFolder(runOpts.cwd));
        try {
          mkdirSync(dir, { recursive: true });
          const transcript = join(dir, `${sessionId}.jsonl`);
          appendTranscriptLine(
            transcript,
            'user',
            claudeCodePersistedUserTurn(runOpts.prompt),
            runOpts.promptId,
          );
          for (const ev of script) {
            const uuid = appendEnvelopeToTranscript(transcript, ev);
            if (uuid !== undefined && ev.nativeId === undefined) entryIds.set(ev, uuid);
          }
        } catch (err) {
          // NO FALLBACK silencing: a transcript write failure is surfaced so
          // the operator sees the live stack can't persist history.
          throw new Error(
            `mock backend: failed to persist transcript under ${dir}: ${(err as Error).message}`,
          );
        }
      }

      for (const ev of script) {
        if (runOpts.abortController.signal.aborted) return;
        // Yield asynchronously so consumers see real microtask boundaries.
        await Promise.resolve();
        // Hold the working window so stop-a-running-query is exercisable. It sits
        // before the result: a turn is over when its result lands (the stream
        // closing straight after, as Claude Code's does), so a hold after the
        // result would be cut short. The run stays `running` (-> `working`) for
        // the whole wait; a `patch_stop` abort resolves it immediately.
        if (ev.type === 'result') await abortableDelay(turnDelayMs, runOpts.abortController.signal);
        // A scripted result carrying the SDK's `total_cost_usd` reports it as the real loops do.
        const cost = resultCostUsd(ev.raw);
        if (cost !== undefined) runOpts.onResultCost?.(cost);
        const used = resultUsage(ev.raw);
        if (used !== undefined) runOpts.onResultUsage?.(used);
        // Stamp the (stable) sessionId onto the result so the host captures
        // it and resumes into the SAME transcript next turn.
        const nativeId = entryIds.get(ev);
        if (ev.type === 'result' && !ev.sessionId) {
          yield { ...ev, sessionId };
        } else {
          // Like the real SDK, an entry says which session it is in.
          yield nativeId !== undefined
            ? { ...ev, nativeId, sessionId: ev.sessionId ?? sessionId }
            : ev;
        }
      }
    },
  };
}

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
async function loadSdk(): Promise<SdkModule> {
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

/**
 * A server a chat gets beside `patch`: a stdio child of its own, or (once the
 * host shares it, `sharedMcp.ts`) the URL of the host's one shared copy.
 */
export type ExtraMcpServer =
  | { name: string; command: string; args: string[]; env: Record<string, string> }
  | { name: string; url: string; headers?: Record<string, string> };

type StdioMcpServerConfig =
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http'; url: string; headers?: Record<string, string> };

const IDLE_COMPACT_NEVER_TOKENS = 1_000_000_000;

/**
 * The bearer token a keyless model endpoint is sent. Keyless endpoints ignore
 * it; its job is to stop Claude Code reaching for a stored Claude login.
 */
export const ENDPOINT_NO_KEY = 'no-key';

/** Where a Bedrock account runs: its AWS profile on this host (spec/10 § Backend credentials). */
export interface BedrockRun {
  /** The Patch account, so its spend is reported against it. */
  accountId: string;
  awsProfile: string;
  awsRegion: string;
  regionPrefix: BedrockRegionPrefix;
}

/**
 * Credentials a Bedrock run must not inherit from the host's own environment:
 * any of them would be used instead of the profile the account names.
 */
export const BEDROCK_STRIPPED_ENV = [
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
] as const;

/**
 * Variables that would point Claude Code at a cloud provider other than the one
 * a run chose, or at a Bedrock endpoint or auth Patch did not set. A
 * subscription, API-key or endpoint run strips them, so it cannot quietly run
 * on the host's own AWS; a Bedrock run strips them before
 * setting its own (spec/10 § Backend credentials).
 */
export const CLOUD_PROVIDER_ENV = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
] as const;

/**
 * Bedrock settings a run that is not on Bedrock never sees. With the switches
 * in CLOUD_PROVIDER_ENV gone Claude Code does not use AWS at all, so the host's
 * own AWS profile, region and credentials stay in the environment: the agent's
 * shell keeps working with the `aws` CLI as it did before.
 */
function isBedrockEnv(name: string): boolean {
  return name === 'AWS_BEARER_TOKEN_BEDROCK' || name.startsWith('ANTHROPIC_BEDROCK_');
}

/** What Claude Code is told to run on Bedrock with this profile. */
export function bedrockSdkEnv(run: BedrockRun): Record<string, string> {
  return {
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_PROFILE: run.awsProfile,
    AWS_REGION: run.awsRegion,
    // `auto` leaves the cross-region prefix to Claude Code, which derives it from the region.
    ...(run.regionPrefix !== 'auto' ? { ANTHROPIC_BEDROCK_REGION_PREFIX: run.regionPrefix } : {}),
    // A model the account cannot reach is an error, not a quiet move to another model.
    CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK: '1',
  };
}

/**
 * Variables a Bedrock run needs absent. Patch strips them from the process
 * environment, but a Claude Code settings file's `env` block would put them
 * back, and an empty value is not reliably "unset" to Claude Code and the AWS
 * SDK, so a settings file that sets one refuses the run (`sdkFlagSettings`).
 */
const BEDROCK_ABSENT_ENV = [
  'AWS_BEARER_TOKEN_BEDROCK',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_BEDROCK_MANTLE_BASE_URL',
] as const;

/**
 * Where Claude Code is told to run, as values for the settings flag layer.
 * Claude Code applies each settings file's `env` over the process environment,
 * so a `CLAUDE_CODE_USE_BEDROCK` or `AWS_PROFILE` in `~/.claude/settings.json`
 * or a project's settings would beat what `buildSdkEnv` set. The flag layer
 * outranks every settings file, so Patch's choice is restated there, with an
 * explicit off for every switch a run does not use.
 */
export function cloudSettingsEnv(opts: Pick<SdkRunOptions, 'bedrock'>): Record<string, string> {
  const off = {
    CLAUDE_CODE_USE_BEDROCK: '0',
    CLAUDE_CODE_USE_VERTEX: '0',
    CLAUDE_CODE_USE_MANTLE: '0',
    CLAUDE_CODE_SKIP_BEDROCK_AUTH: '0',
  };
  return opts.bedrock === undefined ? off : { ...off, ...bedrockSdkEnv(opts.bedrock) };
}

/** The settings files Claude Code loads for this run, with their `env` blocks. */
function loadedSettingsEnv(
  opts: Pick<SdkRunOptions, 'cwd' | 'configDir' | 'settingSources' | 'inferenceProfile'>,
): { path: string; env: Record<string, unknown> }[] {
  // The bare profiles load no settings files (`inferenceProfileOptions`).
  const sources: readonly SettingSource[] =
    opts.inferenceProfile !== undefined
      ? []
      : (opts.settingSources ?? ['user', 'project', 'local']);
  const configDir =
    opts.configDir ?? process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');
  const paths: string[] = [];
  if (sources.includes('user')) paths.push(join(configDir, 'settings.json'));
  if (sources.includes('project')) paths.push(join(opts.cwd, '.claude', 'settings.json'));
  if (sources.includes('local')) paths.push(join(opts.cwd, '.claude', 'settings.local.json'));
  const found: { path: string; env: Record<string, unknown> }[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      // Claude Code does not load a file it cannot parse either.
      continue;
    }
    const env = (parsed as { env?: unknown } | null)?.env;
    if (typeof env === 'object' && env !== null) {
      found.push({ path, env: env as Record<string, unknown> });
    }
  }
  return found;
}

/**
 * The SDK's `settings` (flag layer) for a run: Patch's cloud choice
 * (`cloudSettingsEnv`) and the chat's memory setting. A Bedrock run whose
 * loaded settings files set a variable it needs absent is refused, naming the
 * file and the variable (spec/10 § Backend credentials).
 */
export function sdkFlagSettings(
  opts: Pick<
    SdkRunOptions,
    'bedrock' | 'cwd' | 'configDir' | 'settingSources' | 'inferenceProfile' | 'memoryEnabled'
  >,
): { env: Record<string, string>; autoMemoryEnabled?: boolean } {
  const env = cloudSettingsEnv(opts);
  if (opts.bedrock !== undefined) {
    const absent: string[] = [...BEDROCK_ABSENT_ENV];
    if (opts.bedrock.regionPrefix === 'auto') absent.push('ANTHROPIC_BEDROCK_REGION_PREFIX');
    for (const file of loadedSettingsEnv(opts)) {
      const name = absent.find((n) => file.env[n] !== undefined);
      if (name !== undefined) {
        throw new Error(
          `${file.path} sets ${name} in its env, which would override the Amazon Bedrock account's AWS profile. Remove it from that file to run on this account.`,
        );
      }
    }
  }
  return {
    env,
    ...(opts.memoryEnabled !== undefined ? { autoMemoryEnabled: opts.memoryEnabled } : {}),
  };
}

/** The SDK options for a resolved Claude credential: a token, or a Bedrock profile. */
export function sdkCredential(auth: {
  accessToken: string;
  bedrock?: BedrockRun | undefined;
}): Pick<SdkRunOptions, 'oauthAccessToken' | 'bedrock'> {
  return auth.bedrock !== undefined
    ? { oauthAccessToken: '', bedrock: auth.bedrock }
    : { oauthAccessToken: auth.accessToken };
}

/** What one Claude Code `result` says the run used. */
export interface ResultUsage {
  /** Fresh and cached input plus output tokens. */
  tokens: number;
  costUsd?: number;
}

/** The tokens (and `total_cost_usd`) on a Claude Code `result` message, when it carries them. */
export function resultUsage(msg: unknown): ResultUsage | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'result') return undefined;
  const u = m['usage'];
  if (typeof u !== 'object' || u === null) return undefined;
  const n = (k: string): number => {
    const v = (u as Record<string, unknown>)[k];
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  };
  const tokens =
    n('input_tokens') +
    n('cache_creation_input_tokens') +
    n('cache_read_input_tokens') +
    n('output_tokens');
  const costUsd = resultCostUsd(msg);
  return { tokens, ...(costUsd !== undefined ? { costUsd } : {}) };
}

/** `total_cost_usd` on a Claude Code `result` message, when it carries one. */
export function resultCostUsd(msg: unknown): number | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'result') return undefined;
  const cost = m['total_cost_usd'];
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/**
 * What each `result` in one Claude Code process cost on its own.
 *
 * `total_cost_usd` is the process's running total, not the turn's: a process
 * that answers two prompts reports the first's cost again inside the second's.
 * Counting each reading whole charged a Bedrock account for every earlier turn
 * of a warm session again on every turn. One tracker per process (per query):
 * its first reading is that reading; each later one is what it adds. A total
 * that went DOWN is a process this tracker has not seen before, so it is
 * counted whole rather than as nothing.
 */
export function createResultCostDelta(): (msg: unknown) => number | undefined {
  let last: number | undefined;
  return (msg) => {
    const total = resultCostUsd(msg);
    if (total === undefined) return undefined;
    const delta = last === undefined || total < last ? total : total - last;
    last = total;
    return delta;
  };
}

/**
 * SDK env (OAuth, never an API key per spec/10) + the stdio MCP servers this
 * chat gets: `patch` (this host's own tools) always and first, then
 * `opts.extraMcpServers` in list order — the caller (`chatRunner.ts`) has
 * already merged Claude Code's own discovered config (`claudeConfigMcp.ts`)
 * ahead of the host's enabled Settings → MCP list, so this function does not
 * distinguish the two. Wiring them here is what makes them reachable from a
 * DAEMON-spawned chat, since the SDK's `mcpServers` option (set explicitly
 * below) does not merge in the host's own `~/.claude/settings.json` /
 * `~/.claude.json` (spec/02 § MCP server). Everything is gated on
 * `opts.mcpServer` — unset for callers (tests, mock backends) that don't want
 * the patch tools server either. The wire schema reserves `patch`, so no entry
 * can shadow it.
 */
export function buildSdkEnv(opts: SdkRunOptions): {
  env: Record<string, string | undefined>;
  mcpServers: Record<string, StdioMcpServerConfig> | undefined;
} {
  const env: Record<string, string | undefined> = { ...process.env };
  // The account's own credential decides: an Anthropic API key account runs on
  // that key, a sign-in account on its token. Whatever the host's own
  // environment holds never reaches the SDK (spec/10 § Backend credentials).
  delete env['ANTHROPIC_API_KEY'];
  delete env['CLAUDE_CODE_OAUTH_TOKEN'];
  for (const name of CLOUD_PROVIDER_ENV) delete env[name];
  if (!opts.bedrock) {
    // Not a Bedrock run: no Bedrock setting of the host's own reaches Claude Code.
    for (const name of Object.keys(env)) if (isBedrockEnv(name)) delete env[name];
  }
  if (opts.bedrock) {
    if (opts.modelEndpoint || opts.oauthAccessToken !== '') {
      throw new Error(
        'buildSdkEnv: a Bedrock run carries no Claude credential and no model endpoint',
      );
    }
    for (const name of BEDROCK_STRIPPED_ENV) delete env[name];
    // `auto` means Claude Code derives the prefix: not one the host happens to have set.
    delete env['ANTHROPIC_BEDROCK_REGION_PREFIX'];
    Object.assign(env, bedrockSdkEnv(opts.bedrock));
  } else if (opts.modelEndpoint) {
    // A model endpoint: the endpoint's key, sent as a bearer token, and no
    // Claude credential at all — nor any token of the host's own.
    env['ANTHROPIC_BASE_URL'] = opts.modelEndpoint.baseUrl;
    // Always set, even for an endpoint with no key (a local LiteLLM): with no
    // token in its environment Claude Code falls back to a login stored on the
    // machine and would send that Claude credential to the endpoint.
    env['ANTHROPIC_AUTH_TOKEN'] = opts.modelEndpoint.key ?? ENDPOINT_NO_KEY;
  } else if (isAnthropicApiKey(opts.oauthAccessToken))
    env['ANTHROPIC_API_KEY'] = opts.oauthAccessToken;
  else env['CLAUDE_CODE_OAUTH_TOKEN'] = opts.oauthAccessToken;
  if (opts.configDir !== undefined) env['CLAUDE_CONFIG_DIR'] = opts.configDir;
  // An unattended agent must not reach the 1Password desktop app: with the
  // integration on, every `op` call raises a macOS "would like to access data
  // from other apps" prompt, blamed on the host. Off, `op` fails fast (service
  // account tokens, which need no desktop app, are unaffected).
  env['OP_BIOMETRIC_UNLOCK_ENABLED'] = 'false';
  // The chat's own shell commands learn which chat they are in (e.g. `pad
  // publish` sends the user's edits back here). Only this run's id: never one
  // inherited from whatever launched the host.
  delete env['PATCH_CHAT_ID'];
  if (opts.chatId !== undefined) env['PATCH_CHAT_ID'] = opts.chatId;
  // Turn off the SDK's own auto-backgrounding of a foreground Bash/MCP-tool
  // call that runs past its own idle threshold — a THIRD path into the same
  // hole `RUN_IN_BACKGROUND_TOOLS` closes for the explicit `run_in_background`
  // flag. That check only fires at the moment a tool is CALLED; this is the
  // harness silently converting an already-running foreground command to a
  // background one partway through, with no `canUseTool` gate to catch it —
  // proven live (2026-09-18): an ordinary foreground `Bash` call with no
  // backgrounding flag at all ran past ~2 minutes and was auto-backgrounded,
  // then died the exact same way — orphaned, "no completion record" — when
  // this turn's process ended. Same root cause (backgroundTaskStats.ts: a
  // process the host never gets a real pid for), a path the flag check
  // cannot see because the decision happens after the tool already started,
  // not at the call. Disabling it means a command either finishes in the
  // foreground or the turn's own timeout/kill handles it loudly — never a
  // silent handoff to bookkeeping that dies with this process.
  env['CLAUDE_CODE_DISABLE_BACKGROUND_TASKS'] = '1';
  env['CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND'] = '1';
  // Claude Code compacts a 200K+ conversation left idle ~54 minutes ("idle
  // compaction", on by default) so the next message skips a cold cache. A Patch
  // chat is idle between turns by nature, so a 540k chat was squashed to 34k
  // with most of its window unused. There is no env switch for it, only a
  // minimum size, so set that above any real window. Window-fill auto-compaction
  // is untouched. Sleep-compact is opt-in; never inherit it from the host.
  env['CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS'] = String(IDLE_COMPACT_NEVER_TOKENS);
  delete env['CLAUDE_CODE_SLEEP_COMPACT'];
  delete env['CLAUDE_CODE_SLEEP_COMPACT_AFTER_MS'];
  // A cold `npx` under load misses Claude Code's 30s default and the server is
  // then gone for the session; mcpSupervisor.ts reconnects what still fails.
  env['MCP_TIMEOUT'] ??= String(MCP_START_TIMEOUT_MS);
  // patch_browser_handoff blocks on a person, up to its 3600s cap; a call that
  // outlives Claude Code's per-call limit is reported to the agent as a failure
  // while the hand-off carries on in the host.
  env['MCP_TOOL_TIMEOUT'] ??= String(MCP_TOOL_TIMEOUT_MS);
  const mcpServers = opts.mcpServer
    ? {
        ...(opts.patchMcpOff
          ? {}
          : {
              patch: {
                type: 'stdio' as const,
                command: opts.mcpServer.command,
                args: opts.mcpServer.args,
                env: opts.mcpServer.env,
              },
            }),
        ...Object.fromEntries(
          (opts.extraMcpServers ?? []).map((s) => [
            s.name,
            'url' in s
              ? {
                  type: 'http' as const,
                  url: s.url,
                  ...(s.headers ? { headers: s.headers } : {}),
                }
              : { type: 'stdio' as const, command: s.command, args: s.args, env: s.env },
          ]),
        ),
      }
    : undefined;
  return { env, mcpServers };
}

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
 * codebase would otherwise need a system prompt for (principles.md § No
 * system-prompt injection, per the comment on `SHARED_OPTS` below) — delivered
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

// Patch injects NO system prompt (principles.md § No system-prompt injection).
// `includePartialMessages` makes the SDK emit `stream_event` text-delta partials
// → `assistant_delta` envelopes → live `chat.message_delta` fan-out.
const SHARED_OPTS = {
  includePartialMessages: true as const,
};

/**
 * A five-word label must not pay for a complete Claude Code agent session.
 * Spread last so these invariants override the ordinary one-shot defaults.
 */
const CLASSIFIER_SYSTEM_PROMPT =
  'Follow the user instruction exactly. Return only the requested answer. Do not use tools.';

const RESEARCH_SYSTEM_PROMPT =
  'Follow the user instruction exactly. Use web search to check what you are asked about, then return only the requested answer.';

const INVESTIGATOR_SYSTEM_PROMPT =
  'Follow the user instruction exactly. Use the read-only file tools to check what you are asked about, then return only the requested answer.';

function inferenceProfileOptions(opts: SdkRunOptions): Partial<Options> {
  // A classifier that may look at the working folder: read-only tools, bounded steps.
  if (opts.inferenceProfile === 'investigator') {
    return {
      tools: ['Read', 'Grep', 'Glob'],
      skills: [],
      settingSources: [],
      systemPrompt: INVESTIGATOR_SYSTEM_PROMPT,
      thinking: { type: 'disabled' },
      effort: 'low',
      maxTurns: 30,
      persistSession: false,
      includePartialMessages: false,
      mcpServers: {},
    };
  }
  // Same bare run as a classifier, plus web search and a few turns to use it.
  if (opts.inferenceProfile === 'research') {
    return {
      tools: ['WebSearch', 'WebFetch'],
      skills: [],
      settingSources: [],
      systemPrompt: RESEARCH_SYSTEM_PROMPT,
      thinking: { type: 'disabled' },
      effort: 'low',
      maxTurns: 8,
      persistSession: false,
      includePartialMessages: false,
      mcpServers: {},
    };
  }
  if (opts.inferenceProfile !== 'classifier') return {};
  return {
    tools: [],
    skills: [],
    settingSources: [],
    systemPrompt: CLASSIFIER_SYSTEM_PROMPT,
    thinking: { type: 'disabled' },
    effort: 'low',
    maxTurns: 1,
    persistSession: false,
    includePartialMessages: false,
    mcpServers: {},
  };
}

/**
 * The Claude Code binary every query runs, as `pathToClaudeCodeExecutable`
 * (spec/02 § Agent backends — "so a host runs the same `claude` the user runs").
 *
 * Resolved ONCE per process: it is a property of the host, not of a turn.
 * Absent, the option is omitted and the SDK says what it looked for — the
 * artifact carries the library, never the ~200 MB CLI, so there is nothing for
 * it to fall back to and nothing here should pretend otherwise.
 */
let claudeExecutable: string | undefined | null = null;
/** Resolve again on the next turn: Claude Code has just been installed or moved. */
export function forgetClaudeExecutable(): void {
  claudeExecutable = null;
}
/**
 * Set while this host is installing Claude Code. A turn that starts meanwhile
 * waits for it rather than running the SDK with no binary and failing into the
 * retry ladder ("Native CLI binary ... not found"). A failed install resolves
 * the gate too: the turn then runs and reports the SDK's own error.
 */
let claudeInstallGate: Promise<void> | undefined;
/**
 * Run before every Claude turn: makes sure Claude Code is on this host, and
 * returns what to tell the user when it is not (a plain sentence), or
 * `undefined` when it is there. Set by the host, which owns the installer.
 */
let claudeEnsure: (() => Promise<string | undefined>) | undefined;
export function setClaudeEnsure(fn: (() => Promise<string | undefined>) | undefined): void {
  claudeEnsure = fn;
}
export function setClaudeInstallGate(gate: Promise<void> | undefined): void {
  claudeInstallGate = gate;
}
function claudeExecutablePath(): string | undefined {
  if (claudeExecutable === null) {
    claudeExecutable = resolveClaudeExecutable({
      home: homedir(),
      pathEnv: process.env['PATH'] ?? '',
      override: process.env['CLAUDE_CODE_PATH'],
    });
  }
  return claudeExecutable;
}

/** SDK options shared by both run paths, including the host's CLI. */
function hostOpts(
  opts: SdkRunOptions,
  durable?: DurableTurn,
  onPid?: (pid: number | undefined) => void,
  onExit?: (exit: ProcessExit) => void,
): {
  pathToClaudeCodeExecutable?: string;
  spawnClaudeCodeProcess: (spawnOpts: SpawnOptions) => SpawnedProcess;
} {
  const exe = claudeExecutablePath();
  // Own process group per claude, reaped whole: see claudeSpawn.ts. A durable
  // turn's runner does the same reaping on the far side of its socket.
  const spawnRaw = durable
    ? durable.spawn
    : (spawnOpts: SpawnOptions): SpawnedProcess =>
        spawnClaudeInGroup(spawnOpts, opts.onReapRefused, onPid);
  // How claude ended, however it was spawned: a cut stream is reported with it,
  // since "killed by SIGKILL" and "exited 1" point at different causes.
  const spawnClaudeCodeProcess = (spawnOpts: SpawnOptions): SpawnedProcess => {
    const proc = spawnRaw(spawnOpts);
    if (onExit) proc.once('exit', (code, signal) => onExit({ code, signal }));
    return proc;
  };
  return exe === undefined
    ? { spawnClaudeCodeProcess }
    : { pathToClaudeCodeExecutable: exe, spawnClaudeCodeProcess };
}

/**
 * The full `disallowedTools` set for a turn: the always-inert native tools
 * (`DISALLOWED_NATIVE_TOOLS`) plus any the user has switched OFF for this chat
 * (`opts.disabledTools`, patch/todo.md — "turn them on and off"). Deduped so a
 * user disabling a Cron tool doesn't produce a duplicate entry.
 */
function disallowedToolsFor(opts: SdkRunOptions): string[] {
  return [...new Set([...DISALLOWED_NATIVE_TOOLS, ...(opts.disabledTools ?? [])])];
}

/**
 * The SDK options that turn a turn into the first turn of a FORKED session
 * (spec/04 § Branching): resume the parent transcript only up to the shared
 * prefix (`resumeSessionAt`) and land the turn in a new session (`forkSession`)
 * rather than appending to the parent. Empty when this is an ordinary turn.
 */
function forkOptsFor(opts: SdkRunOptions): Record<string, unknown> {
  // A new session (fresh, or forked) takes the id the caller chose for it.
  const chosen =
    opts.newSessionId !== undefined && (opts.fork || opts.resumeSessionId === undefined)
      ? { sessionId: opts.newSessionId }
      : {};
  // Nothing to fork from when nothing is resumed (an edit of the first message).
  if (!opts.fork || opts.resumeSessionId === undefined) return chosen;
  return {
    forkSession: true,
    ...chosen,
    ...(opts.fork.throughNativeId !== null ? { resumeSessionAt: opts.fork.throughNativeId } : {}),
  };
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
function buildCanUseTool(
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
    // (chatRunner.ts `requestPermission`/`submitPermissionResponse`), so this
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
function permissionModeMismatch(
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
 * for every other target (spec/02 § Permission mode). Shared by `oneShotRun`
 * and `persistentRun` so the two paths can't drift on which target is the
 * exception.
 */
function permissionModeMismatchEnvelope(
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

/**
 * The error text of a `result` message that is reporting a FAILURE — or
 * undefined when the turn genuinely succeeded.
 *
 * Claude Code reports a failed turn two different ways, and neither is a thrown
 * error:
 *
 *   - `subtype: 'success'` with `is_error: true`, the message in `result`. This
 *     is how a spend limit arrives.
 *   - `subtype: 'error_during_execution' | 'error_max_turns' | …`, the messages
 *     in `errors[]`.
 *
 * Patch read neither. `translateSdkMessage` took `result` as the turn's text and
 * emitted a plain `result` envelope, so the turn SETTLED — chat idle, no error,
 * nothing to retry, and the failure text delivered as though the agent had said
 * it. That is how dozens of chats sat there reading as finished with "You've hit
 * your monthly spend limit" as their last word: no error state, no auto-resume,
 * no icon, nothing for a human to notice. The SDK only throws when the process
 * ALSO exits non-zero, which is why some of them errored properly and others
 * looked fine — the same failure, two different outcomes, decided by whether the
 * CLI happened to exit cleanly afterwards.
 */
export function resultErrorText(msg: unknown): string | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'result') return undefined;
  const subtype = typeof m['subtype'] === 'string' ? m['subtype'] : undefined;
  const isError = m['is_error'] === true;
  if (!isError && (subtype === undefined || subtype === 'success')) return undefined;
  // A Bedrock run stopped at its share of the monthly cap (spec/10 § Spending caps).
  if (subtype === 'error_max_budget_usd') {
    return "Stopped at this turn's share of the Bedrock monthly spending cap";
  }
  // Prefer the specific text over the subtype label: "You've hit your monthly
  // spend limit · resets 8pm" is what the rate-limit and account-failover
  // predicates match on, and what a person needs to read.
  // Claude Code pads `errors` with an empty string beside a session-crash
  // report, which joined into "; [session_crash] ..." — only the entries that
  // say something are kept.
  const errors = m['errors'];
  if (Array.isArray(errors)) {
    const said = errors.map((e) => String(e).trim()).filter((e) => e.length > 0);
    if (said.length > 0) return said.join('; ');
  }
  const result = m['result'];
  if (typeof result === 'string' && result.trim().length > 0) return result;
  return subtype ?? 'unknown error';
}

/**
 * The error text of an ASSISTANT message that is really an injected failure
 * notice — or undefined when it is genuine model output.
 *
 * The third way Claude Code reports a failed turn, and the one that survived the
 * `result` fix: it injects a SYNTHETIC assistant message carrying the provider's
 * message, then ends the turn normally. In the transcript that entry is stamped
 * `isApiErrorMessage: true`, `model: "<synthetic>"`, with `apiErrorStatus` and
 * `quotaLimits` alongside; over the SDK it arrives as an `assistant` message with
 * the typed `error` field set ('rate_limit', 'billing_error', ...).
 *
 * Patch rendered it as the agent's own words. So a chat receiving a Todoist event
 * every few minutes answered each one with "You've hit your monthly spend limit"
 * and settled DONE — 492 of them across 141 sessions today, ticked green in the
 * sidebar, with nothing retrying any of it.
 *
 * Detected on the typed `error` field, NOT on the text: an agent quoting the
 * phrase must not be treated as a failure, and one was doing exactly that —
 * writing the reason into a Todoist comment to mark its own task failed. The
 * synthetic-model check is the fallback for an SDK that does not set `error`, and
 * it is paired with a limit/API-error signature so a benign synthetic notice is
 * left alone.
 */
export function assistantErrorText(msg: unknown): string | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'assistant') return undefined;
  const inner = (m['message'] ?? {}) as Record<string, unknown>;
  const text = Array.isArray(inner['content'])
    ? (inner['content'] as Record<string, unknown>[])
        .filter((b) => b && b['type'] === 'text' && typeof b['text'] === 'string')
        .map((b) => String(b['text']))
        .join('\n')
        .trim()
    : '';

  // Three checks, all STRUCTURAL — a field's presence or a typed value, nothing
  // parsed out of prose. A synthetic message with none of these fields is not
  // called a failure on the strength of what it says.
  //
  // 1. The SDK's own typed field. Documented, part of the contract, and says
  //    both THAT this is an error and which kind.
  const errorKind = typeof m['error'] === 'string' ? m['error'] : undefined;
  if (errorKind !== undefined) {
    return text.length > 0 ? text : `assistant error: ${errorKind}`;
  }
  // 2. The transcript's own marker, where the SDK passes it through.
  if (m['isApiErrorMessage'] === true) {
    return text.length > 0 ? text : 'api error (no text)';
  }
  // 3. Fields that only exist ON an error. `apiErrorStatus` is the HTTP status
  //    that failed; `quotaLimits` is the limit that was hit. Neither appears on
  //    a normal message, so their presence is the fact — no prose involved.
  if (m['apiErrorStatus'] !== undefined || m['quotaLimits'] !== undefined) {
    const status = m['apiErrorStatus'];
    return text.length > 0 ? text : `api error${status === undefined ? '' : ` ${String(status)}`}`;
  }
  return undefined;
}

/**
 * Did this assistant message come from the MODEL at all?
 *
 * A real turn consumes input tokens; an injected notice consumes none and is
 * stamped `<synthetic>`. Structural, so it holds whatever the notice says — and
 * it is what lets the caller notice a turn that produced nothing real even when
 * none of the error markers above fired. That is the case that has bitten twice
 * now: a failure patch had no idea was a failure.
 */
export function isModelOutput(msg: unknown): boolean {
  if (typeof msg !== 'object' || msg === null) return false;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'assistant') return false;
  const inner = (m['message'] ?? {}) as Record<string, unknown>;
  if (inner['model'] === '<synthetic>') return false;
  const usage = (inner['usage'] ?? {}) as Record<string, unknown>;
  // Absent usage is treated as real: an older CLI may not report it, and calling
  // a genuine turn fake is worse than missing a fake one here — the error
  // markers above are the primary defence, this is only the safety net.
  if (usage['input_tokens'] === undefined) return true;
  return Number(usage['input_tokens']) > 0;
}

/**
 * Fail the turn when Claude Code reported an error result.
 *
 * Thrown rather than emitted as some new envelope kind so it lands in the ONE
 * place that already knows what to do with a failed turn: the rate-limit park,
 * the account failover, the retry ladder and the `chat.error` the surfaces
 * render. The message is prefixed exactly as the SDK's own transport-level throw
 * prefixes it, so every predicate matching on that text keeps working whichever
 * way the failure arrived.
 */
/**
 * The limit an error message states, as structured data rather than prose.
 *
 * Claude Code puts it on the synthetic assistant message alongside the text:
 *
 *   "quotaLimits": { "status": "rejected", "resetsAt": 1788804000,
 *                    "rateLimitType": "five_hour", ... }
 *   "error": "rate_limit", "apiErrorStatus": 429
 *
 * Every consumer downstream used to read the PROSE instead — deciding "is this
 * an account limit?" by substring and recovering the reset time by parsing
 * "· your session limit resets 6pm (UTC)". The structured field was sitting
 * right there on the same message and was thrown away at the error boundary
 * below. Prose is a worse source twice over: a wording change breaks it
 * silently, and a stated hour has to be re-derived into an instant, where the
 * exact epoch needs no interpretation at all.
 *
 * `resetsAt` is in SECONDS here (1788804000 = 2026-09-07T18:00Z, the "6pm
 * (UTC)" that message states) while everything inside Patch works in ms, so it
 * is normalised on the way out. Anything already large enough to be ms is left
 * alone rather than multiplied into the year 58000.
 */
export interface LimitFacts {
  /** The SDK's typed error kind: 'rate_limit', 'billing_error', … */
  kind?: string;
  /** 'allowed' | 'allowed_warning' | 'rejected' — 'rejected' means blocked NOW. */
  status?: string;
  /** Which window was hit: 'five_hour', 'seven_day', … */
  rateLimitType?: string;
  /** When it lifts, epoch MILLISECONDS. */
  resetsAt?: number;
}

/** Seconds or milliseconds in, milliseconds out. */
function toEpochMs(value: number): number {
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
}

export function limitFactsOf(msg: unknown): LimitFacts | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  const facts: LimitFacts = {};
  if (typeof m['error'] === 'string') facts.kind = m['error'];
  const quota = m['quotaLimits'];
  if (typeof quota === 'object' && quota !== null) {
    const q = quota as Record<string, unknown>;
    if (typeof q['status'] === 'string') facts.status = q['status'];
    if (typeof q['rateLimitType'] === 'string') facts.rateLimitType = q['rateLimitType'];
    if (typeof q['resetsAt'] === 'number') facts.resetsAt = toEpochMs(q['resetsAt']);
  }
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/**
 * A failed turn, carrying what the provider said about it in structured form.
 *
 * The text is still the message — every existing predicate matches on it — but
 * `limit` rides along so the rate-limit park can use an exact reset instant and
 * a typed status instead of re-reading the sentence it came from.
 */
export class TurnFailedError extends Error {
  readonly limit: LimitFacts | undefined;
  constructor(message: string, limit: LimitFacts | undefined) {
    super(message);
    this.name = 'TurnFailedError';
    this.limit = limit;
  }
}

/**
 * The limit a `rate_limit_event` says is rejected, or undefined for any other
 * message. The event is its own message: it can arrive BEFORE or beside the
 * failing result rather than on it, so the turn remembers it and the failure
 * picks it up (`mergeRejectedLimit`).
 */
export function rejectedLimitOfEvent(msg: unknown): LimitFacts | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'rate_limit_event') return undefined;
  const info = m['rate_limit_info'];
  if (typeof info !== 'object' || info === null) return undefined;
  const i = info as Record<string, unknown>;
  if (i['status'] !== 'rejected') return undefined;
  return {
    status: 'rejected',
    ...(typeof i['rateLimitType'] === 'string' ? { rateLimitType: i['rateLimitType'] } : {}),
    ...(typeof i['resetsAt'] === 'number' ? { resetsAt: toEpochMs(i['resetsAt']) } : {}),
  };
}

/** The failure's own facts, filled in from a rejected event the turn saw. */
export function mergeRejectedLimit(
  own: LimitFacts | undefined,
  rejected: LimitFacts | undefined,
): LimitFacts | undefined {
  if (rejected === undefined) return own;
  return { ...rejected, ...own, status: own?.status ?? rejected.status };
}

/** Per-turn memory of the last rejected `rate_limit_event`. */
export function createLimitEventMemory(): {
  note(msg: unknown): void;
  assertNotAnError(msg: unknown): void;
} {
  let rejected: LimitFacts | undefined;
  return {
    note(msg) {
      rejected = rejectedLimitOfEvent(msg) ?? rejected;
    },
    assertNotAnError(msg) {
      assertResultNotAnError(msg, rejected);
    },
  };
}

function assertResultNotAnError(msg: unknown, rejected?: LimitFacts): void {
  const text = resultErrorText(msg) ?? assistantErrorText(msg);
  if (text !== undefined) {
    throw new TurnFailedError(
      `Claude Code returned an error result: ${text}`,
      mergeRejectedLimit(limitFactsOf(msg), rejectedForWindowNamedIn(text, rejected)),
    );
  }
}

/**
 * The earlier rejected event, unless the failure's own text names a DIFFERENT
 * window. "You've hit your session limit · resets 7pm" after a rejected
 * `seven_day` event is about the five-hour window; borrowing the event's reset
 * put a weekly Tuesday on the account switch banner and sidelined accounts
 * that were not out (28 Oct 2026). Text that names no window keeps the event.
 */
export function rejectedForWindowNamedIn(
  text: string,
  rejected: LimitFacts | undefined,
): LimitFacts | undefined {
  const type = rejected?.rateLimitType;
  if (type === undefined) return rejected;
  const named = /session limit/i.test(text)
    ? 'five_hour'
    : /(?:weekly|week) limit/i.test(text)
      ? 'seven_day'
      : undefined;
  if (named === undefined) return rejected;
  const eventWindow =
    type === 'five_hour' ? 'five_hour' : type.startsWith('seven_day') ? 'seven_day' : type;
  return eventWindow === named ? rejected : undefined;
}

/**
 * The SDK `hooks` option that delivers {@link SdkRunOptions.onToolBoundary}
 * text at each tool boundary. Empty when the run has no boundary callback, so a
 * run without one is configured exactly as before.
 */
export function boundaryHooks(opts: Pick<SdkRunOptions, 'onToolBoundary'>): {
  hooks?: { PostToolBatch: HookCallbackMatcher[] };
} {
  const { onToolBoundary } = opts;
  if (onToolBoundary === undefined) return {};
  return {
    hooks: {
      PostToolBatch: [
        {
          hooks: [
            async () => {
              const text = await onToolBoundary();
              if (text === undefined || text === '') return {};
              return {
                hookSpecificOutput: { hookEventName: 'PostToolBatch', additionalContext: text },
              };
            },
          ],
        },
      ],
    },
  };
}

/** Merge supervisor hooks into a run's hook config, keeping boundary hooks. */
function withMcpSupervisor(
  base: ReturnType<typeof boundaryHooks>,
  sup: McpSupervisor | undefined,
): ReturnType<typeof boundaryHooks> | { hooks: Record<string, HookCallbackMatcher[]> } {
  if (sup === undefined) return base;
  const h = supervisorHooks(sup);
  return {
    hooks: {
      ...h,
      PostToolBatch: [...(base.hooks?.PostToolBatch ?? []), ...h.PostToolBatch],
    },
  };
}

/**
 * A bare string, or one user turn: when images ride along (image + text
 * blocks), or when the turn's message has a chosen id (`promptId`).
 */
function oneShotPrompt(opts: SdkRunOptions): string | AsyncIterable<SDKUserMessage> {
  const images = opts.images ?? [];
  if (images.length === 0 && opts.promptId === undefined) return opts.prompt;
  const turn = {
    type: 'user',
    message: {
      role: 'user',
      content:
        images.length === 0
          ? opts.prompt
          : [
              ...images.map((i) => ({
                type: 'image',
                source: { type: 'base64', media_type: i.mediaType, data: i.data },
              })),
              { type: 'text', text: opts.prompt },
            ],
    },
    parent_tool_use_id: null,
    session_id: '',
    // Claude Code keeps a caller's uuid as the message's own id in its session,
    // which is what `resumeSessionAt` addresses.
    ...(opts.promptId !== undefined ? { uuid: opts.promptId } : {}),
  } as SDKUserMessage;
  return (async function* () {
    yield turn;
  })();
}

/**
 * The skills on disk that the process's `init` message does not list as slash
 * commands: a process that read its skill list before a skill was added. Empty
 * when the message is not an `init` or carries no `slash_commands`.
 */
export function skillsMissingFromInit(msg: unknown, cwd: string): string[] {
  if (typeof msg !== 'object' || msg === null) return [];
  const m = msg as Record<string, unknown>;
  if (m['type'] !== 'system' || m['subtype'] !== 'init') return [];
  const listed = m['slash_commands'];
  if (!Array.isArray(listed)) return [];
  return discoverSkills(cwd)
    .map((s) => s.name)
    .filter((n) => !listed.includes(n));
}

/**
 * The in-process tool server for `AnswerTool`, as SDK options. Listed and
 * allowed, never acted on: the handler only acknowledges, since the call itself
 * is what the caller reads.
 */
export async function answerToolOptions(tool: AnswerTool | undefined): Promise<Partial<Options>> {
  if (tool === undefined) return {};
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } =
    await import('@modelcontextprotocol/sdk/types.js');
  const server = new McpServer({ name: tool.server, version: '1.0.0' });
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: tool.name,
        description: tool.description,
        inputSchema: { type: 'object' as const, ...tool.inputSchema },
      },
    ],
  }));
  server.server.setRequestHandler(CallToolRequestSchema, () => ({
    content: [{ type: 'text' as const, text: 'Recorded. Your answer is complete; stop now.' }],
  }));
  return {
    allowedTools: [`mcp__${tool.server}__${tool.name}`],
    mcpServers: { [tool.server]: { type: 'sdk', name: tool.server, instance: server } },
  };
}

async function* oneShotRun(opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> {
  const { query } = await loadSdk();
  const { env, mcpServers } = buildSdkEnv(opts);
  // Before anything starts: a settings file that would override the account refuses the run.
  const settings = sdkFlagSettings(opts);
  const durable = opts.durableTurn ? new DurableTurn(opts.durableTurn) : undefined;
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
      const used = resultUsage(msg);
      if (used !== undefined) opts.onResultUsage?.(used);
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
    // A stream that closes without Claude's `result` was cut (the process was
    // killed, the connection dropped), not finished. Said out loud so the turn
    // is retried or reported, never settled as complete with no reason.
    if (!sawResult && !opts.abortController.signal.aborted) {
      const exit =
        durable?.describeCut() ??
        (claudeExit
          ? `claude exited code=${claudeExit.code} signal=${claudeExit.signal}`
          : undefined);
      // The model had already ended its turn: every word of the answer is in,
      // and only Claude Code's closing `result` went missing. Retrying would
      // run the same input again (a watch alert handled twice, a message sent
      // twice), so the turn settles as done and the loss is logged instead.
      if (lastStopReason === 'end_turn') {
        durable?.warn(
          { exit },
          'claude exited after the reply ended (end_turn) without its result; settling the turn as complete',
        );
        yield { type: 'result', sessionId };
        return;
      }
      throw new Error(cutTurnMessage(lastStopReason, exit));
    }
  } finally {
    durable?.release();
    sup?.stop();
    if (opts.chatId !== undefined && liveRuns.get(opts.chatId) === live) {
      liveRuns.delete(opts.chatId);
    }
  }
}

/**
 * The stop reason of the model's latest message, carried forward otherwise.
 * With partial messages on, Claude Code's `assistant` messages carry no stop
 * reason (one per content block, emitted before the message ends): it arrives
 * on the `message_delta` stream event. A new message, or a user message, clears it.
 */
export function noteStopReason(msg: unknown, previous: string | undefined): string | undefined {
  const m = msg as {
    type?: unknown;
    parent_tool_use_id?: unknown;
    message?: { stop_reason?: unknown };
    event?: { type?: unknown; delta?: { stop_reason?: unknown } };
  } | null;
  if (m?.type === 'user') return undefined;
  if (m?.type === 'stream_event') {
    if (m.event?.type === 'message_start') return undefined;
    const reason = m.event?.type === 'message_delta' ? m.event.delta?.stop_reason : undefined;
    return typeof reason === 'string' ? reason : previous;
  }
  if (m?.type !== 'assistant') return previous;
  // A sub-agent finishing its own reply says nothing about the main turn.
  if (typeof m.parent_tool_use_id === 'string') return previous;
  const reason = m.message?.stop_reason;
  return typeof reason === 'string' ? reason : previous;
}

/**
 * Said when the stream closes with no `result`. Keeps the sentence the error
 * classifier matches, and adds whether the last reply had finished so the
 * reader can tell "died mid-answer" from "answered, then the process went".
 */
export function cutTurnMessage(lastStopReason: string | undefined, exit?: string): string {
  const base =
    'The Claude Code process ended mid-turn without finishing (no result message). The stream was cut, not completed.';
  const how = exit !== undefined ? ` (${exit})` : '';
  return lastStopReason === 'end_turn'
    ? `${base} The last reply had finished (stop reason end_turn), so the text above is likely complete; only the closing result was lost.${how}`
    : `${base} The last reply had not finished, so the text above may be incomplete.${how}`;
}

/** How a Claude process ended: its exit code, or the signal that killed it. */
export interface ProcessExit {
  code: number | null;
  signal: string | null;
}

/**
 * A reattached turn replays what Claude already said, and the envelopes the
 * previous host handled are skipped (`skip` -1 = all, n = the first n). When
 * that includes the `result`, return a bare one to deliver at the end, so the
 * consumer sees the turn finish instead of a stream with no result.
 */
export function handledResultToReplay(
  envs: readonly SdkEnvelope[],
  skip: number,
): SdkEnvelope | undefined {
  const i = envs.findIndex((e) => e.type === 'result');
  if (i === -1) return undefined;
  if (skip !== -1 && i >= skip) return undefined;
  const sessionId = envs[i]?.sessionId;
  return { type: 'result', ...(sessionId !== undefined ? { sessionId } : {}) };
}

interface LiveRun {
  mode: NonNullable<SdkRunOptions['permissionMode']>;
  query?: Pick<Query, 'setPermissionMode'>;
}

/** The turn in flight for each chat, so a mode change can reach its process. */
const liveRuns = new Map<string, LiveRun>();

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
async function returnFromPlanMode(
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

// ---- Persistent streaming-input sessions (PATCH_PERSISTENT_SESSIONS=1) -------
// One warm Claude Code process per chat, kept open across turns so the ~1.8s
// process spawn is paid ONCE, not every utterance. Barge-in / stop interrupts
// the current turn via `query.interrupt()` WITHOUT killing the process. An idle
// session self-closes after PERSIST_IDLE_MS to free the process. Opt-in + the
// one-shot path remains the safe fallback (a broken session is dropped + the
// next turn re-opens fresh).
interface PersistSession {
  query: Query;
  push: (prompt: string, uuid?: string) => void;
  end: () => void;
  cwd: string;
  /** Which account (and Bedrock profile) the process was started on: `persistCredentialKey`. */
  credentialKey: string;
  /** Turns this process's running `total_cost_usd` into each result's own cost. */
  costDelta: (msg: unknown) => number | undefined;
  idle?: ReturnType<typeof setTimeout> | undefined;
}

/**
 * The account a warm process runs on. Its environment is fixed when it starts,
 * so a turn on another account (or another Bedrock profile, region or prefix,
 * or another endpoint) needs a process of its own: reusing it would spend the
 * old account and charge the new one.
 */
export function persistCredentialKey(opts: SdkRunOptions): string {
  return JSON.stringify({
    accountId: opts.accountId ?? null,
    bedrock:
      opts.bedrock === undefined
        ? null
        : {
            accountId: opts.bedrock.accountId,
            awsProfile: opts.bedrock.awsProfile,
            awsRegion: opts.bedrock.awsRegion,
            regionPrefix: opts.bedrock.regionPrefix,
          },
    endpoint: opts.modelEndpoint?.baseUrl ?? null,
  });
}
const PERSIST_IDLE_MS = 120_000;
const persistSessions = new Map<string, PersistSession>();

function openPersistSession(opts: SdkRunOptions, query: SdkModule['query']): PersistSession {
  const { env, mcpServers } = buildSdkEnv(opts);
  // Before anything starts: a settings file that would override the account refuses the run.
  const settings = sdkFlagSettings(opts);
  const sup = mcpServers === undefined ? undefined : new McpSupervisor({});
  const inbox: SDKUserMessage[] = [];
  let notify: (() => void) | null = null;
  let ended = false;
  const push = (prompt: string, uuid?: string): void => {
    inbox.push({
      type: 'user',
      message: { role: 'user', content: prompt },
      parent_tool_use_id: null,
      session_id: '',
      ...(uuid !== undefined ? { uuid } : {}),
    } as SDKUserMessage);
    notify?.();
    notify = null;
  };
  const end = (): void => {
    ended = true;
    sup?.stop();
    notify?.();
    notify = null;
  };
  async function* input(): AsyncGenerator<SDKUserMessage> {
    while (!ended) {
      const next = inbox.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      await new Promise<void>((r) => (notify = r));
    }
  }
  const q = query({
    // No per-turn abortController here: barge-in/stop calls q.interrupt() so the
    // process stays warm. `resume` only matters on (re)open; within the live
    // session context is in-process.
    prompt: input(),
    options: {
      cwd: opts.cwd,
      resume: opts.resumeSessionId,
      ...forkOptsFor(opts),
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.maxBudgetUsd !== undefined ? { maxBudgetUsd: opts.maxBudgetUsd } : {}),
      ...(opts.effort !== undefined ? { effort: opts.effort } : {}),
      permissionMode: opts.permissionMode ?? 'auto',
      ...(opts.onPermissionRequest
        ? {
            canUseTool: buildCanUseTool(
              opts.onPermissionRequest,
              opts.cwd,
              () => opts.permissionMode ?? 'auto',
            ),
          }
        : {}),
      ...SHARED_OPTS,
      ...hostOpts(opts),
      ...withMcpSupervisor(boundaryHooks(opts), sup),
      disallowedTools: disallowedToolsFor(opts),
      env,
      mcpServers,
      ...systemPromptOption(opts),
      ...(opts.skills !== undefined ? { skills: opts.skills } : {}),
      settings,
      ...(opts.settingSources !== undefined ? { settingSources: opts.settingSources } : {}),
    },
  });
  sup?.bind(q);
  return {
    query: q,
    push,
    end,
    cwd: opts.cwd,
    credentialKey: persistCredentialKey(opts),
    costDelta: createResultCostDelta(),
  };
}

/**
 * The SDK's `systemPrompt` option for this run.
 *
 * `toolsPrompt` is patch's own tool guidance and must ADD to the prompt in
 * force, never replace it: the SDK's preset form carries `append` for exactly
 * this, and a bare string would drop the harness prompt the agent depends on.
 * With a per-host override in play there is no preset to append to, so the two
 * are concatenated instead — the override still wins the parts it names.
 */
type SdkSystemPrompt = NonNullable<Options['systemPrompt']>;

function systemPromptOption(opts: SdkRunOptions): { systemPrompt?: SdkSystemPrompt } {
  const { systemPrompt, toolsPrompt } = opts;
  if (!toolsPrompt) return systemPrompt ? { systemPrompt } : {};
  if (systemPrompt) return { systemPrompt: `${systemPrompt}\n\n${toolsPrompt}` };
  return { systemPrompt: { type: 'preset', preset: 'claude_code', append: toolsPrompt } };
}

// Kept while persistent session ownership is being moved into the turn lifecycle.
export async function* persistentRun(opts: SdkRunOptions): AsyncGenerator<SdkEnvelope> {
  const { query } = await loadSdk();
  const chatId = opts.chatId as string;
  let session = persistSessions.get(chatId);
  // Re-open if absent, the working dir changed (a different cwd is a different
  // context — never reuse) or the turn runs on another account. The host
  // serializes turns per chat, so a session is never mid-turn when the next
  // turn arrives.
  if (
    !session ||
    session.cwd !== opts.cwd ||
    session.credentialKey !== persistCredentialKey(opts)
  ) {
    if (session) session.end();
    session = openPersistSession(opts, query);
    persistSessions.set(chatId, session);
  }
  const s = session;
  if (s.idle) {
    clearTimeout(s.idle);
    s.idle = undefined;
  }
  // Barge-in / stop interrupts THIS turn but leaves the process warm.
  const onAbort = (): void => {
    void s.query.interrupt().catch(() => undefined);
  };
  opts.abortController.signal.addEventListener('abort', onAbort, { once: true });
  const toolNames = new Map<string, string>();
  const limitEvents = createLimitEventMemory();
  let lastStopReason: string | undefined;
  try {
    s.push(opts.prompt, opts.promptId);
    for (;;) {
      const next = await s.query.next();
      if (next.done === true) {
        persistSessions.delete(chatId);
        if (!opts.abortController.signal.aborted) {
          throw new Error(cutTurnMessage(lastStopReason));
        }
        return;
      }
      const msg: unknown = next.value;
      lastStopReason = noteStopReason(msg, lastStopReason);
      const requestedMode = opts.permissionMode ?? 'auto';
      // The process's running total less what its earlier results reported.
      const cost = s.costDelta(msg);
      if (cost !== undefined) opts.onResultCost?.(cost);
      const used = resultUsage(msg);
      if (used !== undefined) opts.onResultUsage?.(used);
      limitEvents.note(msg);
      const mismatch = permissionModeMismatch(msg, requestedMode);
      limitEvents.assertNotAnError(msg);
      if (mismatch !== undefined) yield permissionModeMismatchEnvelope(requestedMode, mismatch);
      const envs = translateSdkMessage(msg, toolNames);
      yield* envs;
      await returnFromPlanMode(s.query, envs, requestedMode);
      if (typeof msg === 'object' && msg !== null && (msg as { type?: string }).type === 'result') {
        break;
      }
    }
  } catch (err) {
    // NO silent recovery: drop the broken session so the next turn re-opens
    // fresh, and rethrow so chatRunner marks the turn errored.
    persistSessions.delete(chatId);
    s.end();
    throw err;
  } finally {
    opts.abortController.signal.removeEventListener('abort', onAbort);
    if (persistSessions.get(chatId) === s) {
      s.idle = setTimeout(() => {
        s.end();
        if (persistSessions.get(chatId) === s) persistSessions.delete(chatId);
      }, PERSIST_IDLE_MS);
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

/** The server name the voice's tools are offered under; Claude Code prefixes tool names with `mcp__<server>__`. */
const VOICE_TOOLS_SERVER = 'voice';
const VOICE_TOOL_PREFIX = `mcp__${VOICE_TOOLS_SERVER}__`;

/**
 * One round of a Local voice call's text model, run through Claude Code on a
 * Claude account (spec/07 § The voice agent). Bare: no Claude Code tools,
 * settings, skills, memory or session file; the voice's own tools are offered
 * through an in-process tool server with their JSON schemas as given. The round
 * ends when the model's message does: a tool call is handed back for the voice's
 * toolbox to run (never run here), so the query is stopped there, and the next
 * round is a new query with the results in its prompt.
 */
async function* realVoiceTurn(opts: VoiceTurnOptions): AsyncGenerator<VoiceTurnEvent> {
  if (claudeInstallGate) {
    await claudeInstallGate;
    forgetClaudeExecutable();
  }
  if (claudeEnsure) {
    const problem = await claudeEnsure();
    if (problem !== undefined) throw new Error(problem);
  }
  const { query } = await loadSdk();
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
  const { ListToolsRequestSchema, CallToolRequestSchema } =
    await import('@modelcontextprotocol/sdk/types.js');
  const runOpts: SdkRunOptions = {
    prompt: opts.parts.join('\n'),
    inferenceProfile: 'classifier',
    cwd: opts.cwd,
    abortController: opts.abortController,
    oauthAccessToken: opts.oauthAccessToken,
    bedrock: opts.bedrock,
    model: opts.model,
  };
  const { env } = buildSdkEnv(runOpts);
  const settings = sdkFlagSettings(runOpts);
  // The voice's tools, as the model should see them. Never called: the round stops at the call.
  const tools = new McpServer({ name: VOICE_TOOLS_SERVER, version: '1.0.0' });
  tools.server.registerCapabilities({ tools: {} });
  tools.server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: opts.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: 'object' as const, ...t.parameters },
    })),
  }));
  tools.server.setRequestHandler(CallToolRequestSchema, () => ({
    content: [{ type: 'text' as const, text: '' }],
  }));
  const stop = new AbortController();
  const onAbort = (): void => stop.abort();
  if (opts.abortController.signal.aborted) stop.abort();
  else opts.abortController.signal.addEventListener('abort', onAbort, { once: true });
  const message: SDKUserMessage = {
    type: 'user',
    message: {
      role: 'user',
      content: opts.parts.map((text) => ({ type: 'text' as const, text })),
    },
    parent_tool_use_id: null,
  };
  const q = query({
    prompt: (async function* () {
      yield message;
    })(),
    options: {
      cwd: opts.cwd,
      abortController: stop,
      model: opts.model,
      effort: opts.effort,
      permissionMode: 'bypassPermissions',
      ...SHARED_OPTS,
      ...hostOpts(runOpts),
      env,
      settings,
      tools: [],
      allowedTools: [`${VOICE_TOOL_PREFIX}*`],
      skills: [],
      settingSources: [],
      systemPrompt: opts.systemPrompt,
      thinking: { type: 'disabled' },
      maxTurns: 1,
      persistSession: false,
      mcpServers: {
        [VOICE_TOOLS_SERVER]: { type: 'sdk', name: VOICE_TOOLS_SERVER, instance: tools },
      },
    },
  });
  const limitEvents = createLimitEventMemory();
  const calls: { id: string; name: string; args: string }[] = [];
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let ended = false;
  let sawOutput = false;
  try {
    for await (const msg of q) {
      limitEvents.note(msg);
      limitEvents.assertNotAnError(msg);
      const m = msg as {
        type?: string;
        event?: {
          type?: string;
          message?: { usage?: Record<string, number> };
          usage?: Record<string, number>;
          delta?: { type?: string; text?: string };
        };
        message?: { content?: { type?: string; id?: string; name?: string; input?: unknown }[] };
      };
      if (m.type === 'stream_event' && m.event) {
        const ev = m.event;
        if (ev.type === 'message_start') {
          const u = ev.message?.usage ?? {};
          usage.input += u['input_tokens'] ?? 0;
          usage.cacheRead += u['cache_read_input_tokens'] ?? 0;
          usage.cacheWrite += u['cache_creation_input_tokens'] ?? 0;
          usage.output += u['output_tokens'] ?? 0;
        } else if (ev.type === 'message_delta') {
          // `output_tokens` here is the message's total, and message_start's was a placeholder.
          usage.output = ev.usage?.['output_tokens'] ?? usage.output;
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          if (ev.delta.text) {
            sawOutput = true;
            yield { type: 'text', delta: ev.delta.text };
          }
        } else if (ev.type === 'message_stop') {
          ended = true;
          break;
        }
      } else if (m.type === 'assistant') {
        for (const b of m.message?.content ?? []) {
          if (b.type === 'tool_use' && b.name?.startsWith(VOICE_TOOL_PREFIX)) {
            sawOutput = true;
            calls.push({
              id: b.id ?? '',
              name: b.name.slice(VOICE_TOOL_PREFIX.length),
              args: JSON.stringify(b.input ?? {}),
            });
          }
        }
      }
    }
  } finally {
    opts.abortController.signal.removeEventListener('abort', onAbort);
    // The round is over: stop the process, which would otherwise carry on into its own next step.
    stop.abort();
  }
  if (!ended && !sawOutput) {
    throw new Error(`Claude ${opts.model} answered with nothing`);
  }
  yield { type: 'usage', tokens: usage };
  if (calls.length > 0) yield { type: 'tool_calls', calls };
}

/**
 * The plain text of a user message, whether the SDK delivers it as a bare
 * string or as text content blocks. Non-text blocks (tool results) contribute
 * nothing — they are not prose the chat should show.
 */
function userMessageText(msg: Record<string, unknown>): string {
  const message = msg['message'];
  if (typeof message !== 'object' || message === null) return '';
  const content = (message as Record<string, unknown>)['content'];
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const block of content) {
    if (typeof block === 'object' && block !== null) {
      const b = block as Record<string, unknown>;
      if (b['type'] === 'text' && typeof b['text'] === 'string') text += b['text'];
    }
  }
  return text;
}

// Best-effort translation. The wire layer downstream is permissive about
// `unknown` content — we just shape the envelope(s).
//
// Returns an ARRAY: real Claude Code packs a message's blocks into one
// `content` array, so a single assistant SDK message can carry narration text
// AND one or more `tool_use` blocks, and a follow-up user message carries the
// `tool_result` blocks. Each block becomes its own envelope (mirroring
// history.ts's `jsonlLineToWire`, which does the same walk for REPLAY) so a
// live turn's tool calls reach the wire as `chat.tool_call`/`chat.tool_result`
// events as they happen, instead of only being recoverable retroactively on
// reconnect/replay.
//
// `toolNames` mirrors history.ts's `jsonlLineToWire` param: a tool_result
// block never carries its own name (only `tool_use_id`), so the name has to
// come from the `tool_use` block seen earlier in the SAME live stream.
// Callers walking a whole run (oneShotRun/persistentRun) thread ONE map
// across every message so a result can see a call from an earlier message;
// omitted (fresh map per call) falls back to the literal `'tool'` placeholder
// when truly unmatched — same convention as the replay path.
/** What the Claude runtime substitutes for a tool result it never received. */
export const LOST_TOOL_RESULT = '[Tool result missing due to internal error]';

function isLostToolResult(content: unknown): boolean {
  if (typeof content === 'string') return content.trim() === LOST_TOOL_RESULT;
  if (!Array.isArray(content)) return false;
  return content.some(
    (c) =>
      typeof c === 'object' &&
      c !== null &&
      (c as Record<string, unknown>)['type'] === 'text' &&
      String((c as Record<string, unknown>)['text']).trim() === LOST_TOOL_RESULT,
  );
}

export function translateSdkMessage(
  msg: unknown,
  toolNames: Map<string, string> = new Map(),
): SdkEnvelope[] {
  if (typeof msg !== 'object' || msg === null) {
    return [{ type: 'system', raw: msg }];
  }
  const m = msg as Record<string, unknown>;
  const type = m['type'];
  if (type === 'stream_event') {
    // SDKPartialAssistantMessage — a raw Anthropic streaming event. We only
    // care about text deltas (`content_block_delta` → `text_delta`); every
    // other partial (message_start, content_block_start for tool_use,
    // message_delta usage, ping, etc.) carries no chat-visible text and is
    // mapped to a no-content `system` envelope the host ignores. The
    // turn's COMPLETE text still arrives as the final `assistant` message,
    // and its tool_use blocks arrive as their own final `assistant` message.
    const event = m['event'];
    if (typeof event === 'object' && event !== null) {
      const e = event as Record<string, unknown>;
      if (e['type'] === 'content_block_delta') {
        const delta = e['delta'];
        if (typeof delta === 'object' && delta !== null) {
          const d = delta as Record<string, unknown>;
          if (d['type'] === 'text_delta' && typeof d['text'] === 'string') {
            return [{ type: 'assistant_delta', content: d['text'], raw: msg }];
          }
        }
      }
    }
    return [{ type: 'system', raw: msg }];
  }
  // Claude Code's own id for the message, on every envelope made from it.
  const nativeId = typeof m['uuid'] === 'string' && m['uuid'].length > 0 ? m['uuid'] : undefined;
  const withNative = <T extends SdkEnvelope>(env: T): T =>
    nativeId !== undefined ? { ...env, nativeId } : env;
  if (type === 'result') {
    const sessionId = typeof m['session_id'] === 'string' ? m['session_id'] : undefined;
    const result = typeof m['result'] === 'string' ? m['result'] : undefined;
    return [{ type: 'result', sessionId, content: result, raw: msg }];
  }
  if (type === 'rate_limit_event') {
    const info = m['rate_limit_info'];
    if (typeof info === 'object' && info !== null) {
      const i = info as Record<string, unknown>;
      const status = i['status'];
      const rateLimitType = i['rateLimitType'];
      const scope =
        rateLimitType === 'five_hour' ? 'session' : rateLimitType === 'seven_day' ? 'week' : null;
      if (
        scope &&
        (status === 'allowed' || status === 'allowed_warning' || status === 'rejected')
      ) {
        const utilization =
          typeof i['utilization'] === 'number'
            ? Math.min(1, Math.max(0, i['utilization']))
            : undefined;
        const resetsAt = typeof i['resetsAt'] === 'number' ? toEpochMs(i['resetsAt']) : undefined;
        return [
          {
            type: 'system',
            rateLimit: {
              scope,
              window: {
                status,
                ...(utilization !== undefined ? { utilization } : {}),
                ...(resetsAt !== undefined ? { resetsAt } : {}),
              },
            },
            raw: msg,
          },
        ];
      }
    }
    return [{ type: 'system', raw: msg }];
  }
  if (type === 'assistant') {
    const message = m['message'];
    const sessionId = typeof m['session_id'] === 'string' ? m['session_id'] : undefined;
    const content =
      typeof message === 'object' && message !== null
        ? (message as Record<string, unknown>)['content']
        : undefined;
    if (!Array.isArray(content)) {
      return [{ type: 'assistant', content: '', sessionId, raw: msg }];
    }
    const out: SdkEnvelope[] = [];
    const thinking: SdkEnvelope[] = [];
    let text = '';
    const flushText = (): void => {
      if (text.length === 0) return;
      out.push(withNative({ type: 'assistant', content: text, sessionId, raw: msg }));
      text = '';
    };
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b['type'] === 'text' && typeof b['text'] === 'string') {
        text += b['text'];
      } else if (b['type'] === 'thinking' && typeof b['thinking'] === 'string') {
        if (b['thinking'].length > 0) {
          thinking.push(withNative({ type: 'system', thinking: b['thinking'], raw: msg }));
        }
      } else if (b['type'] === 'tool_use') {
        flushText();
        const name = typeof b['name'] === 'string' ? b['name'] : '';
        const callId = typeof b['id'] === 'string' ? b['id'] : '';
        if (name.length === 0 || callId.length === 0) continue;
        toolNames.set(callId, name);
        out.push(
          withNative({ type: 'tool_use', tool: { name, args: b['input'], callId }, raw: msg }),
        );
      }
    }
    flushText();
    // Every prior assistant message shape produced exactly one envelope, even
    // one with `content: ''` — downstream code (and existing tests) rely on
    // that "one message → at least one envelope" guarantee. Only messages
    // with a real tool_use block break that 1:1 mapping on purpose. Thinking
    // rides on envelopes of its own ahead of them, and does not count.
    if (out.length === 0)
      out.push(withNative({ type: 'assistant', content: '', sessionId, raw: msg }));
    return [...thinking, ...out];
  }
  if (type === 'user') {
    // spec/02 § Background task completions. A finished background task is
    // reported on a user message, and is the one thing such a message's own
    // TEXT carries that the chat must show — otherwise the agent visibly
    // reacts to something that was never on screen. Everything else a user
    // message's text carries (the turn's own prompt echo) stays
    // chat-invisible; its `tool_result` blocks (below) are NOT text and get
    // their own `chat.tool_result` envelope so a live tool call's result is
    // visible, matching history.ts's replay reconstruction.
    const summary = taskNotificationSummary(userMessageText(m));
    if (summary !== null) return [{ type: 'system', content: summary, raw: msg }];
    const message = m['message'];
    const content =
      typeof message === 'object' && message !== null
        ? (message as Record<string, unknown>)['content']
        : undefined;
    if (!Array.isArray(content)) return [{ type: 'user', raw: msg }];
    const out: SdkEnvelope[] = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      const b = block as Record<string, unknown>;
      if (b['type'] !== 'tool_result') continue;
      const callId = typeof b['tool_use_id'] === 'string' ? b['tool_use_id'] : '';
      if (callId.length === 0) continue;
      // The runtime's stand-in for a result it never received: the call may
      // have run. Say so, and log it so the cause can be traced to a restart,
      // stop or reload.
      const lost = isLostToolResult(b['content']);
      const toolName = toolNames.get(callId) ?? 'tool';
      if (lost) {
        console.warn(`tool result lost by the agent runtime: ${toolName} (${callId})`);
      }
      out.push(
        withNative({
          type: 'tool_result',
          toolResult: {
            // Named after the matching tool_use seen earlier in this stream
            // (see the `toolNames` doc above). 'tool' is a last-resort,
            // non-empty placeholder for the rare case no matching call is in
            // scope (e.g. this run started mid-turn).
            name: toolName,
            callId,
            result: lost
              ? `${LOST_TOOL_RESULT} The call may have run; check its effect before repeating it.`
              : b['content'],
            ...(b['is_error'] === true || lost ? { isError: true } : {}),
          },
          raw: msg,
        }),
      );
    }
    if (out.length === 0) return [{ type: 'user', raw: msg }];
    return out;
  }
  // spec/02 § Context compression — the one system message that IS chat-visible.
  if (type === 'system' && m['subtype'] === 'compact_boundary') {
    const compaction = compactionFromSdkMetadata(m['compact_metadata']);
    return [{ type: 'system', content: compactionSummaryLine(compaction), compaction, raw: msg }];
  }
  // spec/02 § Provider-level context — Claude Code's OWN `type: "attachment"`
  // stream entries (environment, model identity, token counts, ...). Same
  // translation `history.ts`'s replay path uses, so a live turn and a replayed
  // one describe the identical shape.
  if (type === 'attachment') {
    const item = translateAttachment(m);
    if (item === null) return [{ type: 'system', raw: msg }];
    return [{ type: 'provider_context', providerContext: item, raw: msg }];
  }
  return [{ type: 'system', raw: msg }];
}
