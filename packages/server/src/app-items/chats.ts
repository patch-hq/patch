// What an app does to the chats of its items (spec/01 § App items): sends one a message, has one started, stops
// one it had started.

import type { AppItemStart } from '@patch/wire';
import { archiveChat } from '../chat-lifecycle.js';
import type { ChatStarter } from '../chat-starter.js';
import type { ChatState } from '../chat-state.js';
import { checkRegisteredHost, UNKNOWN_HOST_STATUS } from '../host-addressing.js';
import type { HostLink } from '../host-link.js';
import type { Registry } from '../registry.js';
import type { Roster } from '../roster.js';
import { AppItemError, type AppItemStore, type StoredApp, type StoredItem } from './store.js';

export interface ItemChatsDeps {
  store: AppItemStore;
  registry: Registry;
  roster: Pick<Roster, 'get'>;
  hostLink: Pick<HostLink, 'send'>;
  chatState: Pick<ChatState, 'open'>;
  chatStarter: Pick<ChatStarter, 'start'>;
  idGenerator: () => string;
}

interface Words {
  message: string;
  byUser?: boolean | undefined;
}

/** What the agent reads around the app's words: what they are about, and how to answer. */
function itemMessage(app: StoredApp, item: StoredItem, message: string): string {
  return (
    `About "${item.title}" in ${app.name} (item ${item.ref}):\n\n${message}\n\n` +
    `[${app.name} shows the user only what you post with patch_post, with item "${item.ref}". ` +
    'Post when you need something from them, when you have a result, and when the work is finished.]'
  );
}

const surfaceOf = (app: StoredApp): string => `app-${app.id}`;

function mayStart(app: StoredApp): void {
  if (app.startsChats !== true) throw new AppItemError(403, `${app.name} may not start chats`);
}

function maySpeak(app: StoredApp, { byUser }: Words): void {
  if (byUser === true && app.sendsAsUser !== true) {
    throw new AppItemError(403, `${app.name} may not send messages as the user`);
  }
}

export class ItemChats {
  /** Starts under way, by the item's ref: a repeat waits for the first. */
  private readonly starting = new Map<string, Promise<void>>();

  constructor(private readonly o: ItemChatsDeps) {}

  /** Sends the item's chat a message, and answers with the message's id. */
  async send(
    app: StoredApp,
    id: string,
    words: Words & { id?: string | undefined },
  ): Promise<string> {
    maySpeak(app, words);
    const localId = words.id === undefined ? this.o.idGenerator() : `${surfaceOf(app)}-${words.id}`;
    await this.deliver(app, id, words, localId);
    return localId;
  }

  /**
   * Starts a chat for an item the app has not tied to one. The item holds the new chat's id before the host hears
   * of it and every step after may be done twice, so asking again finishes a start that was cut short and
   * never makes a second chat.
   */
  async start(app: StoredApp, id: string, ask: AppItemStart): Promise<void> {
    mayStart(app);
    maySpeak(app, ask);
    const { store, registry } = this.o;
    const held = store.find(app.id, id);
    if (held && held.start === undefined) {
      throw new AppItemError(409, `item ${id} is already tied to chat ${held.chatId}`);
    }
    if (held?.start?.sent === true) return;
    const unknown = checkRegisteredHost(registry, ask.hostId);
    if (unknown) throw new AppItemError(UNKNOWN_HOST_STATUS, unknown.message);
    const { title, url } = ask;
    const item =
      held ??
      store.tieNew(
        app.id,
        id,
        { chatId: this.o.idGenerator(), title, ...(url !== undefined ? { url } : {}) },
        ask.quiet === true,
      );
    const running =
      this.starting.get(item.ref) ??
      this.run(app, item, ask).finally(() => this.starting.delete(item.ref));
    this.starting.set(item.ref, running);
    await running;
  }

  /** Ends the work of a chat the app had started: its turn, its queue and whatever would wake it. */
  async stop(app: StoredApp, id: string): Promise<void> {
    mayStart(app);
    const item = this.o.store.item(app.id, id);
    if (item.start === undefined) {
      throw new AppItemError(403, `${app.name} did not start the chat of item ${id}`);
    }
    const refusal = await archiveChat(this.o, surfaceOf(app), item.chatId, true);
    if (refusal !== null) throw new AppItemError(410, 'the chat is gone');
  }

  private async run(app: StoredApp, item: StoredItem, ask: AppItemStart): Promise<void> {
    const { store, roster, chatStarter } = this.o;
    const { chatId } = item;
    const localId = `app-start-${item.ref}`;
    if (!(await roster.get(chatId))) {
      const { hostId, folder, model, permissionMode, hidden } = ask;
      const made = await chatStarter.start(surfaceOf(app), {
        chatId,
        localId,
        hostId,
        folder,
        name: item.title,
        permissionMode,
        ...(model !== undefined ? { model } : {}),
        ...(hidden === true ? { hidden } : {}),
      });
      if (made === 'timeout') {
        throw new AppItemError(503, 'The host did not confirm the new chat. Ask again.');
      }
      if (typeof made === 'object') {
        store.untie(app.id, item.id);
        throw new AppItemError(400, made.message);
      }
    }
    store.started(await this.deliver(app, item.id, ask, localId));
  }

  private async deliver(
    app: StoredApp,
    id: string,
    { message, byUser }: Words,
    localId: string,
  ): Promise<StoredItem> {
    const { store, roster, hostLink } = this.o;
    const { chatId } = store.item(app.id, id);
    const row = await roster.get(chatId);
    if (!row || row.status === 'deleted') throw new AppItemError(410, 'the chat is gone');
    // Read again: it may have been written while the chat was looked up.
    const item = store.item(app.id, id);
    const sent = hostLink.send(surfaceOf(app), {
      type: 'chat.input',
      chatId,
      message: itemMessage(app, item, message),
      localId,
      // `reveal`: an archived chat takes it and starts again, as it would for the person's own.
      ...(byUser === true ? {} : { origin: 'machine' as const, reveal: true }),
    });
    if (!sent) throw new AppItemError(503, 'No host took the message');
    return store.sent(item, byUser === true);
  }
}
