import type { ScreenMode } from '@patch/wire';
import type { ScreenDriver } from './screen/driver.js';
import type { JudgeAsked } from './context/capture.js';
import type { SendInputOptions } from './sendOptions.js';
import { type DurableTurnConfig } from './durableTurn.js';
import type { SleepGuard } from './sleepGuard.js';
import type { DarkWake } from './darkWake.js';
import { SharedMcpPool } from './sharedMcp.js';
import type { Logger } from 'pino';
import { ChatErrorCode } from '@patch/wire';
import type { GoalStrictness, WireEvent, RateLimitWindow, McpServerConfig } from '@patch/wire';
import { type MetaStore } from './meta.js';
import { type BedrockRun } from './providers/claude/env.js';
import { type SdkBackend } from './sdkBackend.js';
import { type SessionProbe } from './history.js';
import { type SdkPermissionMode } from './chatState.js';
import type { WebBotAuthConfig } from './webBotAuth.js';
import { BrowserManager, type AppBrowserLink } from './browser.js';
import { type GoalEvalInput, type GoalEvalResult } from './goalEvalTypes.js';
import { type ToolGroup } from '@patch/wire';
import type { AccountService } from './providerAdapters.js';
import { ChatLog } from './chatLog.js';

/**
 * Result of the per-query OAuth check. `ok:true` carries the access token to
 * bake into the SDK env; `ok:false` carries a human-readable reason that is
 * fanned out as `host.unauthenticated`. NO FALLBACK to an API key — a miss
 * means the query is refused outright.
 */
/**
 * The credential a turn is about to run on — and WHICH account it came from.
 *
 * A chat has no account of its own (spec/10-auth.md § Backend credentials):
 * every turn resolves the host's ordered keys afresh and takes the first with
 * credit. So the only place the account a turn is running on exists is here,
 * for the turn that is running — reported back so a failure can be attributed
 * to the key that actually spent, and never stored on the chat.
 */
export type OAuthCheckResult =
  /** `bedrock` set: a Claude on Amazon Bedrock account, `accessToken` `''`. */
  | {
      ok: true;
      accessToken: string;
      /** When the token stops working; absent when it never does (an env token). */
      expiresAt?: number;
      accountId?: string;
      bedrock?: BedrockRun;
    }
  | {
      ok: false;
      reason: string;
      /**
       * Not a sign-in failure: the chat is told `reason` in these words under
       * this code, and no host-wide "signed out" is reported. Absent: the
       * provider's signed-out handling.
       */
      code?: ChatErrorCode;
      /**
       * Every account the turn may use is already known to have no credit:
       * recorded spent, at a usage reading's limit, or at a limit Patch
       * enforces itself (a Bedrock account's monthly cap, spec/10 § Spending
       * caps). It does not start; it meets the limit as if the provider had
       * refused it on `accountId`, so it pauses until `resetsAt` or moves on as
       * the user's limit behaviour says. No `resetsAt`: nothing states one, and
       * `kind` says whether it is a limit or out of credit. `rateLimitType`
       * names the window where it is known (`monthly_spending_cap`).
       */
      limit?: {
        accountId: string;
        resetsAt?: number;
        kind?: 'limit' | 'out';
        rateLimitType?: string;
      };
    };

