// spec/02 § Permission mode — the one-line record of a mid-conversation mode
// change, written once here so every surface words it identically (the same
// arrangement compaction.ts has for a compression boundary).

import { AsyncLocalStorage } from 'node:async_hooks';
import {
  isAnthropicApiKey,
  harnessForModel,
  newChatMode,
  resolvePermissionModeForModel,
  type ChatMessageEvent,
  type OutsideContentMode,
  type PermissionMode,
} from '@patch/wire';
import type { ChatPart } from './chat/context.js';
import { setLiveRunPermissionMode } from './providers/claude/permissions.js';
import type { SdkPermissionMode } from './chatState.js';
import { restriction } from './chat/restriction.js';

/**
 * The mode ids ARE the words shown, everywhere the choice is offered, because
 * the value is handed to the agent unchanged — a friendlier noun here would
 * name a mode the transcript says nobody picked.
 *
 * `automatic` marks the plan-mode exception (spec/02 § Permission mode):
 * Claude Code moved the chat there itself rather than the mode control, and
 * the line says so instead of reading as though a person had picked it.
 */
export function permissionModeChangeLine(mode: PermissionMode, automatic = false): string {
  return automatic ? `Permission mode → ${mode} (set by Claude Code)` : `Permission mode → ${mode}`;
}

import { ledgerLeftRestricted } from './session/ledger.js';
import { turnKey } from './turnControl.js';

export type PermissionModeHost = ChatPart<'sessionTurns', 'permissionModeDefault'>;

/**
 * Every chat's permission mode and the host's defaults for new ones. A mode
 * change is one fact written three ways (state, meta, a one-line transcript
 * mark); each way in goes through `apply` so they cannot drift.
 */
export class ChatPermissionMode {
  private hostDefault: SdkPermissionMode;
  /** What each provider's new chats start in, as the account set it (`permissionModes`). Empty until one is set. */
  private modes: Readonly<Record<string, SdkPermissionMode>> = {};
  /** What work outside content started is held to, as the account set it. */
  private outsideContent: OutsideContentMode = 'ask';
  private readonly announcedDegrades = new Set<string>();
  /** Whether each branch's latest prompted turn was a restricted one; absent until asked or told. */
  private readonly restricted = new Map<string, boolean>();
  /** Chats a restricted turn started, until anything else is sent to them. Not known after a restart. */
  private readonly outsides = new Set<string>();
  /** The call being answered, when a restricted turn of `chatId` started what made it. */
  private readonly caller = new AsyncLocalStorage<{ chatId: string; answered: boolean }>();

  constructor(private readonly host: PermissionModeHost) {
    this.hostDefault = host.opts.permissionModeDefault ?? 'auto';
  }

  /** What the chat is carrying: every chat is stamped at creation or on load, so none is a bug. */
  of(chatId: string): SdkPermissionMode {
    const state = this.host.chatState.require(chatId);
    if (state.permissionMode === undefined) {
      throw new Error(`chat ${chatId} carries no permission mode`);
    }
    return state.permissionMode;
  }

  /** The mode a branch runs under, held to the restriction from a restricted turn until the next prompted one. */
  running(chatId: string, branchId = this.host.events.branchIdFor(chatId)): SdkPermissionMode {
    const mode = this.of(chatId);
    return this.inRestrictedTurn(chatId, branchId) ? restriction(mode).permissionMode : mode;
  }

  /**
   * Whether a branch's latest prompted turn was restricted. It outlasts that turn, since the agent
   * can act after it, and after a restart it is read from the branch's ledger.
   */
  inRestrictedTurn(chatId: string, branchId: string): boolean {
    if (!this.marksHold()) return false;
    const key = turnKey(chatId, branchId);
    let restricted = this.restricted.get(key);
    if (restricted === undefined) {
      restricted = ledgerLeftRestricted(this.host.sessionTurns.ledgerPathOf(chatId, branchId));
      this.restricted.set(key, restricted);
    }
    return restricted;
  }

