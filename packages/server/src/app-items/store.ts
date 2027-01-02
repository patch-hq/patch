// The apps connected to this account and the items they tied to chats, in one
// file, `<account folder>/app-items.json`, written atomically. A key is kept
// only as its hash. A file that cannot be read is never read as empty: every
// call is refused with the reason, and the file is left as it is.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AppItemState,
  AppPost,
  type AppItemTie,
  type AppPostBody,
  type ChatSummary,
  type ConnectedAppChange,
  type ConnectedAppCreate,
} from '@patch/wire';

export const APP_ITEMS_FILE = 'app-items.json';
/** The posts kept on an item; the oldest go first. */
export const POSTS_KEPT = 50;
const KEY_PREFIX = 'patchapp_';
const TOUCH_MS = 60_000;

const StoredApp = z.object({
  id: z.string(),
  name: z.string(),
  updateUrl: z.string().optional(),
  sendsAsUser: z.boolean().optional(),
  startsChats: z.boolean().optional(),
  usesA2a: z.boolean().optional(),
  keyHash: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().optional(),
});
export type StoredApp = z.infer<typeof StoredApp>;

const StoredItem = z.object({
  /** What the agent calls it: short, and unlike any other app's item. */
  ref: z.string(),
  appId: z.string(),
  /** The app's own id for it. */
  id: z.string(),
  chatId: z.string(),
  title: z.string(),
  url: z.string().optional(),
  posts: z.array(AppPost),
  /** When it was tied to the chat it is tied to; absent on one tied before this was kept. */
  tiedAt: z.number().optional(),
  /** Set when the app had its chat started: whether the first message has gone. */
  start: z.object({ sent: z.boolean() }).optional(),
  /** When the app last sent a message about it, and last sent the person's own words. */
  sentAt: z.number().optional(),
  answeredAt: z.number().optional(),
  /** Its state when its chat's computer was last there to say. */
  was: AppItemState.optional(),
});
export type StoredItem = z.infer<typeof StoredItem>;

const FileShape = z.object({
  version: z.literal(1),
  apps: z.array(StoredApp),
  items: z.array(StoredItem),
});
type FileShape = z.infer<typeof FileShape>;

export class AppItemError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Whether the last post still asks for something. `alone`: the chat has no other item. */
function asks(
  item: StoredItem,
  row: Pick<ChatSummary, 'lastUserActivity'>,
  alone: boolean,
): boolean {
  const last = item.posts.at(-1);
  if (!last || last.needs === null) return false;
  if ((item.answeredAt ?? 0) >= last.at) return false;
  // What the person types in the chat answers its one item; with several it does not say which.
  return !(alone && row.lastUserActivity > last.at);
}

const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex');

export class AppItemStore {
  private readonly path: string;
  private data: FileShape = { version: 1, apps: [], items: [] };
  private readonly problem: string | undefined;

  constructor(
    private readonly o: {
      dir: string;
      now: () => number;
      logger: { error(obj: object, msg: string): void };
    },
  ) {
    this.path = join(o.dir, APP_ITEMS_FILE);
    if (!existsSync(this.path)) return;
    try {
      this.data = FileShape.parse(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch (err) {
      this.problem = `${APP_ITEMS_FILE} could not be read: ${(err as Error).message.split('\n')[0]}`;
      o.logger.error({ path: this.path, err: (err as Error).message }, 'app items: unreadable');
    }
  }

  private readable(): FileShape {
    if (this.problem !== undefined) throw new AppItemError(503, this.problem);
    return this.data;
  }

  /** Commits a change: what is in memory is only ever what is on disk. */
  private write(next: FileShape): void {
    this.readable();
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flush: true });
    renameSync(tmp, this.path);
    this.data = next;
  }

  apps(): readonly StoredApp[] {
    return this.readable().apps;
  }

  addApp(input: ConnectedAppCreate): { app: StoredApp; key: string } {
    const { apps } = this.readable();
    if (apps.some((a) => a.name.toLowerCase() === input.name.toLowerCase())) {
      throw new AppItemError(409, `an app named ${input.name} is already connected`);
    }
    const key = KEY_PREFIX + randomBytes(32).toString('base64url');
    const app: StoredApp = {
      id: randomBytes(8).toString('hex'),
      ...input,
      keyHash: hashOf(key),
      createdAt: this.o.now(),
    };
    this.write({ ...this.data, apps: [...apps, app] });
    return { app, key };
  }

  /** Changes what a connected app may do. Its key and items stay as they are. */
  changeApp(id: string, change: ConnectedAppChange): StoredApp {
    const { apps } = this.readable();
    const held = apps.find((a) => a.id === id);
    if (!held) throw new AppItemError(404, `no connected app ${id}`);
    const app = { ...held, ...change };
    this.write({ ...this.data, apps: apps.map((a) => (a === held ? app : a)) });
    return app;
  }

  /** Ends the app's key and forgets its items. The chats are untouched. */
  removeApp(id: string): void {
    const { apps, items } = this.readable();
    if (!apps.some((a) => a.id === id)) throw new AppItemError(404, `no connected app ${id}`);
    this.write({
      ...this.data,
      apps: apps.filter((a) => a.id !== id),
      items: items.filter((i) => i.appId !== id),
    });
  }

  /** The app a key belongs to. */
  appOf(key: string | undefined): StoredApp | undefined {
    const { apps } = this.readable();
    if (key === undefined || !key.startsWith(KEY_PREFIX)) return undefined;
    const hash = hashOf(key);
    const app = apps.find((a) => a.keyHash === hash);
    if (!app) return undefined;
    const at = this.o.now();
    if (app.lastUsedAt === undefined || at - app.lastUsedAt > TOUCH_MS) {
      const used = { ...app, lastUsedAt: at };
      this.write({ ...this.data, apps: apps.map((a) => (a === app ? used : a)) });
      return used;
    }
    return app;
  }

