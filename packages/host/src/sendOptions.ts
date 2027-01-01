import type { AttachmentRef, ChatSender, JobSource, TurnOrigin } from '@patch/wire';
import type { PatchStart } from '@patch/wire/rows';
import { type SdkPermissionMode } from './chatState.js';
import { type ForkRun, type GoalTriggerInfo, type HookTriggerInfo } from './chat/turnRequest.js';
import type { ChatInputEvent, ChatInputSource, PanelSource } from '@patch/wire';
import { voicePrefixForSource } from './specialThreads.js';

export interface SpawnChatOptions {
  folder: string;
  name?: string;
  prompt?: string;
  /** What sent the prompt when a person did not: a job's spawn. */
  source?: ChatInputSource;
  /** The chat whose agent wrote the prompt, for a subagent. */
  from?: ChatSender;
  /** `machine` when the prompt is not the person's and there is no `source` to say whose it is. */
  origin?: 'machine';
  /**
   * Server-allocated chatId (ULID per spec/04). When omitted, the host
   * generates one. Production traffic over WS always supplies it; the unit
   * tests omit it (the host's `generateChatId` hook produces deterministic
   * ids in those cases).
   */
  chatId?: string;
  /** The seq the chat's first entry takes: past what the server's record of it holds. */
  nextSeq?: number;
  /** Idempotency key for spawn — host dedupes (localId) within a window. */
  localId?: string;
  /**
   * Spawn into HIDDEN (spec/04 § Hidden) — a job whose action sets
   * `startHidden` (spec/08 ## Action). Defaults to the active list.
   */
  hidden?: boolean;
  /**
   * SDK `query()` model override (CLI `--model`). Persisted to in-memory chat
   * state and reused for every turn in this chat's host lifetime.
   */
  model?: string;
  /**
   * SDK `query()` permission mode for the new chat. Unset means no per-chat
   * override — the chat follows its host's default, floored at `'auto'`
   * (spec/02 § Permission mode).
   */
  permissionMode?: SdkPermissionMode;
  /**
   * The stored account this chat's turns start on (spec/10 § Backend
   * credentials — preferred account). The caller has already checked the host
   * holds it; fixed for the chat's life.
   */
  preferredAccountId?: string;
  /**
   * Marks the new chat as a `patch_delegate` subagent of `parentChatId`
   * rather than an ordinary chat (spec/06 § Cross-chat tools —
   * patch_delegate). Stamped onto `meta.subagent` and never cleared.
   */
  subagent?: {
    parentChatId: string;
    label: string;
    callId?: string;
    judge?: { goalId: string };
  };
  /**
   * The chat whose `patch_spawn` is creating this one. Stamped onto
   * `meta.spawnedByChatId` and announced as `parentChatId` on `chat.spawned`.
   */
  spawnedByChatId?: string;
  /** Tools the chat starts with switched off: what `startUnder` gave, here or on the asking host. */
  disabledTools?: string[];
  /** Outside content asked for this chat (`isRestrictedSource`). */
  restricted?: boolean;
}

/**
 * What a `chat.input` frame asks the runner to do. One place, so a message that
 * arrives as a frame and one the server hands over at a tool boundary become
 * the same turn.
 */