  /**
   * Whether what the chat sends or schedules now is restricted. A call names its chat, not its
   * branch, so any branch with a process counts beside the active one. A call from something a
   * restricted turn started is restricted too, however long ago that turn was.
   */
  restrictedNow(chatId: string): boolean {
    if (!this.marksHold()) return false;
    const caller = this.caller.getStore();
    if (caller?.chatId === chatId && !caller.answered) return true;
    if (this.host.chatState.get(chatId)?.restricted === true) return true;
    const active = this.host.metaStore.read(chatId)?.activeBranchId;
    if (active === undefined) return false;
    return [active, ...this.host.sessionTurns.liveBranches(chatId)].some((branchId) =>
      this.inRestrictedTurn(chatId, branchId),
    );
  }

  startedByOutside(chatId: string): void {
    this.outsides.add(chatId);
  }

  givenOtherWork(chatId: string): void {
    this.outsides.delete(chatId);
  }

  /** Whether outside content's is the only work the chat has been given. */
  onlyOutside(chatId: string): boolean {
    return this.outsides.has(chatId);
  }

  /** Answers a call from something a restricted turn of `chatId` started: all it does is restricted. */
  async forRestrictedCaller<T>(chatId: string, answer: () => Promise<T>): Promise<T> {
    const caller = { chatId, answered: false };
    try {
      return await this.caller.run(caller, answer);
    } finally {
      // What the call set going, such as an agent's process, has a record of its own from here.
      caller.answered = true;
    }
  }

  /** The host-wide default currently in force. */
  default(): SdkPermissionMode {
    return this.hostDefault;
  }

  /** Seeds chats created after it; reaches no existing chat. */
  setDefault(mode: SdkPermissionMode): void {
    this.hostDefault = mode;
  }

  /** What each provider's new chats start in; reaches no existing chat. */
  setModes(modes: Readonly<Record<string, SdkPermissionMode>>): void {
    this.modes = modes;
  }

  /** On `settings` every restricted mark is kept and none holds, so that going back to `ask` restores them. */
  setOutsideContent(mode: OutsideContentMode): void {
    this.outsideContent = mode;
  }

  /** Whether a restricted mark holds the work that carries it. */
  marksHold(): boolean {
    return this.outsideContent !== 'settings';
  }

  /**
   * The mode a new chat on `model` is stamped with: its provider's, as the account set it; with none set,
   * `auto` (`newChatMode` gives Ask first where the provider has none). While no provider has one, the
   * host-wide default an older server sends still stands.
   */
  defaultFor(model: string | null | undefined): SdkPermissionMode {
    const set = Object.keys(this.modes).length > 0;
    const chosen = set ? (this.modes[harnessForModel(model)] ?? 'auto') : this.hostDefault;
    return newChatMode(chosen, model);
  }

  /** A person's choice. Re-picking the current mode changes nothing and marks nothing. */
  set(chatId: string, mode: SdkPermissionMode): void {
    const previous = this.host.chatState.require(chatId).permissionMode;
    this.apply(chatId, mode);
    void setLiveRunPermissionMode(chatId, this.running(chatId)).catch((err: unknown) =>
      this.host.events.backgroundFailure(
        chatId,
        'could not move the running turn to the new permission mode',
        err,
      ),
    );
    if (previous !== mode) this.mark(chatId, mode, false);
  }

  /** Claude Code itself landed the chat on `plan`, or a model switch moved it; the mark says so. */
  automatic(chatId: string, mode: SdkPermissionMode): void {
    const s = this.host.chatState.get(chatId);
    if (!s || s.permissionMode === mode) return;
    this.apply(chatId, mode);
    this.mark(chatId, mode, true);
  }

