import { randomUUID } from 'node:crypto';
import {
  OUT_OF_BAND_SEQ,
  providerDescriptor,
  spokenTime,
  type ChatBranchesEvent,
  type ChatErrorEvent,
  type ChatMessageEvent,
  type HarnessId,
  type NativeRef,
  type ProviderCapability,
} from '@patch/wire';
import { accountTimeZone } from '../accountTime.js';
import type { ChatLog } from '../chatLog.js';
import type { HostOptions } from '../hostOptions.js';
import type { SendInputOptions } from '../sendOptions.js';
import type { ForkRun } from './turnRequest.js';
import type { ChatMeta } from '../meta.js';
import { noteBlock } from '../notes.js';
import { ChatNotFoundError } from './errors.js';
import type { ChatHostCore } from './hostCore.js';

type PersistedBranch = NonNullable<ChatMeta['branches']>[number];

interface SendBack {
  fromBranchId: string;
  fromBranchName: string | null;
  summary: string;
  at: number;
}

/** What the host keeps of one side branch while the process lives. */
interface SideBranch {
  running: boolean;
  /** The branch's first message, for naming and the send-back summary. */
  first: string | undefined;
  /** Its last assistant text, for the send-back summary. */
  last: string;
  /** Send-backs owed to the next turn that runs on this branch as a parent. */
  owed: SendBack[];
}

export interface BranchGraphHost extends ChatHostCore {
  readonly chatLog: ChatLog;
  generateTitle(): HostOptions['generateTitle'];
  /** The send-back summariser, when the host has one and the auto job is on. */
  summarizeSendBack(): HostOptions['summarizeBranchSendBack'];
  harnessOf(chatId: string): HarnessId;
  /** True, after saying so to every surface, when the chat's provider lacks the capability. */
  refuseUnlessCapable(chatId: string, capability: ProviderCapability): boolean;
  sendInput(req: SendInputOptions): Promise<unknown>;
  sendToBranch(req: {
    chatId: string;
    branchId: string;
    message: string;
    localId: string;
    fork?: ForkRun;
  }): Promise<void>;
  turnRunning(chatId: string): boolean;
}

/**
 * A chat is a graph of tracks, not a line (spec/04 § Branching). The graph
 * itself lives in `meta.branches`; this module reads and changes it, and owns
 * what the host remembers about side branches while it runs.
 */
export class BranchGraph {
  private readonly side = new Map<string, Map<string, SideBranch>>();

  constructor(private readonly host: BranchGraphHost) {}

  /** The chat's track graph, creating the root branch on first use from the chat's current session. */
  graph(chatId: string): { branches: PersistedBranch[]; activeBranchId: string } {
    const { metaStore } = this.host;
    const meta = metaStore.read(chatId);
    if (!meta) throw new ChatNotFoundError(chatId);
    if (meta.branches && meta.branches.length > 0 && meta.activeBranchId) {
      return { branches: meta.branches, activeBranchId: meta.activeBranchId };
    }
    const sessionId = this.host.chatState.get(chatId)?.sessionId;
    const root: PersistedBranch = {
      branchId: `${chatId}-b0`,
      parentBranchId: null,
      forkFromSeq: null,
      label: 'main',
      createdAt: meta.createdAt,
      ...(sessionId ? { sessionId } : {}),
    };
    metaStore.update(chatId, (m) => ({
      ...m,
      branches: [root],
      activeBranchId: root.branchId,
      updatedAt: this.host.now(),
    }));
    return { branches: [root], activeBranchId: root.branchId };
  }

  /** The graph as the wire event surfaces render the track switcher from. */
  event(chatId: string): ChatBranchesEvent {
    const { branches, activeBranchId } = this.graph(chatId);
    return {
      type: 'chat.branches',
      chatId,
      activeBranchId,
      // The native session behind a track is daemon-internal: surfaces switch by branchId.
      branches: branches.map(({ sessionId: _s, harnessSessions: _h, ...b }) =>
        this.isRunning(chatId, b.branchId) ? { ...b, running: true as const } : b,
      ),
    };
  }

  emit(chatId: string): void {
    this.host.events.emit(this.event(chatId));
  }