  items(appId: string): StoredItem[] {
    return this.readable().items.filter((i) => i.appId === appId);
  }

  find(appId: string, id: string): StoredItem | undefined {
    return this.readable().items.find((i) => i.appId === appId && i.id === id);
  }

  item(appId: string, id: string): StoredItem {
    const item = this.find(appId, id);
    if (!item) throw new AppItemError(404, `no item ${id}`);
    return item;
  }

  itemsOfChat(chatId: string): StoredItem[] {
    return this.readable().items.filter((i) => i.chatId === chatId);
  }

  /** Whether the app that started this chat tells the person about it itself. A file that cannot be read keeps nothing quiet. */
  isQuiet(chatId: string): boolean {
    return this.data.items.some((i) => i.chatId === chatId && i.start !== undefined);
  }

  /** The chat's posts that still ask the person for something. A file that cannot be read has none. */
  waitingPosts(row: Pick<ChatSummary, 'chatId' | 'lastUserActivity'>): AppPost[] {
    const items = this.data.items.filter((i) => i.chatId === row.chatId);
    return items.filter((i) => asks(i, row, items.length === 1)).flatMap((i) => i.posts.slice(-1));
  }

  tie(appId: string, id: string, { chatId, title, url }: AppItemTie): StoredItem {
    const held = this.find(appId, id);
    const { url: _url, start, was, ...kept } = held ?? this.untied(appId, id);
    const sameChat = held?.chatId === chatId;
    const item: StoredItem = {
      ...kept,
      ...(sameChat ? {} : { tiedAt: this.o.now() }),
      chatId,
      title,
      ...(url !== undefined ? { url } : {}),
      // Both are about the chat it was tied to.
      ...(start !== undefined && sameChat ? { start } : {}),
      ...(was !== undefined && sameChat ? { was } : {}),
    };
    this.replace(held, item);
    return item;
  }

  /** Ties an item to the chat about to be started for it, before anything is sent. */
  tieNew(appId: string, id: string, tie: AppItemTie): StoredItem {
    const item: StoredItem = {
      ...this.untied(appId, id),
      ...tie,
      tiedAt: this.o.now(),
      start: { sent: false },
    };
    this.replace(undefined, item);
    return item;
  }

  /** Keeps the person's answers on the post they are to. */
  answered(item: StoredItem, post: AppPost): StoredItem {
    const next = { ...item, posts: item.posts.map((p) => (p.id === post.id ? post : p)) };
    this.replace(item, next);
    return next;
  }

  /** The first message of the chat started for it has gone. */
  started(item: StoredItem): void {
    if (item.start) this.replace(item, { ...item, start: { sent: true } });
  }

  private untied(appId: string, id: string): Omit<StoredItem, 'chatId' | 'title'> {
    return { ref: randomBytes(4).toString('hex'), appId, id, posts: [] };
  }

  /** Ties an item for a job, which names the app as the person did. */
  tieFor(appName: string, id: string, tie: AppItemTie): StoredItem {
    const app = this.apps().find((a) => a.name.toLowerCase() === appName.toLowerCase());
    if (!app) throw new AppItemError(404, `no connected app named ${appName}`);
    return this.tie(app.id, id, tie);
  }

  untie(appId: string, id: string): void {
    const item = this.item(appId, id);
    this.write({ ...this.data, items: this.data.items.filter((i) => i !== item) });
  }

  /** A message about the item was sent to its chat. */
  sent(item: StoredItem, byUser: boolean): StoredItem {
    const at = this.o.now();
    const next: StoredItem = {
      ...item,
      sentAt: at,
      ...(byUser ? { answeredAt: at } : {}),
      was: 'active',
    };
    this.replace(item, next);
    return next;
  }

  /** Remembers the state its chat gave it, for while the chat's computer is away. */
  seen(item: StoredItem, state: AppItemState): void {
    if (item.was !== state) this.replace(item, { ...item, was: state });
  }

  /** Keeps an agent's post on the item it named, or on the chat's only one. */
  post(
    chatId: string,
    { item: ref, needs, decisions, ...parts }: AppPostBody,
  ): { item: StoredItem; post: AppPost } {
    const items = this.itemsOfChat(chatId);
    if (items.length === 0) {
      throw new AppItemError(
        404,
        'No app has tied an item to this chat, so there is nowhere to post.',
      );
    }
    const named = ref === undefined ? items : items.filter((i) => i.ref === ref);
    if (named.length !== 1) {
      const list = items.map((i) => `${i.ref} (${i.title})`).join(', ');
      throw new AppItemError(
        400,
        `${ref === undefined ? 'Say which `item` this is about' : `This chat has no item ${ref}`}: ${list}`,
      );
    }
    const held = named[0]!;
    const post: AppPost = {
      id: randomBytes(8).toString('hex'),
      at: this.o.now(),
      ...parts,
      needs: needs ?? decisions?.map((d) => d.question).join('\n') ?? null,
      ...(decisions ? { decisions: decisions.map((d, i) => ({ id: `d${i + 1}`, ...d })) } : {}),
    };
    const item = { ...held, posts: [...held.posts, post].slice(-POSTS_KEPT) };
    this.replace(held, item);
    return { item, post };
  }

  private replace(held: StoredItem | undefined, item: StoredItem): void {
    const { items } = this.readable();
    this.write({
      ...this.data,
      items: held ? items.map((i) => (i === held ? item : i)) : [...items, item],
    });
  }
}