  /**
   * The mode a turn runs under: the chat's own, resolved against what its MODEL can do. Claude Code
   * does not refuse an unsupported `auto`: it substitutes `default` and says nothing, so an
   * unattended chat quietly starts asking a human to approve every tool call. Resolving it here makes
   * the degrade patch's own decision, announced once in the chat. `auto` is also a classifier billed
   * per call, so it is not run on an API-key account on its own.
   */
  forTurn(
    chatId: string,
    model: string | undefined,
    accessToken: string,
    branchId: string,
    restricted: boolean,
  ): SdkPermissionMode {
    this.restricted.set(turnKey(chatId, branchId), restricted);
    const configured = this.running(chatId, branchId);
    const resolved =
      model === undefined ? { mode: configured } : resolvePermissionModeForModel(configured, model);
    if (resolved.mode === 'auto' && isAnthropicApiKey(accessToken)) {
      this.announceDegrade(chatId, 'auto', 'default', model, 'apiKey');
      return 'default';
    }
    if ('degradedFrom' in resolved && resolved.degradedFrom !== undefined) {
      this.announceDegrade(chatId, resolved.degradedFrom, resolved.mode, model);
    }
    return resolved.mode;
  }

  /** Say once per (chat, model, from, to) that the mode was degraded to fit the model. */
  announceDegrade(
    chatId: string,
    from: SdkPermissionMode,
    to: SdkPermissionMode,
    model: string | undefined,
    reason: 'model' | 'apiKey' = 'model',
  ): void {
    const key = `${chatId}:${model ?? ''}:${from}:${to}:${reason}`;
    if (this.announcedDegrades.has(key)) return;
    this.announcedDegrades.add(key);
    this.host.logger.warn(
      { chatId, model: model ?? null, configured: from, running: to },
      'permission mode degraded to one this model supports',
    );
    const text =
      reason === 'apiKey'
        ? `Permission mode '${from}' is not run on an API-key account, because its ` +
          `classifier is billed per call. This chat is running on '${to}'. Use a ` +
          `subscription account to run '${from}'.`
        : `Permission mode '${from}' is not available on ${model ?? 'this model'}, ` +
          `so this chat is running on '${to}'. Move it to a model that supports ` +
          `'${from}', or choose a mode deliberately.`;
    this.host.events.notice(chatId, text, { type: 'notice', text });
  }

  /** The wire frame for one recorded mode change: one owner for live and replay. */
  markEvent(
    chatId: string,
    mode: SdkPermissionMode,
    seq: number,
    automatic = false,
  ): ChatMessageEvent {
    return {
      type: 'chat.message',
      chatId,
      role: 'system',
      content: permissionModeChangeLine(mode, automatic),
      line: { type: 'approval_mode', mode, ...(automatic ? { automatic: true as const } : {}) },
      seq,
      permissionModeChange: mode,
      ...(automatic ? { permissionModeChangeAutomatic: true as const } : {}),
    };
  }

  private apply(chatId: string, mode: SdkPermissionMode): void {
    this.host.chatState.require(chatId).permissionMode = mode;
    this.host.metaStore.update(chatId, (m) => ({ ...m, permissionMode: mode }));
    this.host.emitState(chatId);
  }

  /** The transcript line, also written to meta because Claude Code's own transcript never heard of it. */
  private mark(chatId: string, mode: SdkPermissionMode, automatic: boolean): void {
    this.host.events.record(chatId, {
      k: 'permission.mode',
      mode,
      ...(automatic ? { automatic: true as const } : {}),
    });
    const seq = this.host.events.nextSeq(chatId);
    const at = this.host.now();
    this.host.metaStore.update(chatId, (m) => ({
      ...m,
      permissionModeMarks: [
        ...(m.permissionModeMarks ?? []),
        { seq, mode, at, ...(automatic ? { automatic: true as const } : {}) },
      ],
      updatedAt: at,
    }));
    this.host.events.emit(this.markEvent(chatId, mode, seq, automatic));
  }
}