export interface HostOptions {
  /**
   * This host's id (spec/02 § Host identity). Every frame the host emits is
   * addressed with it — an unaddressed `chat.spawned` would leave the server
   * unable to say which host a chat lives on. Required: there is no sane
   * placeholder, and a wrong one silently binds chats to another host.
   */
  hostId: string;
  /** This host's name as the user knows it, for what the host writes in a chat. */
  hostName?: () => string;
  /**
   * The host's DEFAULT permission mode, applying to new chats on this host
   * (spec/02 § Permission mode). Omitted → `auto`, which is the documented
   * base of the resolution chain, not a fallback for a failed read.
   */
  permissionModeDefault?: SdkPermissionMode;
  /**
   * The model a spawn that names none runs on — the ACCOUNT's `defaultModel`,
   * mirrored to this host by the server (spec/02 § Agent backends, spec/04
   * § Spawn). Returning `undefined` means no default has reached this host,
   * and such a spawn is REFUSED saying exactly that — never quietly handed to
   * the SDK's own default, which would silently run the chat on a model nobody
   * chose.
   *
   * This replaced `lastUsedModel`, which was DERIVED: it took the model of
   * whatever chat last ran on the host, so one throwaway cheap-model chat
   * silently moved every later model-less spawn — every unattended job included
   * — onto it, and it stayed there until someone happened to pick something
   * else. Nothing writes back to this now; a default is a decision, in one
   * place, not the trailing edge of unrelated activity.
   *
   * Absent (not wired) leaves model resolution to the caller.
   */
  defaultModel?: () => string | undefined;
  /**
   * The account's `agentDefaultModel`: what a `patch_agent` child runs on when
   * the call names no model. Unset (not yet pushed / not wired) leaves the
   * child on its parent's model.
   */
  agentDefaultModel?: () => string | undefined;
  /** The account the user set for `folder` that can run `model`, if any (spec/10 § Folder accounts). */
  folderAccount?: (folder: string, model: string | undefined) => string | undefined;
  /**
   * Every model id this host's catalogue currently offers (spec/02 § Model
   * catalogue), used to validate a mid-chat model change (spec/04 § Model).
   * Async because reading the catalogue can mean going to the provider; in
   * practice the surface has just listed it, so the host's cache is warm.
   *
   * REJECTING is a real answer: throwing (no credential, provider down) means
   * the change cannot be checked, and an unchecked change is refused rather
   * than waved through — the point of validating is that a typo'd or retired
   * id must not reach the SDK.
   *
   * Absent (mock backend, most existing tests) skips validation, same "not
   * wired" convention as `defaultModel`.
   */
  knownModelIds?: () => Promise<ReadonlySet<string>>;
  metaStore: MetaStore;
  sdkBackend: SdkBackend;
  /**
   * Run every Claude turn under a detached per-turn runner so it outlives a
   * host restart (spec/02 § Turns outlive the host). Absent (mock backend,
   * most tests) runs turns as children of the host, as before.
   */
  durableTurns?: DurableTurnConfig;
  /** How long a chat's agent process may sit idle before it is closed; an hour when unset. */
  sessionIdleCloseMs?: number;
  /** How long Stop waits for an agent to say it is idle before the process is ended instead. 15 s by default. */
  sessionStopGraceMs?: number;
  /**
   * Which SDK backend is wired (`'real'` | `'mock'`). The real Claude Agent
   * SDK `query({ resume })` HANGS forever (no first message, no result, no
   * error) when handed a `resume` session id whose transcript JSONL is absent
   * from `claude-projects/<folder>/<sessionId>.jsonl` — e.g. a `sessionId`
   * persisted by a previous MOCK run (mock writes `mock-session-*.jsonl`, never
   * `<sessionId>.jsonl`), or a transcript pruned out from under us. The mock
   * backend, by contrast, resumes fine without a matching file (it replays from
   * its own store / the ring). So runQuery clears an orphaned resume id ONLY
   * for the real backend (spec/04 ## Resume recovery — start fresh, NO hang).
   * Defaults to `'mock'` when unset so tests keep their existing resume
   * behaviour.
   */
  sdkBackendKind?: 'real' | 'mock';
  /**
   * MCP servers the user's own agent config already names for a chat's folder
   * (the host wires in Claude Code's, `claudeConfigMcp.ts`), merged into
   * `extraMcpServers` ahead of the host's own Settings → MCP list. Absent means
   * none, so a suite's result never depends on the ambient config of whatever
   * host runs it.
   */
  discoverMcpServers?: (folder: string) => McpServerConfig[];
  /**
   * Shares each MCP server across chats instead of starting one per chat
   * (`sharedMcp.ts`). Defaults to a pool on a real backend; absent on a mock
   * one, where chats get the plain stdio entries.
   */
  sharedMcp?: SharedMcpPool;
  /**
   * What the engine asks about accounts, across providers: the credential each
   * turn runs under (the OAuth gate, spec/10-auth.md, run before every SDK
   * `query()`), labels, which accounts are spent, where a turn that failed on a
   * spent account moves next, the routing and limit state a blocked chat
   * reports, and whether the host has anywhere left to run.
   */
  accountService: AccountService;
  /** Emit each fan-out event upstream + into observers. */
  emit: (event: WireEvent) => void;
  /**
   * Send an entry to the server's record that no surface is sent live: a side
   * branch's content (spec/04 § Parallel branches), which the server keeps so
   * it can answer a history request naming that branch. Absent: not sent.
   */
  recordOnly?: (event: WireEvent) => void;
  /**
   * The SDK reported this account's usage for the session (5-hour) or week
   * (7-day) window (spec/10 § Surface in Settings — Usage). Optional: tests
   * that don't care about usage omit it and the report is just dropped.
   * Wired to re-send this host's `host.account` with the merged figures —
   * ChatRunner doesn't own the connected/email half of that report, so it
   * hands the window off rather than emitting `host.account` itself.
   */
  onRateLimit?: (chatId: string, scope: 'session' | 'week', window: RateLimitWindow) => void;
  /** A turn ended (however it ended) on this account, if it had one. */
  onTurnEnd?: (chatId: string, accountId: string | undefined) => void;
  logger: Logger;
  /** MCP child the SDK should launch per-query (real backend only). */
  mcpServer?: { command: string; args: string[]; env: Record<string, string> };
  /** Test hook: clock. */
  now?: () => number;
  /** How long the resume line waits for a released turn's first model output before the next chat starts anyway. 30 s by default. */
  resumeAdmitTimeoutMs?: number;
  /** How long a turn waits before it is tried again after its `attempt`th failure in a row (`retryPolicy.ts`). Test hook. */
  retryDelayMs?: (cls: 'outage' | 'broken', attempt: number) => number;
  /** Whether this host's link to the server is up. Absent: no link, so a provider that cannot be reached is no network. */
  isLinkOnline?: () => boolean;
  /** Whether a provider's API answers from here (`providerReach.ts`). A mock backend's provider always answers. */
  providerReachable?: (origin: string) => Promise<boolean>;
  /** Test hook: id generator. */
  generateChatId?: () => string;
  /**
   * Whether a chat's provider session can still be resumed (the host wiring
   * passes one that asks each provider). Defaults to the default provider's
   * own probe over `sessionStoreRoot` (its `defaultSessionProbe` trait).
   */
  sessionProbe?: SessionProbe;
  /**
   * Where the provider keeps sessions shared across chats (Claude Code's
   * projects root). Absent: the provider's own default. Its adapter reads it
   * when it makes a session ready for a turn.
   */
  sessionStoreRoot?: string;
  /**
   * Hook called at the start of every `sendInput` to optionally prepend
   * harness context (e.g. the meeting-mode panel). Returns the (possibly-rewritten) message that should
   * be passed to the SDK.
   */
  preprocessInput?: (req: SendInputOptions) => string | undefined;
  /** Hook called once the agent has committed a response on a chat (per turn). */
  onTurnCommitted?: (chatId: string) => void;
  /**
   * A turn whose message was already written into the chat (`deliverDrawn`) has
   * started. Such a turn writes no user message of its own, so this is how a
   * waiter that knows its `localId` learns its turn is the one now running.
   */
  onDrawnTurnStarted?: (chatId: string, localId: string) => void;
  /** Held from the start of a chat's pump until it settles, so the host cannot sleep mid-turn. */
  sleepGuard?: SleepGuard;
  /** Whether the host is in a full wake; a turn waits out a dark wake. */
  darkWake?: DarkWake;
  /** The shell PATH a turn runs under: a turn waits until it has been read, and is refused only when it cannot be. */
  userEnv?: { refusal(): string | undefined; untilRead(): Promise<void> };
  /**
   * Optional AI title summariser (spec/04 § Name). When set, the host fires
   * it ONCE per chat as soon as the chat's first user message is accepted —
   * asynchronously and non-blocking, before the turn itself even starts, so a
   * long-running first turn never delays the title landing — to turn that
   * message into a short human-readable title. It is deliberately OPTIONAL and
   * defaults to undefined: the existing host tests never provide it, so they
   * never touch the SDK for a title and are wholly unaffected. On success the
   * host sets `state.name`, persists it, and re-emits `chat.state`; on
   * null/failure the name stays null (NO FALLBACK to dumping the first user
   * message — the client shows "New chat"/folder).
   */
  generateTitle?: (input: {
    chatId: string;
    firstUserMessage: string;
    folder: string;
    chatModel?: string;
  }) => Promise<string | null>;
  /**
   * spec/14 § Tool runs — when a run of more than one groupable tool call
   * closes, the host asks this for a one-line label of what the run was for
   * and stamps it as `chat.tool_run_summary`. It THROWS on failure, and the
   * failure is stamped instead (NO FALLBACK). Optional so existing host tests
   * never reach the SDK.
   */
  summarizeToolRun?: (input: {
    chatId: string;
    folder: string;
    calls: Array<{ tool: string; args: unknown; failed?: boolean; outcome?: string }>;
    /** The run is still open: narrate what is happening now, not what happened. */
    live?: boolean;
  }) => Promise<string>;
  /**
   * Optional goal evaluator (spec/04 § Goals; `goalEvaluator.ts`). When set, the
   * host fires it once a chat with an open goal has stopped, asynchronously, to
   * rule on the goal's checklist. On null (failure) the host says so and the
   * next stop tries again. Optional so existing host tests never touch the SDK
   * for a goal.
   */
  evaluateGoal?: (
    input: GoalEvalInput,
    onAsked?: (asked: JudgeAsked) => void,
  ) => Promise<GoalEvalResult | null>;
  /** The strictness a goal set made by the host (`/goal <text>`, a job, the agent) starts with: Settings → Goals, read per goal. */
  goalStrictness?: () => GoalStrictness;
  /**
   * Writes the goal offered to a chat snoozed "until done" that has none
   * (`goalDraft.ts`). Null when it cannot, and the request then fails. Optional
   * so existing host tests never touch the SDK.
   */
  draftGoal?: (input: {
    chatId: string;
    transcript: string;
    folder: string;
    chatModel?: string;
  }) => Promise<string | null>;
  /**
   * Branch send-back summariser (spec/04 § Send back; `branchSendBackGen.ts`).
   * Same cheap-model shape as `summarizeToolRun`. THROWS on failure (NO
   * FALLBACK) — the caller records the attempt either way. Optional so
   * existing host tests never reach the SDK.
   */
  summarizeBranchSendBack?: (input: {
    chatId: string;
    branchId: string;
    folder: string;
    firstMessage: string;
    lastAssistantText: string;
  }) => Promise<string>;
  /**
   * The Manager's bounded context window (spec/06 § Bounded context) —
   * how many of its own messages the model sees, reconstructed fresh from
   * that window once the full track grows past it. Mutable at runtime via
   * `specialThread.setContextWindow` (`host.settings` → `managerContextWindow`),
   * same pattern as the other live settings. Defaults to a generous 200 so a host
   * that hasn't heard from the server yet doesn't truncate aggressively.
   */
  managerContextWindow?: number;
  /**
   * spec/07 § Direct calls — the note folded into a spoken turn on a chat that a
   * device is on a direct call to (its reply is read aloud), or undefined when no
   * direct call is open on that chat.
   */
  directCallNote?: (chatId: string) => string | undefined;
  /**
   * spec/09 § Said in a call — whether the chat's last turn was said to the user
   * in a call, read onto every `chat.state` as `turnSpokenInCall`. Absent on a
   * host with no voice: no turn is ever said in a call.
   */
  turnSpokenInCall?: (chatId: string) => boolean;
  /**
   * Every open chat on the account, one line each (spec/06 § Open chats), for the
   * front of a Manager session's first turn. Rejects when the server cannot be asked.
   */
  openChatsRoster?: () => Promise<string>;
  /**
   * Enable the todo auto-advance manager (patch/todo.md § Features to add —
   * "todo list"). When set, the host mirrors each chat's native TodoWrite list
   * onto chat state AND, once a turn settles with items still pending, fires the
   * next pending item back into the chat as a fresh `[todo]` turn — so the agent
   * works its list one focused turn at a time. OPTIONAL, defaults to false, so
   * existing host tests observe no TodoWrite mirroring or self-firing and are
   * unaffected. Production wires this on.
   */
  autoAdvanceTodos?: boolean;
  /** How often a watch's output or an agent's activity is restated in the running list; default 15 s. */
  runningQuietMs?: number;
  /**
   * Enable `agent_response` hooks (spec/20-hooks.md § On the agent's
   * response). When set, the host sends a `hook.agent_response_check_request`
   * to the server after EACH turn settles (special threads included — the
   * hook's own gate decides whether it applies), carrying the agent's full
   * reply and a deterministic tool-call tally. OPTIONAL, defaults to false, so
   * existing host tests observe no agent-response dispatch and are
   * unaffected. Production wires this on.
   */
  checkAgentResponseHooks?: boolean;
  /**
   * Delay before `maybeGenerateTitle`'s retry attempt, in ms. Defaults to
   * `TITLE_GEN_RETRY_DELAY_MS`. Tests override this to keep the retry-path
   * assertions fast.
   */
  titleGenRetryDelayMs?: number;
  /**
   * Per-host harness config (Task 3). When set, overrides the SDK query
   * options for every turn on this host. `skills` controls which skills are visible.
   */
  harnessConfig?: {
    skills?: string[] | 'all';
    /** spec/14 § Agent behavior — Memory toggle, applied by the adapter. */
    memoryEnabled?: boolean;
    /**
     * Settings → MCP: the host's ENABLED MCP servers, wired into every turn
     * after Patch's own `patch` server (Claude and Codex alike).
     */
    mcpServers?: McpServerConfig[];
    /** Settings → MCP: false leaves Patch's own `patch` tools server out of every turn. Absent = on. */
    patchMcpEnabled?: boolean;
    /** Settings → Tools: Patch's own tool groups off for every chat's agent. */
    agentToolGroupsOff?: ToolGroup[];
  };
  /**
   * The chats' own history log (spec/04 § History). Omitted → one rooted
   * beside the meta store: `~/.patch/chats/<id>/events.jsonl` and
   * `~/.patch/blobs`. Injected by tests that need to watch its fsyncs.
   */
  chatLog?: ChatLog;
  /**
   * The agent browser (spec/02 § Browser). Omitted → one rooted beside the
   * meta store: `~/.patch/browser/profile` for the persistent 'logged-in'
   * context. Injected by tests that need a fake Chromium.
   */
  browser?: BrowserManager;
  /** Deployment signing stays on the paired server; the host receives only this RPC facade. */
  webBotAuth?: WebBotAuthConfig;
  /** spec/02 § Browser — In the Patch app: the app on this host hosts the agent's browser. */
  appBrowser?: AppBrowserLink;
  /**
   * Computer use (`patch_browser_mouse` / `patch_browser_key`) is off by
   * default: without a standing grant the first use in a chat asks the user
   * Deny / Allow / Always allow. Omitted → no standing grant can be stored, so
   * every chat asks.
   */
  computerUse?: {
    alwaysAllowed: () => boolean;
    setAlwaysAllowed: () => void;
  };
  /**
   * Screen control (spec/02 § Screen control): this computer's driver, its mode in host.json,
   * and the experimental switch. Omitted (tests), the host has an unsupported driver and the
   * tools refuse as experimental.
   */
  screen?: {
    driver: ScreenDriver;
    mode: () => ScreenMode;
    setMode: (mode: ScreenMode) => void;
    experimental: () => boolean;
  };
}