export function chatInputToSendOptions(event: ChatInputEvent): SendInputOptions {
  const voicePrefix = voicePrefixForSource(event.source);
  const panel = panelOf(event.source);
  return {
    chatId: event.chatId,
    message: event.message,
    localId: event.localId,
    ...(event.voicePrefix !== undefined
      ? { voicePrefix: event.voicePrefix }
      : voicePrefix !== undefined
        ? { voicePrefix }
        : {}),
    ...(event.source !== undefined ? { source: event.source } : {}),
    ...restrictedOf(event),
    ...(event.reveal ? { fromAgent: true } : {}),
    ...(event.drawnAtSeq !== undefined ? { deliverDrawn: event.drawnAtSeq } : {}),
    ...(event.fork ? { fork: event.fork } : {}),
    ...(event.trigger?.kind === 'goal'
      ? {
          goalTrigger: {
            ...(event.trigger.goalKind !== undefined ? { kind: event.trigger.goalKind } : {}),
            reason: event.trigger.reason,
          },
        }
      : {}),
    ...(event.trigger?.kind === 'hook' ? { hookTrigger: { hooks: event.trigger.hooks } } : {}),
    ...(event.source?.kind === 'job' ? { job: event.source } : {}),
    ...(event.source?.kind === 'chat'
      ? { from: { chatId: event.source.chatId, title: event.source.title } }
      : {}),
    ...(panel ? { panel } : {}),
    // spec/14 & spec/15 § Composer — attachments ride the chat.input; the host
    // resolves each ref to its stored path and folds it into the turn.
    ...(event.attachments !== undefined ? { attachments: event.attachments } : {}),
    // patch/todo.md — per-chat Tools panel OFF set rides the chat.input so a
    // disabled tool is removed from the model's context for the turn.
    ...(event.disabledTools !== undefined ? { disabledTools: event.disabledTools } : {}),
    // spec/04 § Hidden — neither a person's message nor a job's fire takes a chat
    // out of Hidden. spec/14 § Job trigger turn — the SAME signal also
    // flags the turn itself as transcript furniture rather than a user bubble.
    // A Pad's or a view's delivery is system input too (not typed), but the user's own Send
    // started it, so it still counts as the user's activity. An MCP app can send unasked.
    ...(event.source?.kind === 'job' || panel ? { jobTrigger: true } : {}),
    // A `host` origin is an agent's CLI send-to, not a person: it must not
    // move the chat up the sidebar (spec/14 § Sidebar ordering).
    ...(event.source?.kind === 'job' ||
    event.source?.kind === 'mcp-app' ||
    event.origin === 'machine' ||
    event.trigger !== undefined
      ? {}
      : { fromUser: true }),
    ...(event.origin === 'machine' ? { origin: 'machine' as const } : {}),
    // spec/04 § Branching — address a specific branch; absent means the active one.
    ...(event.branchId !== undefined ? { branchId: event.branchId } : {}),
    // spec/12 § Retry in place — a person re-running a turn folds into its bubble.
    ...(event.retryOfSeq !== undefined ? { retryOfSeq: event.retryOfSeq } : {}),
    // spec/04 § Message queueing — "Send, wait until agent finished".
    ...(event.afterTurn ? { afterTurn: true } : {}),
  };
}

/**
 * A turn the host sends back to the server's queue, as the `chat.input` it came
 * as (or would have come as): what the queue holds is whole, so it can hand the
 * turn over again exactly.
 */
export function sendOptionsToChatInput(req: SendInputOptions): ChatInputEvent {
  if (req.asReceived) return req.asReceived;
  return {
    type: 'chat.input',
    chatId: req.chatId,
    message: req.message,
    localId: req.localId,
    ...(req.source !== undefined ? { source: req.source } : {}),
    ...(req.restricted ? { restricted: true as const } : {}),
    ...(req.voicePrefix !== undefined && voicePrefixForSource(req.source) !== req.voicePrefix
      ? { voicePrefix: req.voicePrefix }
      : {}),
    ...(req.attachments !== undefined ? { attachments: req.attachments } : {}),
    ...(req.disabledTools !== undefined ? { disabledTools: req.disabledTools } : {}),
    ...(req.retryOfSeq !== undefined ? { retryOfSeq: req.retryOfSeq } : {}),
    ...(req.afterTurn ? { afterTurn: true } : {}),
    ...(req.origin === 'machine' ? { origin: 'machine' as const } : {}),
    ...(req.fromAgent ? { reveal: true } : {}),
    ...(req.deliverDrawn !== undefined ? { drawnAtSeq: req.deliverDrawn } : {}),
    ...(req.fork
      ? {
          fork: {
            throughNativeId: req.fork.throughNativeId,
            ...(req.fork.fromSessionId !== undefined
              ? { fromSessionId: req.fork.fromSessionId }
              : {}),
          },
        }
      : {}),
    ...(req.goalTrigger
      ? {
          trigger: {
            kind: 'goal' as const,
            ...(req.goalTrigger.kind !== undefined ? { goalKind: req.goalTrigger.kind } : {}),
            reason: req.goalTrigger.reason,
          },
        }
      : {}),
    ...(req.hookTrigger
      ? { trigger: { kind: 'hook' as const, hooks: req.hookTrigger.hooks } }
      : {}),
  };
}

