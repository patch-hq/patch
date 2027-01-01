// spec/07 § The voice agent and the chat's agent / § Keeping voice and text as
// one conversation / § A call stays on its chat / § Call cost — the glue
// between open voice sessions and the chats they are on:
//
//   - the timeline a voice agent writes its exchanges into,
//   - the voice agent's tools that need the host (VoiceAgentLink): pass to
//     agent, check status, look back, switch chat, and the start context,
//   - hand-offs tracked from the host's own events, and the chat agent's
//     answers pushed into the call when they land: the answer to a hand-off
//     to the call that made it, and any other reply that ends a turn to every
//     call on that chat. Progress messages mid-turn are not pushed, and
//     nothing else the chat's agent writes reaches a call,
//   - costing a call when it ends.

import type { VoiceBridge } from '../chat/voiceBridge.js';
import type { StateEventBuilder } from '../chat/stateEvent.js';
import type { ChatPermissions } from '../chat/permissions.js';
import type { Intake } from '../chat/intake.js';
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type {
  CallRecord,
  CallTakeEvent,
  ChatVoiceHandoffEvent,
  VoiceRelayInstructions,
  WireEvent,
  SpeakerStamp,
} from '@patch/wire';
import type { SessionDeps, SessionInit, VoiceTurnSource } from './session.js';
import { approvalInWords } from './spokenApproval.js';
import { speakerTag } from '../specialThreads.js';
import type { VoiceReplyBridge } from './replyBridge.js';
import type { VoiceSessionLike, VoiceTimeline } from './voice-session-like.js';
import {
  callSummaryLine,
  mergeCallCostings,
  costCall,
  mergeRealCharges,
  type CallCosting,
  type EngineCosting,
  type RealCharge,
} from './voiceCost.js';
import type { VoiceLedger } from './voiceLedger.js';
import type { CallRegistry } from '../calls/callRegistry.js';
import { RemoteRelayError } from '../remote-relay.js';
import { formatCallReply, spokenTime } from '@patch/wire';
import { Refusal } from '../control/refusal.js';
import type { Asking } from '../permission/asking.js';
import type { ApprovalGate } from '../permission/gate.js';
import { theSurface } from '@patch/wire/call-model';
import { CALL_SWITCHED_LINE } from '@patch/wire/audio';
import { accountTimeZone } from '../accountTime.js';
import {
  ageWords,
  relayPush,
  startContextText,
  switchedMessage,
  type SendToChatOutcome,
  type SwitchOutcome,
  type VoiceAgentLink,
} from './voiceAgent.js';
import {
  ChatLookupError,
  MANAGER_CHAT_ID,
  displayName,
  type ChatEntry,
  type ChatLookup,
} from './chatLookup.js';

/** How a spoken turn is tagged in the chat: its ingress, and whether the voice agent handed it off. */
export function voiceTag(source: VoiceTurnSource, handoff: boolean): string {
  const from = source.kind === 'voice-device' ? `device:${source.deviceId}` : source.surfaceKind;
  return `[voice${handoff ? ' hand-off' : ''} • ${from}${speakerTag(source.speaker)}] `;
}