  isRunning(chatId: string, branchId: string): boolean {
    return this.side.get(chatId)?.get(branchId)?.running === true;
  }

  setRunning(chatId: string, branchId: string, running: boolean): void {
    this.sideOf(chatId, branchId).running = running;
  }

  /** Some side branch of the chat has a turn running. */
  anyRunning(chatId: string): boolean {
    return [...(this.side.get(chatId)?.values() ?? [])].some((b) => b.running);
  }

  noteFirstMessage(chatId: string, branchId: string, prompt: string): void {
    const branch = this.sideOf(chatId, branchId);
    branch.first ??= prompt;
  }

  /** A side branch's assistant text: `append` adds a streamed delta, otherwise the whole message replaces it. */
  noteReply(chatId: string, branchId: string, text: string, append: boolean): void {
    const branch = this.sideOf(chatId, branchId);
    branch.last = append ? branch.last + text : text;
  }

  /** The chat is gone from this host: nothing is remembered about its branches. */
  forget(chatId: string): void {
    this.side.delete(chatId);
  }

  /**
   * The provider ids a turn's own user message is recorded under, for a
   * provider whose user turns carry one: the id the provider keeps the message
   * under, and the session it lands in. A new session (fresh, or forked) is
   * given its id here, so the message can name it before the provider reports it.
   */
  userTurnIds(
    chatId: string,
    resumable: string | undefined,
    forked: boolean,
  ): { promptId: string; newSessionId?: string; ref: NativeRef } | undefined {
    const harness = this.host.harnessOf(chatId);
    if (!providerDescriptor(harness).branching.userTurnIds) return undefined;
    const promptId = randomUUID();
    const newSessionId = forked || resumable === undefined ? randomUUID() : undefined;
    return {
      promptId,
      ...(newSessionId !== undefined ? { newSessionId } : {}),
      ref: { harness, sessionId: newSessionId ?? resumable!, id: promptId },
    };
  }

