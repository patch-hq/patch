import type {
  ChatSender,
  GoalTriggerKind,
  JobSource,
  NativeRef,
  PanelSource,
  TurnOrigin,
} from '@patch/wire';
import type { PatchStart } from '@patch/wire/rows';
import type { ChatStateMap } from '../chatState.js';
import type { TurnPolicy } from './turnRun.js';

/** {@link SendInputOptions.hookTrigger} — mirrors the wire's `ChatMessageEvent.hookTrigger`. */
export interface HookTriggerInfo {
  hooks: Array<{ hookId: string; hookName: string }>;
}

/** {@link SendInputOptions.goalTrigger} — mirrors the wire's `ChatMessageEvent.goalTrigger`. */
export interface GoalTriggerInfo {
  /** Absent on a turn recorded before goals had steps. */
  kind?: GoalTriggerKind;
  reason: string;
}

/** The fork point a forked turn resumes its parent session at (spec/04 § Branching). */
export interface ForkRun {
  throughNativeId: string | null;
  /**
   * The session the fork resumes: the one the kept entry's `nativeRef` names.
   * A provider may give a forked session's messages new ids, so an entry a
   * branch inherited is forked from the session that wrote it. Absent: the
   * branch's own session.
   */
  fromSessionId?: string;
}

/** Everything a turn needs to start: the prompt as the agent will read it, and where it came from. */
export interface TurnRequest {
  chatId: string;
  message: string;
  fork?: ForkRun;
  /** The surface's id for this turn, echoed on the persisted user message. */
  localId?: string;
  /** Who started this turn (spec/09 § Whose turn it was); absent means `user`. */
  origin?: TurnOrigin;
  /** spec/12 § A turn is owed until it settles — the seq of the bubble a host re-send folds back onto. */
  retryOfSeq?: number;
  /** The turn is the one the log holds open, carried on by a runner that survived a restart. */
  resumes?: boolean;
  /** How the agent names this message, when the host chose it: the user message is recorded under it. */
  turnRef?: NativeRef;
  /** The seq of a user message already in the record, delivered rather than drawn again. */
  drawnSeq?: number;
  jobTrigger?: boolean;
  job?: JobSource;
  restricted?: true;
  from?: ChatSender;
  panel?: PanelSource;
  hookTrigger?: HookTriggerInfo;
  goalTrigger?: GoalTriggerInfo;
  started?: PatchStart;
  /** The track it runs on; absent is the chat's main track. */
  track?: { branchId?: string };
  /** What it does to the chat around it; absent is the main track's. */
  policy?: TurnPolicy;
}

/** A message a person wrote: not a wake, a job, a hook or a goal resubmit. */
export function isPersonsMessage(
  req: Pick<TurnRequest, 'origin' | 'jobTrigger' | 'hookTrigger' | 'goalTrigger'>,
): boolean {
  return (
    req.origin !== 'machine' &&
    req.jobTrigger !== true &&
    req.hookTrigger === undefined &&
    req.goalTrigger === undefined
  );
}

/**
 * Whose turn each chat's running turn is, and whether anyone is there to answer
 * a card it raises. `state.turnOrigin` itself stays on the chat state, which is
 * what frames read; this owns the sets that qualify it.
 */
export class TurnOrigins {
  /** Chats whose running turn was fired by a job or hook and has had no person's message since. */
  private readonly unattended = new Set<string>();
  /** Chats whose running turn is the host's goal follow-up (machine origin, but a person's chat). */
  private readonly goal = new Set<string>();
  /** Chats whose current drain had a person's turn in it. */
  private readonly drainHadUserTurn = new Set<string>();

  constructor(private readonly chatState: ChatStateMap) {}

  /** A turn starts: stamp whose it is. */
  begin(chatId: string, req: TurnRequest): void {
    const state = this.chatState.get(chatId);
    if (!state) return;
    state.turnOrigin = req.origin ?? 'user';
    if (state.turnOrigin === 'user') this.drainHadUserTurn.add(chatId);
    this.mark(this.unattended, chatId, !!(req.jobTrigger || req.hookTrigger));
    this.mark(this.goal, chatId, !!req.goalTrigger);
  }

  /** A person's message landed in the running turn: it is theirs now. */
  personSpoke(chatId: string): void {
    this.drainHadUserTurn.add(chatId);
    this.unattended.delete(chatId);
    this.goal.delete(chatId);
  }

  /**
   * Stamp the origin of the DRAIN on the chat before it settles. A drain the
   * user put a turn into is news for the user even if a machine turn ran last.
   */
  settle(chatId: string): void {
    if (!this.drainHadUserTurn.delete(chatId)) return;
    const state = this.chatState.get(chatId);
    if (state) state.turnOrigin = 'user';
  }

  endDrain(chatId: string): void {
    this.drainHadUserTurn.delete(chatId);
  }

  /** Someone is at the other end of the chat who can answer a card: a person's turn, or a goal follow-up in a chat they can see. */
  isAttended(chatId: string): boolean {
    const cs = this.chatState.get(chatId);
    const goalWatched = this.goal.has(chatId) && cs?.hidden !== true;
    return (cs?.turnOrigin !== 'machine' || goalWatched) && !this.unattended.has(chatId);
  }

  private mark(set: Set<string>, chatId: string, on: boolean): void {
    if (on) set.add(chatId);
    else set.delete(chatId);
  }
}
