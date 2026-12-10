import { randomUUID } from 'node:crypto';
import {
  modelHasCapability,
  OUT_OF_BAND_SEQ,
  type ChatErrorCode,
  type ProviderCapability,
} from '@patch/wire';
import { CapabilityUnsupportedError } from './errors.js';
import type { ChatPart } from './context.js';

export type Refusal = { code: ChatErrorCode; message: string };

export type RefusalHost = ChatPart<'chatLog' | 'chatEvents'>;

/**
 * A turn refused before it could start (signed out, folder gone, session gone) is still an
 * outcome: said in the chat, written to the history log as a turn that started and ended failed
 * with the reason (so the server, which decides status from turn facts alone, can say why — spec/12
 * § Chat status), and remembered as the chat's failed fact until the next turn starts.
 */
export class TurnRefusals {
  /** Why each chat's latest turn was refused, until the next one starts. */
  readonly refused = new Map<string, Refusal>();

  constructor(private readonly host: RefusalHost) {}

  forget(chatId: string): void {
    this.refused.delete(chatId);
  }

  /** Say it in the chat without touching its status. */
  say(chatId: string, error: Refusal): void {
    this.host.events.emit({ type: 'chat.error', chatId, error, seq: OUT_OF_BAND_SEQ });
  }

  /** The chat goes back to idle and re-runnable. Returns false: the turn did not run. */
  idle(chatId: string): false {
    this.host.chatState.setActivity(chatId, 'idle');
    this.host.emitState(chatId);
    return false;
  }

  /** Refuse the turn and leave the chat idle; `remember` keeps the reason as the chat's failed fact. */
  refuse(chatId: string, error: Refusal, remember = true): false {
    this.say(chatId, error);
    if (remember) {
      this.record(chatId, error);
      this.refused.set(chatId, error);
    }
    return this.idle(chatId);
  }

  /**
   * Mark a chat `errored` before any SDK query is issued. No query is started, and no bad cwd or
   * resume is handed to the backend: the failure surfaces immediately and the next user action
   * can explicitly start fresh.
   */
  fail(chatId: string, code: ChatErrorCode, message: string): void {
    this.record(chatId, { code, message });
    this.errored(chatId, code, message);
  }

  /** The chat's last turn failed with `code`, a turn whose end the log already holds: said once and left errored. */
  errored(chatId: string, code: ChatErrorCode, message: string): void {
    const { host } = this;
    const at = host.now();
    host.events.emit({
      type: 'chat.error',
      chatId,
      error: { code, message },
      seq: host.events.nextSeq(chatId),
    });
    host.chatState.setLastError(chatId, { code, message, at });
    host.chatState.setActivity(chatId, 'errored');
    const cur = host.chatState.get(chatId);
    if (cur) cur.status = 'errored';
    host.metaStore.update(chatId, (m) => ({
      ...m,
      status: 'errored',
      lastError: { code, message, at },
      updatedAt: at,
    }));
    host.emitState(chatId);
    host.logger.error({ chatId, code, message }, 'runQuery pre-flight failed (NO FALLBACK)');
  }

  private record(chatId: string, error: Refusal): void {
    const { host } = this;
    const state = host.chatState.get(chatId);
    if (!state || host.chatLog.currentTurnId(chatId) !== undefined) return;
    try {
      host.chatLog.beginTurn(chatId, randomUUID());
      host.events.record(chatId, {
        k: 'turn.start',
        harness: host.chatState.harnessOf(chatId),
        model: state.model ?? null,
        origin: state.turnOrigin ?? 'user',
      });
      host.events.record(chatId, { k: 'turn.end', outcome: 'failed', error }, { sync: true });
    } catch (err) {
      host.logger.error(
        { chatId, err: (err as Error).message },
        'history log: could not record a refused turn',
      );
    } finally {
      host.chatLog.endTurn(chatId);
    }
  }

  /**
   * Features follow declared capability (spec/02 § Provider adapters). True when
   * the chat's provider does not declare `capability`: the refusal has been said
   * to every surface as `capability_unsupported` and logged, and the caller does
   * nothing more. False when the provider declares it.
   */
  refuseUnlessCapable(chatId: string, capability: ProviderCapability): boolean {
    const model = this.host.chatState.get(chatId)?.model ?? this.host.metaStore.read(chatId)?.model;
    if (modelHasCapability(model, capability)) return false;
    const refused = new CapabilityUnsupportedError(chatId, capability);
    this.host.chatEvents.emit({
      type: 'chat.error',
      chatId,
      error: { code: refused.code, message: refused.message },
      seq: OUT_OF_BAND_SEQ,
    });
    this.host.logger.warn({ chatId, capability }, `refused: provider lacks ${capability}`);
    return true;
  }
}