  /**
   * Edit a user turn, forking a new track from it (spec/04 § Branching). The
   * prefix before `seq` is shared and `message` runs as the first turn of a new
   * session. NO FALLBACK: a seq the server named no fork point for creates no branch.
   */
  async fork(req: {
    chatId: string;
    seq: number;
    message: string;
    localId: string;
    attachments?: SendInputOptions['attachments'];
    disabledTools?: SendInputOptions['disabledTools'];
    /** Named by the server from its record of the chat; the host never reads its own log for it. */
    forkPoint?: ForkRun;
  }): Promise<void> {
    const { chatId } = req;
    if (!this.host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    if (this.host.refuseUnlessCapable(chatId, 'editAtMessage')) return;
    if (req.message.trim().length === 0 && (req.attachments ?? []).length === 0) {
      return this.refuse(
        chatId,
        'fork_empty_message',
        'an edited turn needs text or an attachment',
      );
    }
    const graph = this.graph(chatId);
    if (!req.forkPoint) {
      return this.refuse(
        chatId,
        'fork_point_not_found',
        `no user turn at seq ${req.seq} to fork from`,
      );
    }
    const n = graph.branches.length;
    // The edit becomes the active track; `state.sessionId` is still the parent's, which the fork resumes from.
    this.addBranch(
      chatId,
      graph,
      {
        branchId: `${chatId}-b${n}`,
        parentBranchId: graph.activeBranchId,
        forkFromSeq: req.seq,
        label: `edit ${n}`,
        createdAt: this.host.now(),
      },
      true,
    );
    this.host.events.forgetBranch(chatId);
    this.emit(chatId);
    await this.host.sendInput({
      chatId,
      message: req.message,
      localId: req.localId,
      fork: req.forkPoint,
      ...(req.attachments !== undefined ? { attachments: req.attachments } : {}),
      ...(req.disabledTools !== undefined ? { disabledTools: req.disabledTools } : {}),
      fromUser: true,
    });
  }

  /**
   * Start a side thread off the message at `seq` (spec/04 § Side threads): the
   * shared prefix includes the message itself, and the main track is left
   * alone, so the new branch does not become active.
   */
  async sideChat(req: {
    chatId: string;
    seq: number;
    message: string;
    localId: string;
    /** Which branch `seq` belongs to; absent means the active branch. */
    branchId?: string;
    forkPoint?: ForkRun;
  }): Promise<void> {
    const { chatId } = req;
    if (!this.host.chatState.get(chatId)) throw new ChatNotFoundError(chatId);
    if (this.host.refuseUnlessCapable(chatId, 'branchAtTurn')) return;
    const graph = this.graph(chatId);
    const fromBranchId = req.branchId ?? graph.activeBranchId;
    if (!graph.branches.some((b) => b.branchId === fromBranchId)) {
      return this.refuse(chatId, 'branch_not_found', `no branch ${fromBranchId}`);
    }
    if (!req.forkPoint) {
      return this.refuse(
        chatId,
        'fork_point_not_found',
        `no message at seq ${req.seq} to hang a side thread off`,
      );
    }
    const n = graph.branches.length;
    const branchId = `${chatId}-b${n}`;
    this.addBranch(chatId, graph, {
      branchId,
      parentBranchId: fromBranchId,
      forkFromSeq: req.seq,
      label: `side ${n}`,
      createdAt: this.host.now(),
      sideThread: true,
    });
    this.emit(chatId);
    await this.host.sendToBranch({
      chatId,
      branchId,
      message: req.message,
      localId: req.localId,
      fork: req.forkPoint,
    });
  }

  /** Make `branchId` the active track: `activeBranchId` and `sessionId` follow it, and surfaces re-replay. */
  async switchTo(chatId: string, branchId: string): Promise<void> {
    const state = this.host.chatState.get(chatId);
    if (!state) throw new ChatNotFoundError(chatId);
    const graph = this.graph(chatId);
    const target = graph.branches.find((b) => b.branchId === branchId);
    if (!target)
      return this.refuse(chatId, 'branch_not_found', `chat ${chatId} has no branch ${branchId}`);
    if (!target.sessionId) {
      return this.refuse(
        chatId,
        'branch_not_found',
        `branch ${branchId} has no session yet — its first turn hasn't landed`,
      );
    }
    if (graph.activeBranchId === branchId) return;
    // A running turn belongs to the current track and would land on the wrong branch.
    if (this.host.turnRunning(chatId)) {
      return this.refuse(
        chatId,
        'branch_not_found',
        'cannot switch track while a turn is running — stop it first',
      );
    }
    state.sessionId = target.sessionId;
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      activeBranchId: branchId,
      sessionId: target.sessionId,
      updatedAt: this.host.now(),
    }));
    this.host.events.forgetBranch(chatId);
    this.emit(chatId);
    this.host.emitState(chatId);
  }

  rename(chatId: string, branchId: string, name: string): void {
    if (!this.find(chatId, branchId)) {
      return this.refuse(chatId, 'branch_not_found', `chat ${chatId} has no branch ${branchId}`);
    }
    this.patchBranch(chatId, branchId, { name: name.trim() });
    this.emit(chatId);
  }

  /** Name a branch from its first message, the way a chat is named; a name the user set in the meantime wins. */
  generateName(chatId: string, branchId: string, firstMessage: string): void {
    const { chatState, logger } = this.host;
    const generateTitle = this.host.generateTitle();
    const state = chatState.get(chatId);
    if (!generateTitle || !state) return;
    void (async () => {
      try {
        const name = await generateTitle({
          chatId,
          firstUserMessage: firstMessage,
          folder: state.folder,
          ...(state.model !== undefined ? { chatModel: state.model } : {}),
        });
        if (name === null || name.trim() === '') return;
        if (this.find(chatId, branchId)?.name) return;
        this.patchBranch(chatId, branchId, { name });
        this.emit(chatId);
      } catch (err) {
        logger.warn({ chatId, branchId, err }, 'branch name generation failed');
      }
    })();
  }

  /** What side branches have sent back to this branch, as a leading note for the turn about to run on it; they are owed only once. */
  consumeSendBacks(chatId: string, branchId: string): string {
    const branch = this.side.get(chatId)?.get(branchId);
    const owed = branch?.owed ?? [];
    if (branch) branch.owed = [];
    const now = this.host.now();
    return owed
      .map((sb) =>
        noteBlock(
          `From ${(sb.fromBranchName ?? 'a side branch').replace(/[\]\r\n]+/g, ' ')}`,
          `From ${sb.fromBranchName ?? 'a side branch'} (${spokenTime(sb.at, now, accountTimeZone())}): ${sb.summary}`,
        ),
      )
      .join('');
  }

  /**
   * Send a side branch's conclusion to its parent: a visible row on the
   * parent's track and a note on the parent's next turn. NO FALLBACK: a root
   * branch, or one that has already sent back, refuses naming why.
   */
  async sendBackToParent(
    chatId: string,
    branchId: string,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const { host } = this;
    const branch = this.find(chatId, branchId);
    if (!branch) return { ok: false, error: `chat ${chatId} has no branch ${branchId}` };
    if (branch.parentBranchId === null) {
      return { ok: false, error: 'the root branch has no parent to send back to' };
    }
    if (branch.sentBack) {
      return { ok: false, error: 'this branch has already sent back to its parent' };
    }
    const state = host.chatState.get(chatId);
    if (!state) return { ok: false, error: `chat ${chatId} not found` };
    const parentBranchId = branch.parentBranchId;
    const { first = '', last } = this.sideOf(chatId, branchId);
    let summary: string;
    const summarize = host.summarizeSendBack();
    if (summarize) {
      try {
        summary = await summarize({
          chatId,
          branchId,
          folder: state.folder,
          firstMessage: first,
          lastAssistantText: last,
        });
      } catch (err) {
        summary = `(could not summarise: ${err instanceof Error ? err.message : String(err)})`;
      }
    } else {
      summary = last.trim() !== '' ? last.trim() : '(no conclusion recorded)';
    }
    this.patchBranch(chatId, branchId, { sentBack: true });
    this.emit(chatId);

    const fromBranchName = branch.name ?? null;
    this.sideOf(chatId, parentBranchId).owed.push({
      fromBranchId: branchId,
      fromBranchName,
      summary,
      at: host.now(),
    });
    const row: ChatMessageEvent = {
      type: 'chat.message',
      chatId,
      role: 'system',
      content: `From ${fromBranchName ?? 'a side branch'}: ${summary}`,
      seq: host.events.nextSeq(chatId),
      createdAt: host.now(),
      branchSendBack: { fromBranchId: branchId, fromBranchName },
    };
    try {
      host.chatLog.append(
        chatId,
        { k: 'event', event: row },
        { branchId: parentBranchId, sync: true },
      );
    } catch (err) {
      host.logger.error({ chatId, branchId, err }, 'send back: could not record the row');
    }
    // Live only when the parent is the active track, the chat's one live view; any other track gets the row on its next replay.
    const active = host.metaStore.read(chatId)?.activeBranchId ?? parentBranchId;
    if (parentBranchId === active) host.events.emit(row);
    return { ok: true };
  }

  private sideOf(chatId: string, branchId: string): SideBranch {
    let branches = this.side.get(chatId);
    if (!branches) this.side.set(chatId, (branches = new Map()));
    let branch = branches.get(branchId);
    if (!branch) {
      branches.set(branchId, (branch = { running: false, first: undefined, last: '', owed: [] }));
    }
    return branch;
  }

  private find(chatId: string, branchId: string): PersistedBranch | undefined {
    return this.host.metaStore.read(chatId)?.branches?.find((b) => b.branchId === branchId);
  }

  private addBranch(
    chatId: string,
    graph: { branches: PersistedBranch[] },
    branch: PersistedBranch,
    activate = false,
  ): void {
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      branches: [...graph.branches, branch],
      ...(activate ? { activeBranchId: branch.branchId } : {}),
      updatedAt: this.host.now(),
    }));
  }

  private patchBranch(chatId: string, branchId: string, patch: Partial<PersistedBranch>): void {
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      branches: (m.branches ?? []).map((b) => (b.branchId === branchId ? { ...b, ...patch } : b)),
      updatedAt: this.host.now(),
    }));
  }

  private refuse(chatId: string, code: ChatErrorEvent['error']['code'], message: string): void {
    this.host.events.emit({
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq: OUT_OF_BAND_SEQ,
    });
    this.host.logger.warn({ chatId, code }, `refused: ${message}`);
  }
}
