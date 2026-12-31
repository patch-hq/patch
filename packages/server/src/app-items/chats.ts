// What an app does to the chats of its items (spec/01 § App items): sends one a message or the person's
// answers, has one started, stops one.

import type { AppItemAnswers, AppItemStart, PostDecision } from '@patch/wire';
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
  hostLink: Pick<HostLink, 'send' | 'isOnline'>;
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

/** Every answer to a post, each under its question. */
const answersText = (decisions: readonly PostDecision[]): string =>
  decisions
    .map(({ question, answer }) =>
      [question, answer?.option, answer?.text].filter((l) => l !== undefined).join('\n'),
    )
    .join('\n\n');

const surfaceOf = (app: StoredApp): string => `app-${app.id}`;

export function mayStart(app: StoredApp): void {
  if (app.startsChats !== true) throw new AppItemError(403, `${app.name} may not start chats`);
}

function maySpeak(app: StoredApp, byUser: boolean): void {
  if (byUser && app.sendsAsUser !== true) {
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
    maySpeak(app, words.byUser === true);
    const localId = words.id === undefined ? this.o.idGenerator() : `${surfaceOf(app)}-${words.id}`;
    this.tell(app, await this.reachable(app, id), words, localId);
    return localId;
  }

  /**
   * Starts a chat for an item that has none. The item holds the new chat's id before the host hears of it and
   * every step after may be done twice, so asking again finishes a start that was cut short and never makes a
   * second chat.
   */
  async start(app: StoredApp, id: string, ask: AppItemStart): Promise<void> {
    mayStart(app);
    const { store, registry, hostLink } = this.o;
    const held = store.find(app.id, id);
    if (held && held.start?.sent !== false) return;
    const unknown = checkRegisteredHost(registry, ask.host);
    if (unknown) throw new AppItemError(UNKNOWN_HOST_STATUS, unknown.message);
    if (!hostLink.isOnline(ask.host)) {
      throw new AppItemError(503, `${registry.hostLabel(ask.host)} is offline`);
    }
    const { title, url } = ask;
    const tie = { chatId: this.o.idGenerator(), title, ...(url !== undefined ? { url } : {}) };
    const item = held ?? store.tieNew(app.id, id, tie);
    const running =
      this.starting.get(item.ref) ??
      this.run(app, item, ask).finally(() => this.starting.delete(item.ref));
    this.starting.set(item.ref, running);
    await running;
  }

  /** Ends the work of an item's chat: its turn, its queue and whatever would wake it. */
  async stop(app: StoredApp, id: string): Promise<void> {
    mayStart(app);
    const { chatId } = this.o.store.item(app.id, id);
    const refusal = await archiveChat(this.o, surfaceOf(app), chatId, true);
    if (refusal === null) return;
    if (refusal.reason === 'unknown_chat') throw new AppItemError(410, 'the chat is gone');
    throw new AppItemError(403, refusal.message);
  }

  /** Keeps the person's answers. The agent hears of them once, when the post has no decision left open. */
  async answer(
    app: StoredApp,
    id: string,
    { postId, answers, id: by }: AppItemAnswers,
  ): Promise<void> {
    maySpeak(app, true);
    const item = await this.reachable(app, id);
    const post = item.posts.find((p) => p.id === postId);
    if (!post?.decisions) throw new AppItemError(404, `no post ${postId} with decisions`);
    if (post.decisions.some((d) => d.answer?.id === by)) return;
    const given = new Map(answers.map(({ decisionId, ...a }) => [decisionId, { id: by, ...a }]));
    for (const [decisionId, { option }] of given) {
      const decision = post.decisions.find((d) => d.id === decisionId);
      if (!decision) throw new AppItemError(404, `no decision ${decisionId} in post ${postId}`);
      if (decision.answer)
        throw new AppItemError(409, `decision ${decisionId} is already answered`);
      if (option !== undefined && !decision.options?.includes(option)) {
        throw new AppItemError(400, `"${option}" is not an option of decision ${decisionId}`);
      }
    }
    const decisions = post.decisions.map((d) => {
      const answer = given.get(d.id);
      return answer ? { ...d, answer } : d;
    });
    // Sent before it is kept: cut short between the two, the app asks again and the chat takes the message once.
    const complete = decisions.every((d) => d.answer !== undefined);
    const told = complete
      ? this.tell(
          app,
          item,
          { message: answersText(decisions), byUser: true },
          `app-answers-${postId}`,
        )
      : item;
    this.o.store.answered(told, { ...post, decisions });
  }

  private async run(app: StoredApp, item: StoredItem, ask: AppItemStart): Promise<void> {
    const { store, roster, chatStarter } = this.o;
    const { chatId } = item;
    const localId = `app-start-${item.ref}`;
    if (!(await roster.get(chatId))) {
      const { host, folder, model, permissionMode, hidden } = ask;
      const made = await chatStarter.start(surfaceOf(app), {
        chatId,
        localId,
        hostId: host,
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
    store.started(this.tell(app, await this.reachable(app, item.id), ask, localId));
  }

  /** The item as it stands once its chat is known to be there. */
  private async reachable(app: StoredApp, id: string): Promise<StoredItem> {
    const { store, roster } = this.o;
    const row = await roster.get(store.item(app.id, id).chatId);
    if (!row || row.status === 'deleted') throw new AppItemError(410, 'the chat is gone');
    return store.item(app.id, id);
  }

  private tell(app: StoredApp, item: StoredItem, words: Words, localId: string): StoredItem {
    const byUser = words.byUser === true;
    const sent = this.o.hostLink.send(surfaceOf(app), {
      type: 'chat.input',
      chatId: item.chatId,
      message: itemMessage(app, item, words.message),
      localId,
      // `reveal`: an archived chat takes it and starts again, as it would for the person's own.
      ...(byUser ? {} : { origin: 'machine' as const, reveal: true }),
    });
    if (!sent) throw new AppItemError(503, 'No host took the message');
    return this.o.store.sent(item, byUser);
  }
}
