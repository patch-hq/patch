import { isReservedSpecialThread } from '@patch/wire';
import { parseAttachmentBlock } from '../chatAttachments.js';
import type { ChatPart } from './context.js';

/** Total attempts made before a chat is left unnamed. */
const ATTEMPTS = 5;
/** Delay before the first retry; doubles each attempt, so a host that is briefly saturated (a deploy restart) gets time to recover. */
const RETRY_DELAY_MS = 3_000;

export type ChatTitlesHost = ChatPart<'autoJobs', 'generateTitle' | 'titleGenRetryDelayMs'>;

/**
 * spec/04 § Name — as soon as a chat's FIRST user message is accepted, summarise it into a short
 * title. Asynchronous, so it never delays the turn. Special threads keep their fixed names.
 *
 * A job-spawned chat gets exactly one user message ever, so that single trigger gets several real
 * attempts: a transient SDK error or empty first reply must not strand it as "New chat" with no later
 * message to retry. Once every attempt is spent the name stays as it is — never the first message
 * dumped in as a name.
 */
export class ChatTitles {
  /** Chats a generation has already been kicked off for: a title is set once, even if the first attempt is still in flight. */
  private readonly started = new Set<string>();

  constructor(private readonly host: ChatTitlesHost) {}

  generate(chatId: string, userPrompt: string): void {
    const { host } = this;
    const gen = host.opts.generateTitle;
    if (!gen || !host.autoJobs.title || isReservedSpecialThread(chatId)) return;
    const state = host.chatState.get(chatId);
    if (!state || this.started.has(chatId) || state.name !== null) return;
    // Marked BEFORE the async work so a second message arriving while this one is in flight can never
    // start a duplicate.
    this.started.add(chatId);

    // The folded [Attachments] block would leak a raw path into the prompt; an attachment-only turn
    // passes a short note.
    const parsed = parseAttachmentBlock(userPrompt);
    const firstUserMessage = parsed
      ? parsed.text.trim() !== ''
        ? parsed.text.trim()
        : '(image attachment)'
      : userPrompt;
    const { folder, model: chatModel } = state;
    void this.run(chatId, async () => {
      const retryDelayMs = host.opts.titleGenRetryDelayMs ?? RETRY_DELAY_MS;
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, retryDelayMs * 2 ** (attempt - 1)));
        try {
          const title = await gen({
            chatId,
            firstUserMessage,
            folder,
            ...(chatModel !== undefined ? { chatModel } : {}),
          });
          if (title !== null && title.trim() !== '') return title;
        } catch (err) {
          if (attempt === ATTEMPTS - 1) throw err;
        }
      }
      return null;
    });
  }

  private async run(chatId: string, produce: () => Promise<string | null>): Promise<void> {
    const { host } = this;
    try {
      const title = await produce();
      if (title === null) {
        host.logger.warn({ chatId }, 'title generation produced no title; leaving name unchanged');
        // Re-arm a failed FIRST title so the turn settling retries it.
        this.started.delete(chatId);
        return;
      }
      const cur = host.chatState.get(chatId);
      // Only set when still unnamed (no user override meanwhile).
      if (!cur || cur.name !== null) return;
      const now = host.now();
      cur.name = title;
      host.metaStore.update(chatId, (m) => ({ ...m, name: title, updatedAt: now }));
      host.emitState(chatId);
      host.logger.info({ chatId, title }, 'chat title generated');
    } catch (err) {
      host.logger.warn({ chatId, err }, 'title generation failed; leaving name unchanged');
      this.started.delete(chatId);
    }
  }
}