/** A spoken turn's localId: unique per turn, so its own message and turn can be recognised. */
export function voiceLocalId(source: VoiceTurnSource): string {
  // Every live audio session carries a sessionId; a device is named by its own id.
  const suffix =
    source.kind === 'voice-device'
      ? `device:${source.deviceId}`
      : (source.sessionId ?? source.surfaceKind);
  return `voice-${suffix}-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

/** How often a turn being spoken, the user's or the voice's, is rewritten into the chat as it grows. */
const VOICE_TURN_WRITE_MS = 300;

/** Where a hand-off stands, as recorded in the chat (spec/14 § Hand-off rows). */
export type VoiceHandoffRecord = Omit<ChatVoiceHandoffEvent, 'type' | 'seq' | 'branchId'>;

/** What the glue needs from the chat host. */
export interface ChatVoiceHost {
  voice: Pick<
    VoiceBridge,
    | 'recordMessage'
    | 'updateMessage'
    | 'recordCallNote'
    | 'deliverResult'
    | 'recordHandoff'
    | 'recordToolCall'
    | 'recordToolResult'
    | 'startFacts'
    | 'lastAgentMessage'
    | 'search'
  >;
  stateEvent: Pick<StateEventBuilder, 'activity'>;
  /** Queue a turn for the chat's agent; rejects when it could not be given to the agent. */
  intake: Pick<Intake, 'sendInput'>;
  /** The approvals the chat is waiting on, and the way to answer one. */
  permissions: Pick<ChatPermissions, 'approvalsFor' | 'respond'>;
  chatState: { get(chatId: string): { folder: string } | undefined };
}

export type MoveCallOutcome =
  | { open: false }
  | {
      open: true;
      outcome: { ok: true; chatId: string; name: string } | { ok: false; message: string };
    };

export interface ChatVoice {
  makeTimeline(init: SessionInit, speaker?: () => SpeakerStamp | undefined): VoiceTimeline;
  /** The voice agent's tools that the host answers. */
  link: VoiceAgentLink;
  /** A call's transcribed turn, sent to its chat; resolves with the agent's spoken reply. */
  submitUserTurn: SessionDeps['submitUserTurn'];
  /**
   * A chat's agent moves the user's open call to another chat, as the voice
   * agent's own switch chat does, and tells the voice agent where it is now.
   * `open` is false when no call is open on `fromChatId`.
   */
  moveCall(
    agentChatId: string,
    fromChatId: string,
    chat: string,
    message: string | undefined,
    asking: Asking,
  ): Promise<MoveCallOutcome>;
  /** The id of the one chat a name or id means to a call on `fromChatId`; rejects with a `ChatLookupError` for none or several. */
  chatNamed(fromChatId: string, chat: string): Promise<string>;
  /** The server moves a call to a chat on this host: run it there. Rejects with why it cannot, having changed nothing. */
  takeCall(req: CallTakeEvent): Promise<CallRecord>;
  /** Another host runs the call now: let it go here, saying where it went, or that it never came. */
  releaseCall(callId: string, toName: string, abandoned?: boolean): void;
  /** A call taken from another host has its line up here: its voice says which chat it is on. */
  callArrived(info: { sessionId: string; chatId: string }): void;
  /**
   * End the call open on a chat as the agent ending it (`patch_end_call`): an app call held by this
   * host's audio server, or a direct call, whose line is on its device and which ends by its record.
   * False when no call is open on the chat.
   */
  endCall(chatId: string, goodbye?: string): Promise<boolean>;
  /** A hand-off's own turn has started on its chat (the chat's agent took it). */
  handoffStarted(info: { chatId: string; handoffId: string }): void;
  /** Feed every outbound wire event through here. */
  observe(event: WireEvent): void;
  /**
   * Whether the chat's last turn was said to the user in a call (spec/09 § Said
   * in a call): its reply, hand-off answer or failure pushed into a voice agent
   * call, or its reply read by a direct call open on the chat. Set as the turn
   * ends, before the chat's settling state goes out; cleared as the next starts.
   */
  turnSpokenInCall(chatId: string): boolean;
  /**
   * An app call's session opened: the call's quiet `Call started` line in the chat,
   * once per call (`callId`), not again for a session it moved or resumed to.
   */
  callStarted(init: SessionInit, callId?: string): void;
  /** A provider's session limit ended a call's provider session and the call went on in a new one. */
  providerSessionSwitched(info: { init: SessionInit; chatId: string }): void;
  /** A direct call opened on its device: `Call started`, once per call. */
  directCallStarted(info: { chatId: string; callId?: string }): void;
  /**
   * A call's record changed (spec/07 § Call lines): a move to another device is
   * said in the chat, and a call that ended with no session open has its line
   * written from the parts it already ran.
   */
  callRecordChanged(prev: CallRecord | undefined, next: CallRecord): void;
  /** One session of a call ended, with what it used: one part of the call's one line. */
  callEnded(info: {
    init: SessionInit;
    /** The call record the session carried; absent for a session no record held. */
    callId?: string;
    chatId: string;
    startedAt: number;
    endedAt: number;
    engine: EngineCosting;
    /** Why the call ended in error: said in the chat before the call's own line. */
    failure?: string;
  }): void;
  /** A call was refused before it dialled: the reason, as one line in the chat. */
  callRefused(info: { chatId: string; message: string }): void;
  /**
   * A direct call ended on its device (spec/07 § Call cost): kept on the
   * ledger, and one part of the call's one line, as every session is.
   */
  directCallEnded(costing: CallCosting, callId?: string): void;
}

/** A hand-off: where it stands, as recorded in the chat, and the call that made it. */
interface Handoff {
  record: VoiceHandoffRecord;
  sessionId: string;
  /** Who made it: a voice device's answer is spoken on it once the call is over. */
  source: VoiceTurnSource;
}

/** What the chat's agent is doing now, from the host's own events. */
interface ChatNow {
  turnStartedAt?: number;
  step?: { label: string; since: number };
  /** The last message the agent wrote in the running turn: what ends it, when it ends. */
  lastReply?: string;
  /** Every message the agent wrote in the running turn: a hand-off's row holds them all. */
  replySeqs: number[];
  /**
   * Hand-offs the running turn has taken, each with how many of its messages
   * came before: one taken at a tool boundary mid-turn is answered only by
   * what the agent wrote after it.
   */
  handoffs: Map<string, number>;
}

/** What a call's `Call moved to …` line calls the device it moved to (the shared surface names). */
export function deviceWord(surfaceKind: string | null): string {
  return theSurface(surfaceKind);
}

export function createChatVoice(deps: {
  /** The user's relay instructions (Settings → Voice calls), read for each push. */
  relayInstructions: () => VoiceRelayInstructions;
  daemon: ChatVoiceHost;
  /** Where the reply to a spoken turn is read from as the chat's turn runs. */
  replies: Pick<VoiceReplyBridge, 'awaitReply' | 'abandon'>;
  /** The open sessions on a chat; empty before the audio server is up. */
  sessionsOnChat: (chatId: string) => VoiceSessionLike[];
  /** True while a device has a direct call open on the chat: it reads the chat's replies aloud. */
  isDirectCall: (chatId: string) => boolean;
  /** The ids of the app calls open on a chat. */
  openCallIdsOn: (chatId: string) => string[];
  /**
   * Whether call `callId`'s record is still open (not ended). A call's line waits
   * for it to end; absent, every part is written as its own line.
   */
  callOpen?: (callId: string) => boolean;
  /**
   * Whether call `callId` was reloaded from a previous run of the host: its
   * `Call started` was written then, so it is not written again when it reopens.
   */
  callFromPreviousRun?: (callId: string) => boolean;
  /** One open session by id; undefined once it has closed. */
  sessionById?: (sessionId: string) => VoiceSessionLike | undefined;
  /** How many of a chat's last messages a call starts with (`voiceStartMessages`), read at each call start. */
  startMessages: () => number;
  /** Finding, reading and naming the account's chats: find chats, chat status and switch chat. */
  lookup: ChatLookup;
  /** Deliver a message as `patch_send_to` does; resolves once the chat has it. */
  deliver: (req: {
    callerChatId: string;
    chatId: string;
    message: string;
    localId: string;
  }) => Promise<{ held?: { hostName: string } }>;
  /** The chat's reply to the message delivered as `localId`, read by the server from its record. */
  awaitReply: (req: { callerChatId: string; chatId: string; localId: string }) => Promise<string>;
  /** True when `chatId` lives on this host. */
  isLocal?: (chatId: string) => boolean;
  /** Hang an open call up as the agent ending it: ended sound, bar cleared, no redial. */
  endCall?: (sessionId: string) => void;
  /** Aim an open call's session at another chat. */
  retargetCall?: (sessionId: string, chatId: string) => void;
  /** Asks a person before a sensitive action of the call's own voice. */
  gate?: Pick<ApprovalGate, 'withApproval' | 'run'>;
  /** Whether what the chat starts is restricted; so are its calls' hand-offs, and the note of a switch from it. */
  isRestricted: (chatId: string) => boolean;
  /** The direct call open on a chat, by its call id: it has no session on this host. */
  directCallOn?: (chatId: string) => string | undefined;
  /** End the app calls open on a chat, saying `goodbye` first; false when there were none. */
  endOpenCall?: (chatId: string, goodbye?: string) => Promise<boolean>;
  /** End a direct call's record; the device holding its line hangs up. */
  endDirectCall?: (callId: string) => void;
  /**
   * Ask the server to move the call on `fromChatId` to another chat, on whichever host that is; no
   * `callId` when no call is open there. Rejects with why it cannot move.
   */
  switchCall?: (
    req: {
      fromChatId: string;
      targetChatId: string;
      message?: string;
      sourceChatId: string;
      spoken?: true;
    },
    asking: Asking,
  ) => Promise<{ callId?: string }>;
  /** The call an open session carries; undefined for a voice device's, which has no record. */
  callOfSession?: (sessionId: string) => string | undefined;
  /** Why a voice agent call could not open on this host now, or null. */
  callRefusal?: () => string | null;
  /** The call records this host keeps. */
  records?: Pick<CallRegistry, 'get' | 'take' | 'release'>;
  ledger: VoiceLedger;
  logger: Logger;
  /** A call was costed: the host's totals changed. */
  onCosted: () => void;
  /** What ElevenLabs charged for a conversation; absent when the host has no ElevenLabs key. */
  lookupRealCharge?: (conversationId: string) => Promise<RealCharge>;
  now?: () => number;
}): ChatVoice {
  const { daemon, logger } = deps;
  const now = deps.now ?? Date.now;
  // Hand-offs made so far, per call session; read and cleared when the call is costed.
  const handoffCounts = new Map<string, number>();
  /**
   * Answers each call is still owed, by session: its hand-offs and its messages to
   * other chats that have not answered. Read at hang-up for the end line; an
   * answer that lands later reaches the user (see {@link reachUser}).
   */
  const owedBySession = new Map<string, number>();
  const owe = (sessionId: string): void => {
    owedBySession.set(sessionId, (owedBySession.get(sessionId) ?? 0) + 1);
  };
  const settleOwed = (sessionId: string): void => {
    const left = (owedBySession.get(sessionId) ?? 0) - 1;
    if (left > 0) owedBySession.set(sessionId, left);
    else owedBySession.delete(sessionId);
  };
  /**
   * spec/07 § Answers after hang-up — an answer a call was owed lands after it
   * ended. It is said on the voice device the call was on, else the server
   * speaks or notifies by the account's reach setting. Never left only in the chat.
   */
  const reachUser = (chatId: string, source: VoiceTurnSource, text: string): void => {
    try {
      daemon.voice.deliverResult({
        chatId,
        message: text.trim(),
        ...(source.kind === 'voice-device' ? { deviceId: source.deviceId } : {}),
      });
    } catch (err) {
      logger.error(
        { chatId, err: (err as Error).message },
        'voice: an answer after hang-up could not reach the user',
      );
    }
  };
  /** Every hand-off of every open call, by the localId its turn carries. */
  const handoffs = new Map<string, Handoff>();
  const chats = new Map<string, ChatNow>();
  const chatNow = (chatId: string): ChatNow => {
    let c = chats.get(chatId);
    if (!c) chats.set(chatId, (c = { handoffs: new Map(), replySeqs: [] }));
    return c;
  };
  /** A quiet line in the calling chat; a chat that cannot take it is logged, not fatal. */
  const note = (chatId: string, line: string, opts?: { owed?: boolean }): void => {
    try {
      daemon.voice.recordCallNote(chatId, line, opts);
    } catch (err) {
      logger.error({ chatId, err: (err as Error).message }, 'voice: could not write a call note');
    }
  };
  /** The chat each open call started on: a hand-off made after a switch says where from. */
  const callChats = new Map<string, string>();
  /** Record a hand-off's new state in the chat, where its row shows it. */
  const publish = (h: Handoff, next: VoiceHandoffRecord): void => {
    h.record = next;
    try {
      daemon.voice.recordHandoff(next);
    } catch (err) {
      logger.error(
        { chatId: next.chatId, handoffId: next.handoffId, err: (err as Error).message },
        `voice: could not record the hand-off as ${next.state}`,
      );
    }
  };
  // Set while a call writes its own exchange into the chat, so that write is
  // not taken for the chat's agent speaking.
  let writing = false;
  const asVoice = (fn: () => void): void => {
    writing = true;
    try {
      fn();
    } finally {
      writing = false;
    }
  };

  /** The chat's name for a label; its id when it has none. */
  const chatLabel = (chatId: string): string => {
    try {
      return daemon.voice.startFacts(chatId, 0).name ?? chatId;
    } catch {
      return chatId;
    }
  };
  /** Which chat a push is about, when the call has moved away from it. */
  const chatFact = (session: VoiceSessionLike, chatId: string): string[] =>
    session.getCurrentChatId() === chatId ? [] : [`Chat: ${chatLabel(chatId)}`];

  /** Settle a hand-off; true when its answer or failure went into its call to be said. */
  const settleHandoff = (
    h: Handoff,
    outcome: { answer: string; seqs: number[] } | { error: string },
  ): boolean => {
    const r = h.record;
    if (r.state === 'answered' || r.state === 'failed') return false;
    settleOwed(h.sessionId);
    const session = deps.sessionById?.(h.sessionId);
    const where = session ? chatFact(session, r.chatId) : [];
    const answer = 'answer' in outcome ? outcome.answer.trim() : '';
    publish(
      h,
      'answer' in outcome
        ? { ...r, state: 'answered', endedAt: now(), answer, answerSeqs: outcome.seqs }
        : { ...r, state: 'failed', endedAt: now(), error: outcome.error },
    );
    if (!session) {
      logger.info(
        { sessionId: h.sessionId, chatId: r.chatId, state: h.record.state },
        'voice: the call ended before its hand-off was answered; reaching the user with it',
      );
      handoffs.delete(r.handoffId);
      reachUser(
        r.chatId,
        h.source,
        'answer' in outcome ? answer : `"${r.request}" failed: ${outcome.error}`,
      );
      return false;
    }
    const relay = deps.relayInstructions();
    const push =
      'answer' in outcome
        ? relayPush(
            relay.handoffAnswer,
            [
              `Request: ${r.request}`,
              `Sent: ${spokenTime(r.sentAt, now(), accountTimeZone())}`,
              `Answered: ${spokenTime(now(), now(), accountTimeZone())}`,
              ...where,
            ],
            answer,
          )
        : relayPush(
            relay.failure,
            [
              `Request: ${r.request}`,
              `Sent: ${spokenTime(r.sentAt, now(), accountTimeZone())}`,
              `Failed: ${spokenTime(now(), now(), accountTimeZone())}`,
              ...where,
            ],
            `It failed: ${outcome.error}`,
          );
    logger.info(
      { sessionId: h.sessionId, chatId: r.chatId, state: h.record.state },
      'voice: hand-off settled, pushing it into the call',
    );
    return session.pushMessage(push, {
      handoffSettled: true,
      afterHangup: 'answer' in outcome ? answer : `"${r.request}" failed: ${outcome.error}`,
    });
  };

  /** Chats whose last turn was said to the user in a call (see `turnSpokenInCall`). */
  const spokenTurns = new Set<string>();

  /** A turn on `chatId` ended: settle the hand-offs it carried, or push its reply to the calls on it. */
  const turnEnded = (chatId: string, failed: string | null): void => {
    spokenTurns.delete(chatId);
    if (relayTurnEnd(chatId, failed)) spokenTurns.add(chatId);
  };

  /** Settle or push what the ended turn says; true when a call says it to the user. */
  const relayTurnEnd = (chatId: string, failed: string | null): boolean => {
    const c = chatNow(chatId);
    const reply = c.lastReply;
    const seqs = c.replySeqs;
    const carried = [...c.handoffs].flatMap(([id, from]) => {
      const h = handoffs.get(id);
      return h ? [{ h, seqs: seqs.slice(from) }] : [];
    });
    c.turnStartedAt = undefined;
    c.step = undefined;
    c.lastReply = undefined;
    c.replySeqs = [];
    c.handoffs.clear();
    // A direct call reads every reply on its chat as it streams (spec/07 § Direct calls).
    const readByDirectCall = failed === null && reply !== undefined && deps.isDirectCall(chatId);
    if (carried.length > 0) {
      let said = readByDirectCall;
      for (const { h, seqs: answerSeqs } of carried) {
        const pushed = settleHandoff(
          h,
          failed !== null
            ? { error: failed }
            : { answer: reply ?? 'It finished without writing a reply.', seqs: answerSeqs },
        );
        said = pushed || said;
      }
      return said;
    }
    // Not in answer to a hand-off (a typed message, a job, another surface): a
    // reply that ends a turn is pushed to every call on the chat. A Manager
    // call's chat is the Manager's own; its agent's results stay in the chat
    // (spec/07 § A call to the Manager).
    if (failed !== null || reply === undefined || chatId === MANAGER_CHAT_ID) {
      return readByDirectCall;
    }
    let said = readByDirectCall;
    for (const session of deps.sessionsOnChat(chatId)) {
      const pushed = session.pushMessage(
        relayPush(
          deps.relayInstructions().unprompted,
          [`Replied: ${spokenTime(now(), now(), accountTimeZone())}`],
          reply.trim(),
        ),
        // Its notification is held back for the call, so a call that ends first still reaches the user.
        { afterHangup: reply.trim() },
      );
      said = pushed || said;
    }
    return said;
  };

  async function startContext(chatId: string): Promise<string> {
    const facts = daemon.voice.startFacts(chatId, deps.startMessages());
    // Every open chat, from the server's registry: a call that cannot read it fails loudly.
    const roster = await deps.lookup.openChatsRoster(chatId);
    logger.info({ chatId, messages: facts.recent.length }, 'voice: start context');
    return `${startContextText(facts, now())}\n\n${roster}`;
  }

  function chatNowLines(chatId: string): string[] {
    const t = now();
    const activity = daemon.stateEvent.activity(chatId);
    const c = chats.get(chatId);
    const lines: string[] = [];
    if (activity === null) {
      lines.push(
        `The chat's agent: unknown (the chat "${chatLabel(chatId)}" is not on this computer).`,
      );
      return lines;
    }
    if (activity === 'idle' || activity === 'errored') {
      lines.push(
        activity === 'errored'
          ? "The chat's agent now: idle; its last turn stopped on an error."
          : "The chat's agent now: idle.",
      );
    } else {
      const since = c?.turnStartedAt !== undefined ? ` for ${ageWords(t - c.turnStartedAt)}` : '';
      lines.push(
        activity === 'awaiting-permission'
          ? `The chat's agent now: working${since}, stopped waiting for the user to approve or answer something.`
          : `The chat's agent now: working${since}.`,
      );
      if (c?.step) lines.push(`Current step: ${c.step.label}, for ${ageWords(t - c.step.since)}.`);
    }
    const last = daemon.voice.lastAgentMessage(chatId);
    lines.push(
      last === null
        ? 'It has not written a message yet.'
        : `Its last message (${spokenTime(last.at, t, accountTimeZone())}): ${last.text.trim()}`,
    );
    return lines;
  }

  /**
   * A voice agent's hand-off: written into the chat now, in order with what was
   * said around it, and delivered under that line when the chat's agent gets to
   * it; nothing interrupts what the agent is doing. `done` rejects when the
   * request could not be given to the agent.
   */
  const sendHandoff = (req: {
    chatId: string;
    message: string;
    source: VoiceTurnSource;
  }): { localId: string; rowSeq: number; done: Promise<void> } => {
    const voicePrefix = voiceTag(req.source, true);
    const localId = voiceLocalId(req.source);
    const drawn = daemon.voice.recordMessage({
      chatId: req.chatId,
      role: 'user',
      content: `${voicePrefix}${req.message}`,
      owed: false,
    });
    const done = daemon.intake.sendInput({
      chatId: req.chatId,
      message: req.message,
      localId,
      voicePrefix,
      fromUser: true,
      // The voice wrote it, and may have it from what the chat read.
      restricted: deps.isRestricted(req.chatId),
      deliverDrawn: drawn,
    });
    return { localId, rowSeq: drawn, done };
  };

  const link: VoiceAgentLink = {
    startContext,
    relayInstructions: deps.relayInstructions,

    waitingApprovals: (chatId) => {
      const folder = deps.daemon.chatState.get(chatId)?.folder;
      return deps.daemon.permissions.approvalsFor(chatId).map((ev) => approvalInWords(ev, folder));
    },

    answerApproval(requestId, approve) {
      deps.daemon.permissions.respond({ requestId, decision: approve ? 'approve' : 'deny' });
    },

    passToAgent({ sessionId, chatId, request, source }) {
      const { localId, rowSeq, done } = sendHandoff({ chatId, message: request, source });
      // Made by a call that moved here from another chat: the row says where from.
      const callChat = callChats.get(sessionId);
      const record: VoiceHandoffRecord = {
        chatId,
        handoffId: localId,
        rowSeq,
        request,
        state: 'waiting',
        sentAt: now(),
        ...(callChat !== undefined && callChat !== chatId
          ? { from: `the call from "${chatLabel(callChat)}"` }
          : {}),
      };
      const h: Handoff = { sessionId, record, source };
      handoffs.set(localId, h);
      owe(sessionId);
      publish(h, record);
      handoffCounts.set(sessionId, (handoffCounts.get(sessionId) ?? 0) + 1);
      // `done` resolves as soon as the message is queued behind a running turn, so
      // only its failure says anything: the request never reached the agent.
      done.catch((err: Error) => {
        logger.error({ sessionId, chatId, err: err.message }, 'voice: hand-off failed');
        settleHandoff(h, { error: err.message });
      });
    },

    checkStatus(sessionId, chatId, include) {
      const t = now();
      const mine = [...handoffs.values()].filter((h) => h.sessionId === sessionId);
      const lines: string[] = [];
      if (mine.length === 0) {
        lines.push('Nothing has been passed to the agent on this call.');
      } else {
        lines.push('Requests passed to the agent on this call, oldest first:');
        for (const { record: r } of mine) {
          const where = r.chatId === chatId ? '' : ` (in the chat "${chatLabel(r.chatId)}")`;
          const state =
            r.state === 'waiting'
              ? 'waiting: the agent has not taken it yet; it is finishing what it was doing'
              : r.state === 'working'
                ? `being worked on for ${ageWords(t - (r.startedAt ?? r.sentAt))}`
                : r.state === 'answered'
                  ? `answered (${spokenTime(r.endedAt ?? t, t, accountTimeZone())}); the answer was given to you`
                  : `failed (${spokenTime(r.endedAt ?? t, t, accountTimeZone())}): ${r.error ?? 'no reason given'}`;
          lines.push(
            `- "${r.request}"${where}: ${state}; sent ${spokenTime(r.sentAt, t, accountTimeZone())}.`,
          );
        }
      }
      if (include.chat) lines.push(...chatNowLines(chatId));
      return lines.join('\n');
    },

    lookBack(chatId, query) {
      return daemon.voice.search(chatId, query);
    },

    recordToolCall(chatId, req) {
      const callId = `voice-tool-${randomUUID()}`;
      const tool = `mcp__${req.server}__${req.tool}`;
      daemon.voice.recordToolCall({
        chatId,
        callId,
        tool,
        args: req.args,
        startedAt: Date.now(),
      });
      return (outcome) => daemon.voice.recordToolResult({ chatId, callId, tool, ...outcome });
    },
    findChats(chatId, query, scope) {
      return deps.lookup.findChats(query, chatId, scope);
    },
    listOpenChats(chatId, offset, filter) {
      return deps.lookup.listOpenChats(chatId, offset, undefined, filter);
    },

    async sendToChat({ sessionId, chatId, chat, message }): Promise<SendToChatOutcome> {
      let target: ChatEntry;
      try {
        target = await deps.lookup.resolve(chat, chatId);
      } catch (err) {
        if (err instanceof ChatLookupError) return { ok: false, message: err.message };
        throw err;
      }
      const name = displayName(target);
      if (message.trim() === '') return { ok: false, message: 'Say what to tell the chat.' };
      if (target.chatId === chatId) {
        return {
          ok: false,
          message: `"${name}" is this call's own chat: pass it to the chat's agent instead.`,
        };
      }
      // A chat takes a message at any time: mid-turn it queues behind the turn
      // (the same path as a message typed into a busy chat) and runs in order.
      const activity = daemon.stateEvent.activity(target.chatId);
      const queued = activity !== null && activity !== 'idle' && activity !== 'errored';
      const localId = `voice-send-${now()}-${randomUUID().slice(0, 8)}`;
      const delivery = await deps.deliver({
        callerChatId: chatId,
        chatId: target.chatId,
        message,
        localId,
      });
      if (delivery.held) {
        return { ok: true, name, queued: false, offline: true };
      }
      owe(sessionId);
      // Read from the server's record by the message's own id, so it is this
      // message's reply even when the chat was busy and took it later.
      const reply = deps
        .awaitReply({ callerChatId: chatId, chatId: target.chatId, localId })
        .then(
          (text) => {
            const said = text.trim() === '' ? '(no reply text)' : text.trim();
            note(chatId, formatCallReply(target.chatId, name, { text: said }));
            return text;
          },
          (err: Error) => {
            note(chatId, formatCallReply(target.chatId, name, { error: err.message }));
            throw err;
          },
        )
        .finally(() => settleOwed(sessionId));
      return { ok: true, name, queued, reply };
    },

    chatStatus(chatId, chat) {
      return deps.lookup.chatStatus(chat, chatId);
    },

    afterHangup({ chatId, source, text }) {
      reachUser(chatId, source, text);
    },

    endCall(sessionId) {
      if (!deps.endCall) throw new Error('this host cannot hang a call up');
      logger.info({ sessionId }, 'voice: the voice agent ended the call');
      deps.endCall(sessionId);
    },

    async switchChat(sessionId, fromChatId, chat, message): Promise<SwitchOutcome> {
      const callId = deps.callOfSession?.(sessionId);
      if (callId === undefined) {
        return switchDevice(sessionId, fromChatId, chat, message).catch(refusedSwitch);
      }
      if (!deps.gate) throw new Error('this host cannot move a call to another chat');
      voiceAsked.set(callId, '');
      try {
        const moved = await deps.gate.withApproval(fromChatId, (asking) =>
          askToMove(null, fromChatId, chat, message, asking),
        );
        if (!moved.open) return { ok: false, message: 'The call is over.' };
        if (!moved.outcome.ok) return moved.outcome;
        // Empty when the call left this host: the voice there starts from its own chat's context.
        return { ...moved.outcome, context: voiceAsked.get(callId) ?? '' };
      } catch (err) {
        return refusedSwitch(err);
      } finally {
        voiceAsked.delete(callId);
      }
    },
  };

  /** A switch the person or the server refused, in words for the voice to say. */
  function refusedSwitch(err: unknown): SwitchOutcome {
    if (err instanceof Refusal) return { ok: false, message: err.message };
    throw err;
  }

  /** Calls whose own voice asked to move, with the arriving chat's context: its tool's answer carries it, so it is not pushed too. */
  const voiceAsked = new Map<string, string>();

  /**
   * Move the call on `fromChatId` to the chat a name or id fits (spec/07 § Switching a call's chat).
   * The server finds both hosts and moves it; this host may be neither.
   */
  async function askToMove(
    /** The chat whose agent asked, or null for the user's spoken request on the call. */
    agentChatId: string | null,
    fromChatId: string,
    chat: string,
    message: string | undefined,
    asking: Asking,
  ): Promise<MoveCallOutcome> {
    if (!deps.switchCall) throw new Error('this host cannot move a call to another chat');
    try {
      const target = await deps.lookup.resolve(chat, fromChatId);
      const said = message?.trim();
      const { callId } = await deps.switchCall(
        {
          fromChatId,
          targetChatId: target.chatId,
          sourceChatId: agentChatId ?? fromChatId,
          ...(agentChatId === null ? { spoken: true as const } : {}),
          ...(said !== undefined && said !== '' ? { message: said } : {}),
        },
        asking,
      );
      if (callId === undefined) return { open: false };
      const name = target.name?.trim() || target.chatId;
      return { open: true, outcome: { ok: true, chatId: target.chatId, name } };
    } catch (err) {
      if (err instanceof ChatLookupError || err instanceof RemoteRelayError) {
        return { open: true, outcome: { ok: false, message: err.message } };
      }
      throw err;
    }
  }

  /** A voice device's session has no call record, and its line runs to this host: it moves only between chats here. */
  async function switchDevice(
    sessionId: string,
    fromChatId: string,
    chat: string,
    message: string | undefined,
  ): Promise<SwitchOutcome> {
    if (!deps.isLocal || !deps.retargetCall || !deps.gate) {
      throw new Error('this host cannot move a call to another chat');
    }
    let target: ChatEntry;
    try {
      target = await deps.lookup.resolve(chat, fromChatId);
    } catch (err) {
      if (err instanceof ChatLookupError) return { ok: false, message: err.message };
      throw err;
    }
    const name = target.name?.trim() || target.chatId;
    if (target.chatId === fromChatId) {
      return { ok: false, message: `The call is already on "${name}".` };
    }
    if (!deps.isLocal(target.chatId)) {
      return {
        ok: false,
        message: `"${name}" is on another computer, and a voice device's call can only move between chats on its own.`,
      };
    }
    const { retargetCall, isRestricted } = deps;
    const restricted = isRestricted(fromChatId);
    // The user may move their call anywhere by asking. A restricted chat's voice may be saying what that chat read.
    return deps.gate.run(fromChatId, {
      uses: restricted
        ? [
            {
              action: 'chat.call',
              subject: {
                fromChat: fromChatId,
                toChat: target.chatId,
                ...(message !== undefined ? { text: message } : {}),
              },
            },
          ]
        : [],
      value: { sessionId, fromChatId, toChatId: target.chatId, message },
      run: async (): Promise<SwitchOutcome> => {
        const context = await startContext(target.chatId);
        retargetCall(sessionId, target.chatId);
        note(fromChatId, `Call switched to ${name}`);
        recordArrival(
          target.chatId,
          { chatId: fromChatId, name: chatLabel(fromChatId) },
          message,
          restricted,
        );
        return { ok: true, chatId: target.chatId, name, context };
      },
    });
  }

  /**
   * Tell the arriving chat the call moved to it. Its agent is woken only by a note, with where the
   * call came from; without one it is just owed the line, which rides with its next turn. A model
   * wrote the note, so it is delivered as another agent's message, never as the user's.
   */
  function recordArrival(
    chatId: string,
    from: { chatId: string; name: string },
    message: string | undefined,
    restricted: boolean,
  ): void {
    const arrived = `Call switched from ${from.name}`;
    const said = message?.trim();
    if (said === undefined || said === '') {
      note(chatId, arrived, { owed: true });
      return;
    }
    note(chatId, arrived);
    daemon.intake
      .sendInput({
        chatId,
        message: `[call] The user's call switched here from "${from.name}", with this note: ${said}`,
        localId: randomUUID(),
        origin: 'machine',
        fromAgent: true,
        source: { kind: 'chat', chatId: from.chatId, title: from.name },
        from: { chatId: from.chatId, title: from.name },
        restricted,
      })
      .catch((err: Error) =>
        logger.error(
          { chatId, err: err.message },
          'voice: the chat the call switched to could not be told',
        ),
      );
  }

  /** Takes still being prepared; a release while one is means the server has given up on it. */
  const takesUnderway = new Map<string, { givenUp: boolean }>();

  /** The server moves a call to a chat here, from this host or another: run it, or throw why not. */
  async function takeCall(req: CallTakeEvent): Promise<CallRecord> {
    const { records } = deps;
    if (!records || !deps.isLocal) throw new Error('this host cannot take a call');
    const { chatId, record, holder } = req;
    const { callId } = record;
    if (!deps.isLocal(chatId)) throw new Error(`The chat "${req.toName}" is not here any more.`);
    // Read first: a chat that cannot be read is not moved to.
    const underway = { givenUp: false };
    takesUnderway.set(callId, underway);
    const context = await startContext(chatId).finally(() => {
      if (takesUnderway.get(callId) === underway) takesUnderway.delete(callId);
    });
    if (underway.givenUp)
      throw new Error('the server stopped waiting for this host to take the call');
    const here = records.get(callId);
    if (record.kind === 'agent' && here === undefined && record.state !== 'paused') {
      const refusal = deps.callRefusal?.() ?? null;
      if (refusal !== null) throw new Error(refusal);
    }
    const sessionId = here?.sessionId ?? null;
    const taken = records.take(record, chatId, holder);
    if (here === undefined) {
      // It was said to have started in the chat it began on, and this part of it is a new one here.
      callsAnnounced.add(callId);
      const written = linesWritten.indexOf(callId);
      if (written !== -1) linesWritten.splice(written, 1);
    } else if (taken.sessionId !== null && taken.sessionId === sessionId) {
      deps.retargetCall?.(sessionId, chatId);
      if (voiceAsked.has(callId)) voiceAsked.set(callId, context);
      else deps.sessionById?.(sessionId)?.pushMessage(switchedMessage(req.toName, context));
    }
    if (record.chatId !== chatId) {
      if (here !== undefined) note(record.chatId, `Call switched to ${req.toName}`);
      recordArrival(
        chatId,
        { chatId: record.chatId, name: req.fromName },
        req.message,
        req.restricted === true,
      );
    }
    logger.info(
      { callId, from: record.chatId, to: chatId, fromThisHost: here !== undefined },
      'voice: the call moved to a chat here',
    );
    return taken;
  }

  /**
   * Cost a call and leave its one line in the chat. Only the voice engine is
   * costed: the agent turns a hand-off runs are the chat's own and are not a
   * call's expense, so there is nothing to wait for and the line lands at hang-up.
   */
  async function cost(info: Parameters<ChatVoice['callEnded']>[0], owed: number): Promise<void> {
    const { init, chatId, startedAt, endedAt, engine } = info;
    // A voice agent that never opened was never a call: no conversation, nothing
    // billed. A "Call 0:12 … cost unavailable" line would read as a live call.
    if (
      engine.backend === 'elevenlabs' &&
      engine.conversationIds === undefined &&
      engine.agentSeconds === 0
    ) {
      logger.warn(
        { sessionId: init.sessionId },
        'voice: the ElevenLabs agent never opened, no call line written',
      );
      handoffCounts.delete(init.sessionId);
      // One session of a call that ran in others: those parts are the call's line.
      if (info.callId !== undefined && callParts.has(info.callId)) {
        if (deps.callOpen?.(info.callId) === false) flushCall(info.callId);
        return;
      }
      note(chatId, 'Call ended · it never connected');
      return;
    }
    const costing = costCall({
      sessionId: init.sessionId,
      chatId,
      surfaceKind: init.surfaceKind,
      startedAt,
      endedAt,
      engine,
      handoffs: handoffCounts.get(init.sessionId) ?? 0,
    });
    handoffCounts.delete(init.sessionId);
    if (engine.backend === 'elevenlabs') {
      if (engine.conversationIds === undefined || !deps.lookupRealCharge) {
        const error = 'no conversation id or ElevenLabs key to look the charge up with';
        logger.error({ sessionId: init.sessionId }, `voice: ${error}`);
        costing.real = { error };
      } else {
        try {
          costing.real = mergeRealCharges(
            await Promise.all(engine.conversationIds.map((id) => deps.lookupRealCharge!(id))),
          );
        } catch (err) {
          logger.error(
            { sessionId: init.sessionId, err: (err as Error).message },
            'voice: could not get the real call charge from ElevenLabs',
          );
          costing.real = { error: (err as Error).message };
        }
      }
    }
    settle(costing, owed, info.callId);
  }

  /** The parts of each call still open, by call record: its line waits for the call to end. */
  const callParts = new Map<string, { parts: CallCosting[]; owed: number }>();
  /** How many times each direct call has changed device: each device that held it reports a part. */
  const directMoves = new Map<string, number>();
  /** Calls whose line is written, so a late part is reported rather than given a second line. */
  const linesWritten: string[] = [];
  /** Direct calls' reports already costed, by call and start: a device that lost the answer sends the same one again. */
  const reported: string[] = [];
  /** Calls whose `Call started` line is written. */
  const callsAnnounced = new Set<string>();

  /** Keep a costed part on the ledger; the call's line waits for its last part. */
  function settle(costing: CallCosting, owed = 0, callId?: string): void {
    deps.ledger.record(costing);
    logger.info({ costing, callId }, 'voice: call costed');
    deps.onCosted();
    if (callId === undefined || deps.callOpen === undefined) {
      writeCallLine(costing.chatId, [costing], owed);
      return;
    }
    if (linesWritten.includes(callId)) {
      logger.error(
        { callId, sessionId: costing.sessionId, surfaceKind: costing.surfaceKind },
        'voice: a part of a call arrived after its line was written; it is on the ledger, the line is not written again',
      );
      return;
    }
    const entry = callParts.get(callId) ?? { parts: [], owed: 0 };
    entry.parts.push(costing);
    entry.owed += owed;
    callParts.set(callId, entry);
    if (!deps.callOpen(callId)) flushCall(callId);
  }

  /** The call has ended and its last part is in: its one line. */
  function flushCall(callId: string): void {
    directMoves.delete(callId);
    const entry = callParts.get(callId);
    if (entry === undefined) return;
    callParts.delete(callId);
    callsAnnounced.delete(callId);
    linesWritten.push(callId);
    if (linesWritten.length > 100) linesWritten.shift();
    const last = entry.parts[entry.parts.length - 1]!;
    writeCallLine(last.chatId, entry.parts, entry.owed);
  }

  function writeCallLine(chatId: string, parts: CallCosting[], owed: number): void {
    try {
      daemon.voice.recordCallNote(chatId, callSummaryLine(mergeCallCostings(parts), owed));
    } catch (err) {
      logger.error(
        { chatId, err: (err as Error).message },
        'voice: could not write the call summary into the chat',
      );
    }
  }

  /** `Call started`, once per call. */
  function announceCall(chatId: string, callId: string | undefined): void {
    if (callId !== undefined) {
      if (callsAnnounced.has(callId)) return;
      callsAnnounced.add(callId);
      if (deps.callFromPreviousRun?.(callId)) return;
    }
    note(chatId, 'Call started');
  }

  return {
    link,

    async endCall(chatId, goodbye): Promise<boolean> {
      const sessions = deps.openCallIdsOn(chatId);
      const directCallId = deps.directCallOn?.(chatId);
      logger.info(
        { chatId, sessions, directCallId },
        'voice: end call requested, checked the app calls and the direct call open on the chat',
      );
      if (sessions.length > 0) return (await deps.endOpenCall?.(chatId, goodbye)) ?? false;
      if (directCallId === undefined || !deps.endDirectCall) return false;
      // The direct call's voice is on its device, which hangs up when the record ends: a goodbye cannot be spoken.
      if (goodbye !== undefined && goodbye.trim() !== '') {
        logger.info(
          { chatId, callId: directCallId },
          'voice: a direct call ends without its goodbye',
        );
      }
      deps.endDirectCall(directCallId);
      return true;
    },

    chatNamed: async (fromChatId, chat) => (await deps.lookup.resolve(chat, fromChatId)).chatId,

    moveCall: askToMove,

    takeCall,

    releaseCall(callId, toName, abandoned = false) {
      const underway = takesUnderway.get(callId);
      if (underway !== undefined) underway.givenUp = true;
      const record = deps.records?.get(callId);
      if (record === undefined) return;
      if (abandoned) note(record.chatId, 'Call did not switch here', { owed: true });
      else note(record.chatId, `Call switched to ${toName}`);
      deps.records?.release(callId);
      // What it used here is this chat's to show; an open session's own part comes as it closes.
      if (record.sessionId === null) flushCall(callId);
      callsAnnounced.delete(callId);
      logger.info({ callId, from: record.chatId }, 'voice: the call moved to another host');
    },

    callArrived({ sessionId, chatId }) {
      deps
        .sessionById?.(sessionId)
        ?.pushMessage(
          switchedMessage(
            chatLabel(chatId),
            'You were given this chat as it stands when this session began.',
          ),
        );
    },

    async submitUserTurn({ chatId, message, source, onReplyText }) {
      // Tagged by ingress: a device names the room the agent is hearing, an app
      // surface names its kind. The audio WSS streams the reply's TTS back to
      // the originating session.
      const voicePrefix = voiceTag(source, false);
      // Unique per turn: the reply bridge recognises this turn's own message by it.
      const localId = voiceLocalId(source);
      // Registered BEFORE the input is sent, so the bridge sees this turn's very
      // first message and every delta after it. Armed by that message only: the
      // chat may be running another turn, with this one queued behind it.
      const replyPromise = deps.replies.awaitReply(chatId, onReplyText, localId);
      // A newer turn can supersede (reject) it before the await below attaches a
      // handler; unobserved, Node would exit the daemon. The `await` still sees it.
      replyPromise.catch(() => {});
      // `sendInput` awaits the whole turn. If it THROWS the turn never ran: fail
      // the waiter loudly rather than leave the session waiting forever.
      try {
        await daemon.intake.sendInput({ chatId, message, localId, voicePrefix, fromUser: true });
      } catch (err) {
        deps.replies.abandon(chatId, err as Error);
        throw err;
      }
      return (await replyPromise).text;
    },

    handoffStarted({ chatId, handoffId }) {
      const h = handoffs.get(handoffId);
      if (!h || h.record.state !== 'waiting') return;
      publish(h, { ...h.record, state: 'working', startedAt: now() });
      const c = chatNow(chatId);
      c.handoffs.set(handoffId, c.replySeqs.length);
    },

    makeTimeline(init, speaker) {
      callChats.set(init.sessionId, init.chatId);
      const from =
        init.surfaceKind === 'device' ? `device:${init.deviceId ?? 'unknown'}` : init.surfaceKind;
      // A timeline write runs inside a provider socket's message handler, so a
      // failure is logged loudly here rather than thrown into the socket.
      const guard = (what: string, chatId: string, fn: () => void): void => {
        try {
          fn();
        } catch (err) {
          logger.error(
            { sessionId: init.sessionId, chatId, err: (err as Error).message },
            `voice: could not write ${what} into the chat`,
          );
        }
      };
      return {
        beginTurn(chatId, role) {
          // A turn is one message at its seq from its first words: the first
          // text writes it, every later text updates that same message. Updates
          // are spaced out so a provider streaming word by word does not write
          // a log line per word; `finish` writes the last one.
          let seq: number | undefined;
          let at = 0;
          let latest = '';
          let latestUnspoken = '';
          let written = '';
          let writtenUnspoken = '';
          let timer: ReturnType<typeof setTimeout> | undefined;
          const write = (): void => {
            timer = undefined;
            const said = latest.trim();
            // The unspoken words carry their own leading space: they follow the said ones.
            const unspoken = latestUnspoken.trimEnd();
            if (said === '' && unspoken.trim() === '') return;
            if (said === written && unspoken === writtenUnspoken) return;
            // Silence and noise transcribe as '' or '…': not something said.
            if (seq === undefined && !/[\p{L}\p{N}]/u.test(said + unspoken)) return;
            written = said;
            writtenUnspoken = unspoken;
            // Tagged, so every surface can mark it as spoken.
            const who = role === 'user' ? speakerTag(speaker?.()) : '';
            const content = `[voice • ${from}${who}] ${said}`;
            const rest =
              unspoken.trim() === ''
                ? {}
                : { unspoken: said === '' ? unspoken.trimStart() : unspoken };
            guard('the spoken words', chatId, () =>
              asVoice(() => {
                if (seq === undefined) {
                  at = now();
                  seq = daemon.voice.recordMessage({
                    chatId,
                    role,
                    content,
                    ...rest,
                    createdAt: at,
                  });
                } else {
                  daemon.voice.updateMessage({
                    chatId,
                    role,
                    seq,
                    content,
                    ...rest,
                    createdAt: at,
                  });
                }
              }),
            );
          };
          return {
            set(text, unspoken = '') {
              latest = text;
              latestUnspoken = unspoken;
              if (seq === undefined) write();
              else timer ??= setTimeout(write, VOICE_TURN_WRITE_MS);
            },
            finish() {
              if (timer) clearTimeout(timer);
              write();
            },
          };
        },
      };
    },

    observe(event) {
      switch (event.type) {
        case 'chat.turn_started': {
          spokenTurns.delete(event.chatId);
          const c = chatNow(event.chatId);
          c.turnStartedAt = event.at;
          c.step = undefined;
          c.lastReply = undefined;
          c.replySeqs = [];
          return;
        }
        case 'chat.permission_request':
        case 'chat.permission_response':
          // A refusal of an answer to a chat this host does not hold names none.
          if (event.chatId === undefined) return;
          for (const session of deps.sessionsOnChat(event.chatId)) session.permissionWaiting();
          return;
        case 'chat.tool_call':
          chatNow(event.chatId).step = { label: event.tool, since: event.startedAt ?? now() };
          return;
        case 'chat.tool_run_summary': {
          // A live summary narrates the step in words ("Looking at the logs").
          const c = chats.get(event.chatId);
          if (event.live === true && event.summary !== null && c?.step) {
            c.step = { label: event.summary, since: c.step.since };
          }
          return;
        }
        case 'chat.tool_result':
          chatNow(event.chatId).step = { label: 'thinking about what it found', since: now() };
          return;
        case 'chat.message':
          // The voice's own words, and the hand-off rows, are not the chat's agent speaking.
          if (writing || event.role !== 'assistant' || event.content.startsWith('[voice')) return;
          chatNow(event.chatId).lastReply = event.content;
          chatNow(event.chatId).replySeqs.push(event.seq);
          return;
        case 'chat.turn_ended':
          turnEnded(
            event.chatId,
            event.outcome === 'failed' || event.outcome === 'interrupted'
              ? (event.error?.message ?? `the turn ended ${event.outcome}`)
              : null,
          );
          return;
        default:
          return;
      }
    },

    turnSpokenInCall(chatId) {
      return spokenTurns.has(chatId);
    },

    directCallEnded(costing, callId) {
      if (callId !== undefined) {
        const report = `${callId}/${costing.surfaceKind}/${costing.startedAt}`;
        if (reported.includes(report)) return;
        reported.push(report);
        if (reported.length > 100) reported.shift();
      }
      settle(costing, 0, callId);
    },

    callStarted(init, callId) {
      announceCall(init.chatId, callId);
    },

    callRecordChanged(prev, next) {
      if (
        next.state !== 'ended' &&
        prev?.surfaceId != null &&
        next.surfaceId !== null &&
        prev.surfaceId !== next.surfaceId
      ) {
        note(next.chatId, `Call moved to ${deviceWord(next.surfaceKind)}`);
        if (next.kind === 'direct') {
          directMoves.set(next.callId, (directMoves.get(next.callId) ?? 0) + 1);
        }
      }
      if (prev?.state === 'paused' && (next.state === 'connecting' || next.state === 'live')) {
        note(next.chatId, 'Call unpaused');
      }
      // An agent call has ended: its line is written once its last session's part is in. That part
      // comes first when the session's end ended the call, and never when no session held it.
      if (next.state === 'ended' && next.kind !== 'direct') {
        const last = prev?.sessionId ?? null;
        const parts = callParts.get(next.callId)?.parts ?? [];
        if (last === null || parts.some((p) => p.sessionId === last)) flushCall(next.callId);
      }
      // A direct call's device reports its part by another road than the hang-up, so the part can be first: the
      // line is written here when every device that held the call has reported, else as the last part arrives.
      if (next.state === 'ended' && next.kind === 'direct') {
        const parts = callParts.get(next.callId)?.parts ?? [];
        if (parts.length > (directMoves.get(next.callId) ?? 0)) flushCall(next.callId);
      }
    },

    providerSessionSwitched({ chatId }) {
      note(chatId, CALL_SWITCHED_LINE);
    },

    directCallStarted({ chatId, callId }) {
      announceCall(chatId, callId);
    },

    callRefused({ chatId, message }) {
      note(chatId, message);
    },

    callEnded(info) {
      if (info.failure !== undefined) note(info.chatId, info.failure);
      // What is still unanswered stays, so its answer finds its row when it lands.
      for (const [id, h] of handoffs) {
        if (
          h.sessionId === info.init.sessionId &&
          (h.record.state === 'answered' || h.record.state === 'failed')
        ) {
          handoffs.delete(id);
        }
      }
      callChats.delete(info.init.sessionId);
      void cost(info, owedBySession.get(info.init.sessionId) ?? 0).catch((err: Error) =>
        logger.error({ err: err.message }, 'voice: costing the call failed'),
      );
    },
  };
}
