import type { WireEvent } from '@patch/wire';
import type { ChatEvents, ChatEventsPort, EmitContext } from './events.js';

/**
 * `ChatEvents` as a module sees it when the turn is not the one driving it
 * (a permission card, a voice record, a notice raised mid-turn): what it emits
 * lands on the track the chat's running turn writes to, with the harness
 * message being handled, as everything the turn emits itself does.
 */
export class AmbientEvents implements ChatEventsPort {
  constructor(
    private readonly events: ChatEvents,
    private readonly running: (chatId: string) => EmitContext | undefined,
  ) {}

  private ctx(chatId: string, given: EmitContext | undefined): EmitContext | undefined {
    return given ?? this.running(chatId);
  }

  nextSeq(chatId: string, ctx?: EmitContext): number {
    return this.events.nextSeq(chatId, this.ctx(chatId, ctx));
  }

  emit(event: WireEvent, o: { skipHistory?: boolean; ctx?: EmitContext } = {}): void {
    const chatId = (event as { chatId?: unknown }).chatId;
    const ctx = typeof chatId === 'string' ? this.ctx(chatId, o.ctx) : o.ctx;
    this.events.emit(event, { ...o, ...(ctx !== undefined ? { ctx } : {}) });
  }

  record: ChatEvents['record'] = (chatId, body, o = {}) => {
    const branchId = o.branchId ?? this.running(chatId)?.branchId;
    return this.events.record(chatId, body, {
      ...o,
      ...(branchId !== undefined ? { branchId } : {}),
    });
  };

  notice: ChatEvents['notice'] = (chatId, content, line, extra = {}, ctx) =>
    this.events.notice(chatId, content, line, extra, this.ctx(chatId, ctx));

  branchIdFor(chatId: string): string {
    return this.running(chatId)?.branchId ?? this.events.branchIdFor(chatId);
  }

  closeTurn: ChatEvents['closeTurn'] = (chatId, outcome, error, usage, stoppedBy, ctx) =>
    this.events.closeTurn(chatId, outcome, error, usage, stoppedBy, this.ctx(chatId, ctx));

  allocErrorSeq = (chatId: string): number => this.events.allocErrorSeq(chatId);
  mirrorSeq = (chatId: string): void => this.events.mirrorSeq(chatId);
  flush = (): void => this.events.flush();
  forgetBranch = (chatId: string): void => this.events.forgetBranch(chatId);
  historyFailure: ChatEvents['historyFailure'] = (chatId) => this.events.historyFailure(chatId);
  backgroundFailure: ChatEvents['backgroundFailure'] = (chatId, what, err) =>
    this.events.backgroundFailure(chatId, what, err);
}
