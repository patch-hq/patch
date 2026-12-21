import type { HistoryLedger, WireEvent } from '@patch/wire';
import { platform } from '../platform.js';

/** How long changes to the followed set are gathered before the server is told. */
export const FOLLOW_SYNC_MS = 300;
const FEED_POS_KEY = 'patch.feedPos';

/** Chat ids a feature wants followed: the chat open, chats it holds, chats that just arrived. */
export type FollowSource = () => Iterable<string>;

/**
 * The account feed (spec/03 § Account feed): after every connect the server is told the last feed position
 * this device holds and every chat it follows with the position held in each, and again whenever the set
 * changes. Features contribute ids; the feed knows nothing of what they are.
 */
export class Feed {
  private followed: Set<string> | null = null;
  private readonly sources: FollowSource[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly ledger: HistoryLedger,
    private readonly link: { isOpen(): boolean; send(event: WireEvent): void },
  ) {}

  addSource(source: FollowSource): void {
    this.sources.push(source);
  }

  /** Followed ids the server was last told, or null before the feed resumed on this socket. */
  held(): ReadonlySet<string> | undefined {
    return this.followed ?? undefined;
  }

  /** A new socket has been told nothing. */
  reset(): void {
    this.followed = null;
  }

  resume(): void {
    const ids = this.ids();
    const follow = this.list(ids);
    this.ledger.noteFollow(ids);
    this.followed = ids;
    const after = this.loadPos();
    this.link.send({ type: 'feed.resume', ...(after !== null ? { after } : {}), follow });
  }

  /** Coalesce changes into one check. */
  schedule(): void {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.sync();
    }, FOLLOW_SYNC_MS);
  }

  /** Tell the server when the followed set changed; `feed.follow` replaces it. */
  sync(): void {
    const followed = this.followed;
    if (followed === null || !this.link.isOpen()) return;
    const ids = this.ids();
    if (ids.size === followed.size && [...ids].every((id) => followed.has(id))) return;
    const follow = this.list(ids);
    this.ledger.dropWatch(ids);
    this.ledger.noteFollow([...ids].filter((id) => !followed.has(id)));
    this.followed = ids;
    this.link.send({ type: 'feed.follow', follow });
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.followed = null;
  }

  /** A frame that carries a feed position moves the held one forward only. */
  notePosition(event: WireEvent): void {
    if (
      (event.type === 'chat.state' || event.type === 'chat.spawned') &&
      event.feedPos !== undefined
    )
      this.notePos(event.feedPos);
  }

  /** The server holds nothing this device can continue from: continue from where the feed is now. */
  reloaded(feedPos: number): void {
    this.savePos(feedPos);
  }

  private ids(): Set<string> {
    const ids = new Set<string>();
    for (const source of this.sources) for (const id of source()) ids.add(id);
    return ids;
  }

  private list(ids: Iterable<string>): Array<{ chatId: string; after: number }> {
    return [...ids].map((chatId) => ({ chatId, after: this.ledger.cursor(chatId) }));
  }

  private notePos(pos: number): void {
    const held = this.loadPos();
    if (held === null || pos > held) this.savePos(pos);
  }

  private loadPos(): number | null {
    const raw = platform().storage.getString(FEED_POS_KEY);
    if (raw === undefined) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  private savePos(pos: number): void {
    platform().storage.set(FEED_POS_KEY, String(pos));
  }
}
