import type { WireEvent } from '@patch/wire';
import { startsRestricted } from '../jobs/outside-access.js';

/**
 * Chats whose latest turn the server handed over as started by outside content (spec/08), so that a host
 * which does not say so is not taken at its word. A host still says so itself: only it knows of the turns
 * it starts, and of any from before this server started.
 */
export class RestrictedTurns {
  /** The job or subscription whose run started the turn, where the event says. */
  private readonly chats = new Map<string, { job?: string }>();
  /** Chats such a turn started, until anything else is sent to them. */
  private readonly outsides = new Set<string>();

  /** Everything sent to a host: only what starts a turn counts. */
  delivered(event: WireEvent): void {
    if (event.type === 'patch.send_to') {
      // What a run of a job messages is a run of that job, so its requests count against the job's limit.
      return this.set(event.targetChatId, event.restricted, this.jobOf(event.sourceChatId));
    }
    if (event.type !== 'chat.input' && event.type !== 'chat.spawn_request') return;
    if (event.chatId === undefined) return;
    this.set(
      event.chatId,
      startsRestricted(event),
      event.source?.kind === 'job' ? event.source.jobId : undefined,
    );
  }

  private set(chatId: string, restricted: boolean | undefined, job?: string): void {
    if (restricted) this.chats.set(chatId, job === undefined ? {} : { job });
    else this.forget(chatId);
  }

  /** The job or subscription whose run is asking, when the server handed the chat its turn from one. */
  jobOf(chatId: string): string | undefined {
    return this.chats.get(chatId)?.job;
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