export interface SendInputOptions {
  /** The person pressed send-now: it interrupts the running turn and runs next. */
  sendNow?: boolean;
  /** Where the message came from, when a `chat.input` named it (a job, a voice device). */
  source?: ChatInputSource;
  /**
   * The host's own re-send of a turn it owes (a retry, a reattach): never handed
   * back to the queue, whatever the chat is doing.
   */
  own?: boolean;
  /** The turn is a person's answer to a decision card: it does not answer a question the chat is parked on. */
  answersCard?: true;
  /** The person's message this turn was made from. A turn handed back to the queue is this message, not the turn made of it. */
  asReceived?: ChatInputEvent;
  /**
   * The server's queue pulled this message at a tool boundary: hand it to the
   * running turn rather than starting one. Called with the text for the agent.
   */
  deliver?: (text: string) => void;
  chatId: string;
  message: string;
  /** Idempotency key (chatId, localId). */
  localId: string;
  voicePrefix?: string;
  /**
   * Composer attachments (spec/14 & spec/15 § Composer). Refs only — the bytes
   * were already stored under the chat's dir by `ChatAttachments.store` (the server
   * round-trips the upload over `patch.attachment.store_*` before the surface
   * sends this turn). The host resolves each ref to its on-disk path and folds
   * the paths into the prompt so Claude reads the files. NO FALLBACK: a ref with
   * no file on disk fails the turn loudly.
   */
  attachments?: AttachmentRef[];
  /**
   * Tools the user switched OFF for this chat in the surface's Tools panel
   * (patch/todo.md — "turn them on and off"). The host keeps it on the chat, so
   * it holds for every later turn whoever starts it. Absent ⇒ unchanged; an
   * empty list turns every tool back on.
   */
  disabledTools?: string[];
  /**
   * Run this turn as the first turn of a FORKED session (spec/04 § Branching).
   * Set only by `forkChat`; carried through the queue so a fork that lands
   * behind a running turn still forks when IT runs, never earlier and never on
   * some other turn.
   */
  fork?: ForkRun;
  /**
   * Who started this turn (spec/09 § Whose turn it was). Omitted means `user` —
   * which is what every surface composer and voice turn is, so
   * only the host's own self-started turns (a self-wake firing, the todo list
   * advancing) and an agent's `patch_send_to` have to say anything.
   *
   * It decides whether the turn SETTLING raises a chat-completion notification,
   * and nothing else: a `host` turn runs exactly like a `user` one.
   */
  origin?: TurnOrigin;
  /**
   * A person sent this — a surface composer, a voice turn, a fork or side
   * message — rather than a job fire, an agent, or the host itself (spec/04
   * § Hidden). A person's message does NOT take a chat out of Hidden. Separate
   * from `origin`, which is about the completion doorbell: a job's fire is a
   * `user` turn there (spec/09 § Whose turn it was) but not a person here.
   */
  fromUser?: boolean;
  /**
   * Another agent wrote this via `patch_send_to`. Like a person's message it
   * brings the chat back to the main list — out of Hidden, out of a snooze, out
   * of Archived — because a chat that has been written to should be seen
   * (spec/04 § Hidden). Unlike `fromUser` it makes no claim that a person sent it.
   */
  fromAgent?: boolean;
  /**
   * This turn is a job's own fire into the chat (spec/08 § Action — a
   * `continue`/`message` action's fire into an EXISTING chat), not something
   * the user typed. Set only by the server's job dispatcher via
   * `chat.input.source.kind === 'job'` (index.ts). Rides onto the persisted
   * user `chat.message` as `jobTrigger` so a surface renders it as transcript
   * furniture (spec/14 § Job trigger turn) instead of a user bubble, whichever
   * turn of the chat it lands on — unlike `fromUser`, which only ever decides
   * Hidden membership.
   */
  jobTrigger?: boolean;
  /** The job's fire, from `chat.input.source`, so a turn handed back to the queue keeps it: the host draws and frames the turn from it. */
  job?: JobSource;
  /**
   * Whether a restricted chat or turn sent or scheduled this (spec/08 § Outside content). A sender
   * that keeps its own mark says either way; left out, intake decides.
   */
  restricted?: boolean;
  /** The Pad, view or MCP app that wrote this, from `chat.input.source`: the host draws and frames the turn from it. */
  panel?: PanelSource;
  /** The chat that sent this, as the server stamped it (`source` kind `chat`): the host draws and frames the turn from it. */
  from?: ChatSender;
  /**
   * This turn is a `block` resubmit the host fired because an
   * `agent_response` hook asked the agent to redo its answer
   * (`handleHookAgentResponseOutcome`, spec/20-hooks.md § On the agent's
   * response). Rides onto the persisted `chat.message` as `hookTrigger` so a
   * surface renders it as the same quiet transcript furniture as a job
   * trigger turn. Never set by a surface — only the host's own
   * `handleHookAgentResponseOutcome`.
   */
  hookTrigger?: HookTriggerInfo;
  /**
   * This turn is a `not_met` resubmit the host fired because the chat's goal
   * evaluator judged the condition not yet satisfied (spec/04 § Goals —
   * `maybeEvaluateGoal`). Rides onto the persisted `chat.message` as
   * `goalTrigger` so a surface renders it as the same quiet transcript
   * furniture as a hook's `block` resubmit. Never set by a surface — only the
   * host's own `maybeEvaluateGoal`.
   */
  goalTrigger?: GoalTriggerInfo;
  /** Which part of Patch started this turn, said by that part: it becomes the message's `line`. */
  started?: PatchStart;
  /**
   * Hold this message until the running turn has finished, instead of handing
   * it over at the next tool boundary ("Send, wait until agent finished").
   * Behind an idle chat it changes nothing: the turn starts at once.
   */
  afterTurn?: boolean;
  /**
   * This turn has ALREADY been drawn as a user bubble once and is being re-sent
   * by the host on the user's behalf — a restart resume, or a rung of the
   * SDK-error ladder (spec/12 § A turn is owed until it settles). The value is
   * the seq of the ORIGINAL user message, which rides out on this attempt's
   * `chat.message` as `retryOfSeq` so the surfaces fold it into the bubble
   * already on screen instead of drawing the same message again.
   *
   * Set by the host's own re-send paths, and by a surface's Retry on a turn
   * (`chat.input.retryOfSeq`, spec/12 § Retry in place). A user retyping the
   * same thing is still a new turn, not an attempt at an old one.
   */
  retryOfSeq?: number;
  /**
   * The turn's message is ALREADY in the record at this seq and the provider
   * never received it (plan decision 22, `RecoveryOwner.settle`): it is delivered to
   * the provider now without writing it again, so the chat shows it once and
   * the existing entry is the one the model answers.
   */
  deliverDrawn?: number;
  /** A released park: it goes ahead of whatever was typed while it waited. */
  ahead?: boolean;
  /**
   * Address this input at a specific branch (spec/04 § Branching). Absent
   * means the chat's active branch — today's behaviour, unchanged. Naming a
   * non-active branch runs on its own line (`SideTurns`).
   */
  branchId?: string;
}

/** A job, a chat and a trigger carry their own mark, so its absence says unrestricted. */
function restrictedOf(event: ChatInputEvent): { restricted?: boolean } {
  if (event.restricted) return { restricted: true };
  const marks =
    event.source?.kind === 'job' || event.source?.kind === 'chat' || event.trigger !== undefined;
  return marks ? { restricted: false } : {};
}

function panelOf(source: ChatInputSource | undefined): PanelSource | undefined {
  return source?.kind === 'pad' || source?.kind === 'view' || source?.kind === 'mcp-app'
    ? source
    : undefined;
}
