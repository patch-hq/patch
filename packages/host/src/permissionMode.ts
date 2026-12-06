// spec/02 § Permission mode — the one-line record of a mid-conversation mode
// change, written once here so every surface words it identically (the same
// arrangement compaction.ts has for a compression boundary).

import type { Logger } from 'pino';
import {
  HARNESS_PERMISSION_MODES,
  isAnthropicApiKey,
  resolvePermissionModeForModel,
  type ChatMessageEvent,
  type PermissionMode,
} from '@patch/wire';
import { harnessModesInclude, harnessOfModel, harnessTraitsForModel } from './harnesses.js';
import type { ChatEventsPort } from './chat/events.js';
import type { ChatState, ChatStateMap, SdkPermissionMode } from './chatState.js';
import type { MetaStore } from './meta.js';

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

export interface PermissionModeHost {
  readonly chatState: ChatStateMap;
  readonly metaStore: MetaStore;
  readonly events: ChatEventsPort;
  readonly logger: Logger;
  now(): number;
  emitState(chatId: string): void;
  requireState(chatId: string): ChatState;
  /** Move the turn already running to `mode`; it keeps the mode it started with unless told. */
  applyToRunningTurn(chatId: string, mode: SdkPermissionMode): Promise<void>;
}

/**
 * Every chat's permission mode and the host's defaults for new ones. A mode
 * change is one fact written three ways (state, meta, a one-line transcript
 * mark); each way in goes through `apply` so they cannot drift.
 */
export class ChatPermissionMode {
  private hostDefault: SdkPermissionMode;
  private providerDefaults: Record<string, SdkPermissionMode> = {};
  private readonly announcedDegrades = new Set<string>();

  constructor(
    private readonly host: PermissionModeHost,
    initialDefault: SdkPermissionMode | undefined,
  ) {
    this.hostDefault = initialDefault ?? 'auto';
  }

  /** What the chat is carrying: every chat is stamped at creation or on load, so none is a bug. */
  of(chatId: string): SdkPermissionMode {
    const state = this.host.requireState(chatId);
    if (state.permissionMode === undefined) {
      throw new Error(`chat ${chatId} carries no permission mode`);
    }
    return state.permissionMode;
  }

  /** The host-wide default currently in force. */
  default(): SdkPermissionMode {
    return this.hostDefault;
  }

  /** Seeds chats created after it; reaches no existing chat. */
  setDefault(mode: SdkPermissionMode): void {
    this.hostDefault = mode;
  }

  /** Refuses a mode the provider cannot run rather than swapping it. */
  setProviderDefaults(defaults: Record<string, SdkPermissionMode>): void {
    for (const [id, mode] of Object.entries(defaults)) {
      const modes = (HARNESS_PERMISSION_MODES as Record<string, readonly SdkPermissionMode[]>)[id];
      if (!modes?.includes(mode)) {
        throw new Error(`provider ${id} cannot run permission mode ${mode}`);
      }
    }
    this.providerDefaults = { ...defaults };
  }

  /** The mode a new chat on `model` is stamped with: its provider's default, else the host's. */
  defaultFor(model: string | null | undefined): SdkPermissionMode {
    const own = this.providerDefaults[harnessOfModel(model)];
    if (own !== undefined) return own;
    return harnessModesInclude(model, this.hostDefault) ? this.hostDefault : 'default';
  }

  /** A person's choice. Re-picking the current mode changes nothing and marks nothing. */
  set(chatId: string, mode: SdkPermissionMode): void {
    const previous = this.host.requireState(chatId).permissionMode;
    this.apply(chatId, mode);
    void this.host
      .applyToRunningTurn(chatId, mode)
      .catch((err: unknown) =>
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
  forTurn(chatId: string, model: string | undefined, accessToken: string): SdkPermissionMode {
    const configured = this.of(chatId);
    const byModel =
      model !== undefined && harnessTraitsForModel(model).resolvesPermissionModeByModel;
    const resolved = byModel
      ? resolvePermissionModeForModel(configured, model)
      : { mode: configured };
    if (byModel && resolved.mode === 'auto' && isAnthropicApiKey(accessToken)) {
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
    this.host.events.notice(
      chatId,
      reason === 'apiKey'
        ? `Permission mode '${from}' is not run on an API-key account, because its ` +
            `classifier is billed per call. This chat is running on '${to}'. Use a ` +
            `subscription account to run '${from}'.`
        : `Permission mode '${from}' is not available on ${model ?? 'this model'}, ` +
            `so this chat is running on '${to}'. Move it to a model that supports ` +
            `'${from}', or choose a mode deliberately.`,
    );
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
      seq,
      permissionModeChange: mode,
      ...(automatic ? { permissionModeChangeAutomatic: true as const } : {}),
    };
  }

  private apply(chatId: string, mode: SdkPermissionMode): void {
    this.host.requireState(chatId).permissionMode = mode;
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
