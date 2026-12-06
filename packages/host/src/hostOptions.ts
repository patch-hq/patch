import type { SendInputOptions } from './sendOptions.js';
import { type DurableTurnConfig } from './durableTurn.js';
import type { SleepGuard } from './sleepGuard.js';
import type { SleepWatch } from './sleepWatch.js';
import { SharedMcpPool } from './sharedMcp.js';
import { type SecretLookup } from './mcpClient.js';
import type { Logger } from 'pino';
import { ChatErrorCode } from '@patch/wire';
import type { WireEvent, RateLimitWindow, McpServerConfig } from '@patch/wire';
import { type MetaStore } from './meta.js';
import { type BedrockRun, type SdkBackend } from './sdkBackend.js';
import { type SessionProbe } from './history.js';
import { type SdkPermissionMode } from './chatState.js';
import type { WebBotAuthConfig } from './webBotAuth.js';
import { BrowserManager, type AppBrowserLink } from './browser.js';
import { type GoalEvalInput, type GoalEvalResult } from './goalEval.js';
import { type ToolGroup } from '@patch/wire';
import type { AccountStrategy, ChatInputEvent } from '@patch/wire';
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
  | { ok: true; accessToken: string; accountId?: string; bedrock?: BedrockRun }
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
  /** Reads the host's Secrets, for the token of an MCP server reached over HTTP. */
  secrets?: SecretLookup;
  /**
   * OAuth gate (spec/10-auth.md "Claude OAuth — non-negotiable"). Called
   * BEFORE every SDK `query()` — re-reads ~/.claude.json so a credential that
   * expired or was deleted mid-run is caught. On a miss the host emits
   * `host.unauthenticated` and refuses to start the query. Production wires
   * this to a live re-read of the OAuth file; tests inject a stub.
   *
   * Exactly one of `resolveOAuth` / `oauthAccessToken` must be supplied.
   * `resolveOAuth` takes precedence when both are present. It takes no
   * account: which key a turn runs on is decided host-wide, first-with-credit
   * in the stored order (spec/10 § Backend credentials — multiple accounts),
   * and is reported back on the result rather than chosen by the caller.
   */
  resolveOAuth?: (
    model?: string,
    /**
     * Present when a TURN is starting, naming its chat — so the host can put
     * that chat's preferred account first and move a round-robin on. Absent for
     * a check that runs nothing (a spawn's credential check), which must not
     * spend a place in the rotation.
     */
    turn?: {
      chatId: string;
      preferredAccountId?: string;
      sessionAccountId?: string;
      anyAccount?: boolean;
      /** Only asking where this chat would run (a spawn naming an account): nothing moves on. */
      check?: boolean;
    },
  ) => OAuthCheckResult | Promise<OAuthCheckResult>;
  /**
   * A turn just failed because ITS ACCOUNT has no credit left. Return the next
   * account to try, by the host's priority order, or undefined when there is
   * none (spec/10-auth.md § Backend credentials — multiple accounts).
   *
   * The point of a host holding two accounts is that the second one gets used:
   * an account hitting its spend limit used to stop every chat on it dead, in a
   * retry loop, while a funded account sat unused. Returning an id here runs
   * the turn again immediately — on whatever the host now resolves to, which is
   * this id, because the spent one has just been recorded as spent.
   *
   * `spentAccountId` is the account the failing turn actually RAN on, as
   * reported by `resolveOAuth` — not a preference, which a chat does not have.
   *
   * Absent (tests, single-account hosts) means no failover: the turn falls
   * through to the usual rate-limit park, which waits for the reset.
   */
  /** An account's label, for the chat header and the switch line. */
  accountLabel?: (model: string | undefined, accountId: string) => string | undefined;
  /**
   * Whether a turn moving off `fromAccountId` is because that account is out
   * of credit, and when it comes back if known. Only such a move is said in
   * the chat: a round-robin turn moving on is the strategy working, not news.
   */
  accountSpent?: (
    model: string | undefined,
    fromAccountId: string,
  ) => { spent: boolean; until?: number };
  nextAccountAfterExhausted?: (
    chatId: string,
    spentAccountId: string | undefined,
    message: string,
    /**
     * What the provider said about the limit, structured — in particular
     * `resetsAt`, an exact epoch on the failing message.
     *
     * Passed through because the host records the exhaustion, and a reset it
     * has to re-derive from the prose ("… resets 7pm (UTC)") is one that a
     * structured-only refusal leaves it without: the account is then sidelined
     * with no reset time, so nothing is armed for its return. The turn path
     * already prefers the structured field for its own park; the rotation was
     * reading the sentence.
     */
    limit?: { resetsAt?: number },
  ) => string | undefined;
  /**
   * What the host knows about an account's limits right now — its label, which
   * pool is refusing, how full it is, when it clears, and whether other stored
   * accounts went down with it because they share its organisation.
   *
   * Injected rather than read here because the runner owns turns, not
   * credentials; the host owns the account store and the usage tracker.
   * Absent (tests, hosts with no store) simply means the block is reported with
   * whatever the turn itself observed.
   */
  accountLimitInfo?: (accountId: string | undefined) =>
    | {
        label?: string;
        /**
         * The pool that RAN OUT. Never the overflow pool: that is what covers
         * for these two, and naming it as the limit hit reads as nonsense.
         */
        scope?: 'session' | 'week';
        /**
         * `scope` comes from a forecast (a pool at 98%+), not a refusal. Good
         * enough to route around the account, not evidence that a failure the
         * provider never called a limit was about credit.
         */
        estimated?: boolean;
        utilization?: number;
        resetsAt?: number;
        /** Extra usage could not cover it — why this is a stop, not a spill. */
        overageBlocked?: boolean;
        overageReason?: string;
      }
    | undefined;
  /**
   * Does this host have NO account with credit right now?
   *
   * The same question `nextAccountAfterExhausted` answers by returning
   * undefined, asked WITHOUT a failure to hang it on — because the knowledge is
   * the host's and outlives the turn that discovered it. A turn that dies for
   * some unrelated reason (a killed `claude`, a dropped socket) while every key
   * is spent is still a turn blocked on credit, and the retry ladder must not
   * treat it as a blip: three attempts 90 seconds apart cannot outlast a weekly
   * window, and the generic failure they end on overwrites the chat's stored
   * limit wording — which is the only thing the credit-return sweep recognises.
   *
   * That is how chat 01M3Y2GYHVQB6N1N3MV6WH6P32 died for thirteen hours on
   * 6 Oct 2026: parked correctly at 19:59 against a spent host, re-run by the
   * 60-second guess at 20:00, killed with `exited with code 143`, laddered four
   * times, left `errored` reading "Claude Code process exited with code 143" —
   * so when the limit reset at 21:00 nothing could tell it had ever been about
   * credit.
   *
   * Absent (tests, hosts with no account store) means "cannot tell", which is
   * reported as `false`: the ladder behaves exactly as it did before.
   */
  hostOutOfCredit?: (chatId?: string) => boolean;
  /**
   * The routing strategy in force and how far through the held accounts the
   * exhaustion has got, for the chat to say beside the limit ("Round robin —
   * all 3 accounts out, next resets 14:00 (personal)"). Undefined for a host
   * with no account store, which has nothing to say.
   */
  accountRouting?: (model: string | undefined) =>
    | {
        strategy: AccountStrategy;
        accounts: number;
        exhausted: number;
        nextResetsAt?: number;
        nextLabel?: string;
      }
    | undefined;
  /**
   * Static access token — convenience for tests that don't exercise the gate.
   * When `resolveOAuth` is absent this is wrapped into an always-ok resolver.
   */
  oauthAccessToken?: string;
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
  /** Tells a turn that died because the host slept from one that failed on its own. */
  sleepWatch?: SleepWatch;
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
   * Optional goal evaluator (spec/04 § Goals; `goalEval.ts`). When set, the
   * host fires it after EACH turn settles on a chat with an active goal —
   * asynchronously and non-blocking — to judge the condition against the
   * transcript so far. On `not_met` the host resubmits with the reason as
   * guidance; on `met`/`impossible` it clears the goal (§ `settleGoal`). On
   * null (failure) nothing changes — the next settle tries again. Optional so
   * existing host tests never touch the SDK for a goal.
   */
  evaluateGoal?: (input: GoalEvalInput) => Promise<GoalEvalResult | null>;
  /**
   * How long to wait before re-checking a goal deferred on running
   * `patch_watch` tasks (`GOAL_WATCH_POLL_MS`'s default). Overridable so tests
   * don't wait out the real interval; production never sets it.
   */
  goalWatchPollMs?: number;
  /**
   * Writes the goal for a chat snoozed "until done" that has none
   * (`goalDraft.ts`). Null when it cannot; the snooze is then refused. Optional
   * so existing host tests never touch the SDK.
   */
  draftGoal?: (input: {
    chatId: string;
    transcript: string;
    folder: string;
    chatModel?: string;
  }) => Promise<string | null>;
  /** How long a goal-held snooze may sit stranded before it ends. Tests only. */
  snoozeStrandedGraceMs?: number;
  /** The longest an "until done" snooze lasts. Tests only. */
  snoozeUntilDoneLimitMs?: number;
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
   * Cross-host peek (spec/03 § Cross-chat tools — same relay `patch_peek`
   * uses). A finished-chats delivery reads the latest reply of a chat on
   * another host through this.
   */
  peekRemoteChat?: (req: {
    sourceChatId: string;
    targetChatId: string;
    limit?: number;
  }) => Promise<{ chat_state: unknown; events: unknown[]; truncated: boolean }>;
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
   * Every open chat on the account, one line each (spec/06 § Open chats), for the
   * front of a Manager session's first turn. Rejects when the server cannot be asked.
   */
  openChatsRoster?: () => Promise<string>;
  /**
   * Ask the server what it is holding for this chat, at a tool boundary (spec/04
   * § Message queueing — the server-run queue). Absent, or an empty answer, means
   * nothing is waiting there.
   */
  pullQueued?: (chatId: string) => Promise<ChatInputEvent[]>;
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
  /** Test seam: how often unsettled subagents are checked for a dead session. */
  delegateOrphanSweepMs?: number;
  /** How long a subagent may sit idle on pending background work before its parent is told. */
  delegateIdleNoticeMs?: number;
  /** How often a live subagent's last-activity time is restated; default 15 s. */
  delegateActivityRefreshMs?: number;
  /**
   * How long a turn may sit silent after the provider reports a window
   * `rejected` before it is failed as a hit limit. Defaults to
   * `LIMIT_STALL_GRACE_MS`.
   */
  limitStallGraceMs?: number;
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
   * options for every turn on this host. `systemPrompt` replaces the SDK
   * default; `skills` controls which skills are visible.
   */
  harnessConfig?: {
    systemPrompt?: string;
    toolsPrompt?: string;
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
}
