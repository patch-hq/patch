import { isReservedSpecialThread } from '@patch/wire';
import { parseAttachmentBlock } from '../chatAttachments.js';
import type { ChatPart } from './context.js';

export type ChatTitlesHost = ChatPart<'autoJobs' | 'branches', 'generateTitle'>;

/** What a name is made from: the user's message, and the agent's reply once there is one. */
interface Said {
  userMessage: string;
  reply?: string | undefined;
}

interface Named {
  chatId: string;
  /** Still there, and nobody has named it. */
  unnamed(): boolean;
  setName(name: string): void;
}

/**
 * spec/04 § Name — names a chat or a side branch from its conversation, in the background. Asked when
 * a message arrives and again when a turn ends, until there is a name; a name once set is never replaced.
 */
export class ChatTitles {
  /** What is being named now, each with what was said since its attempt began. */
  private readonly running = new Map<string, Said | undefined>();

  constructor(private readonly host: ChatTitlesHost) {}

  nameChat(chatId: string, said: Said): void {
    if (isReservedSpecialThread(chatId)) return;
    const { host } = this;
    this.name(chatId, said, {
      chatId,
      unnamed: () => host.chatState.get(chatId)?.name === null,
      setName: (name) => {
        host.chatState.get(chatId)!.name = name;
        host.metaStore.update(chatId, (m) => ({ ...m, name, updatedAt: host.now() }));
        host.emitState(chatId);
      },
    });
  }

  nameBranch(chatId: string, branchId: string): void {
    const { branches } = this.host;
    const unnamed = (): boolean => branches.isUnnamed(chatId, branchId);
    if (!unnamed()) return;
    const { first, last } = branches.trackText(chatId, branchId);
    this.name(
      `${chatId}/${branchId}`,
      { userMessage: first, reply: last },
      { chatId, unnamed, setName: (name) => branches.rename(chatId, branchId, name) },
    );
  }

  private name(key: string, said: Said, named: Named): void {
    if (!this.host.opts.generateTitle || !this.host.autoJobs.title || !named.unnamed()) return;
    if (this.running.has(key)) this.running.set(key, said);
    else void this.run(key, said, named);
  }

  private async run(key: string, said: Said, named: Named): Promise<void> {
    const { logger } = this.host;
    let next: Said | undefined = said;
    while (next && named.unnamed()) {
      this.running.set(key, undefined);
      try {
        const name = await this.ask(named.chatId, next);
        if (name === null) logger.info({ key }, 'naming: nothing to name it by yet');
        else if (named.unnamed()) named.setName(name);
      } catch (err) {
        logger.warn({ key, err }, 'naming failed; it stays unnamed');
      }
      next = this.running.get(key);
    }
    this.running.delete(key);
  }

  private async ask(chatId: string, { userMessage, reply }: Said): Promise<string | null> {
    const { folder, model } = this.host.chatState.get(chatId)!;
    // The folded [Attachments] block would put a raw path in the prompt.
    const typed = parseAttachmentBlock(userMessage)?.text.trim() ?? userMessage;
    return this.host.opts.generateTitle!({
      chatId,
      userMessage: typed || '(image attachment)',
      ...(reply ? { reply } : {}),
      folder,
      ...(model !== undefined ? { chatModel: model } : {}),
    });
  }
}
