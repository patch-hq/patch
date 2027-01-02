import type { WireEvent } from '@patch/wire';
import { carriesRestriction, startsRestricted } from '../jobs/outside-access.js';

/**
 * Chats whose latest turn the server handed over as started by outside content (spec/08), so that a host
 * which does not say so is not taken at its word. A host still says so itself: only it knows of the turns
 * it starts, and of any from before this server started.
 */
export class RestrictedTurns {
  /**
   * The job or subscription whose run started the turn, where the event says. `marked`: the run carries a mark of
   * its own, which no grant to the job lifts.
   */
  private readonly chats = new Map<string, { job?: string; marked: boolean }>();
  /** Chats such a turn started, until anything else is sent to them. */
  private readonly outsides = new Set<string>();

  /** Everything sent to a host: only what starts a turn counts. */
  delivered(event: WireEvent): void {
    if (event.type === 'patch.send_to') {
      // What a run of a job messages is a run of that job, so its requests count against the job's limit.
      const from = this.chats.get(event.sourceChatId);
      return this.set(event.targetChatId, event.restricted, from?.job, from?.marked);
    }
    if (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') return;
    if (event.chatId === undefined) return;
    this.set(
      event.chatId,
      startsRestricted(event),
      event.source?.kind === 'job' ? event.source.jobId : undefined,
      carriesRestriction(event),
    );
  }

  private set(chatId: string, restricted?: boolean, job?: string, marked = true): void {
    if (restricted) this.chats.set(chatId, { ...(job === undefined ? {} : { job }), marked });
    else this.forget(chatId);
  }

  /** The job or subscription whose run is asking, when the server handed the chat its turn from one. */
  jobOf(chatId: string): string | undefined {
    return this.chats.get(chatId)?.job;
  }

  /** Whether setting that job to Use my settings would let its runs follow them. */
  grantable(chatId: string): boolean {
    const turn = this.chats.get(chatId);
    return turn?.job !== undefined && !turn.marked;
  }

  started(chatId: string): void {
    this.outsides.add(chatId);
  }

  /** Whether outside content's is the only work the chat has been given. */
  onlyOutside(chatId: string): boolean {
    return this.outsides.has(chatId);
  }

  has(chatId: string): boolean {
    return this.chats.has(chatId);
  }

  forget(chatId: string): void {
    this.chats.delete(chatId);
    this.outsides.delete(chatId);
  }
}
