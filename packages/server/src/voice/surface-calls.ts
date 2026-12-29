import type { CallRecord } from '@patch/wire';

/**
 * How long a direct call goes unheard-from before it is taken as abandoned. A
 * direct call ends with `POST /api/voice/direct/end`, but a phone that dies or a
 * killed app never sends it, and silence never ends a call (a hands-free line
 * sits open for hours), so the record outlives a long quiet and not a day.
 * Every request the call makes renews it.
 */
export const DIRECT_CALL_ABANDONED_MS = 24 * 60 * 60_000;

/**
 * How long a moved direct call's old chat still counts as its own. A request sent before the device
 * heard of the move names that chat, and refusing it would lose what the user just said.
 */
export const DIRECT_CALL_LEFT_MS = 10_000;

interface Held {
  surfaceId: string;
  chatId: string;
  callId?: string;
  /** When it stops counting: each request the call makes renews it. */
  until: number;
  /** The chats a direct call has moved off, and when. */
  left?: ReadonlyMap<string, number>;
}

export interface SurfaceCallsDeps {
  now(): number;
}

/**
 * Which calls each surface holds right now, for the server to hold a call-only
 * credential (spec/07 § Voice-only app → What its credential can do). Three
 * things say a surface holds a call on a chat: its direct call, from `start` to
 * `end`; an audio session it has open; and a call record the host keeps with that surface on the line (which
 * also follows a direct call that moved to another chat).
 */
export class SurfaceCalls {
  private readonly direct = new Map<string, Held>();
  private readonly sessions = new Set<{ surfaceId: string; chatId: string }>();
  /** The surfaces with a call record when they last changed: one whose record has gone is told too. */
  private onRecord = new Set<string>();
  private readonly listeners = new Set<(surfaceId: string) => void>();

  private source: () => readonly CallRecord[] = () => [];

  constructor(private readonly deps: SurfaceCallsDeps) {}

  /** Where the hosts' call records are read from (the call relay, once it is built). */
  readRecordsFrom(source: () => readonly CallRecord[]): void {
    this.source = source;
  }

  private static key(surfaceId: string, chatId: string): string {
    return `${surfaceId}\u0000${chatId}`;
  }

  /** `POST /api/voice/direct/start`. */
  startDirect(surfaceId: string, chatId: string, callId: string): void {
    this.direct.set(SurfaceCalls.key(surfaceId, chatId), {
      surfaceId,
      chatId,
      callId,
      until: this.deps.now() + DIRECT_CALL_ABANDONED_MS,
    });
    this.changed(surfaceId);
  }

  /**
   * `POST /api/voice/direct/end`: whether the surface held the call, which it holds no longer. A
   * device that hung up before it heard of a move names a chat the call has left, however long ago.
   */
  endDirect(surfaceId: string, chatId: string, callId?: string): boolean {
    const held =
      this.heldOn(surfaceId, chatId, callId, Infinity) ?? this.recordFor(surfaceId, chatId, callId);
    if (held === undefined) return false;
    // A start that arrived after the move holds the same call a second time.
    for (const [key, h] of this.direct) {
      const same = h.surfaceId === surfaceId && h.callId === held.callId;
      if (same) this.direct.delete(key);
    }
    this.changed(surfaceId);
    return true;
  }

  /** An audio session opened on `chatId`; call what it returns when its socket closes. */
  openSession(surfaceId: string, chatId: string): () => void {
    const session = { surfaceId, chatId };
    this.sessions.add(session);
    this.changed(surfaceId);
    return () => {
      if (this.sessions.delete(session)) this.changed(surfaceId);
    };
  }

  /**
   * Whether `surfaceId` holds a direct call on `chatId` (and `callId`, when both
   * the call and the request name one). A request in a live call renews it.
   */
  holdsDirect(surfaceId: string, chatId: string, callId?: string): boolean {
    const held = this.heldOn(surfaceId, chatId, callId, DIRECT_CALL_LEFT_MS);
    if (held !== undefined) {
      held.until = this.deps.now() + DIRECT_CALL_ABANDONED_MS;
      return true;
    }
    return this.recordFor(surfaceId, chatId, callId) !== undefined;
  }

  /** The surface's direct call that is on `chatId`, or moved off it less than `leftMs` ago. */
  private heldOn(
    surfaceId: string,
    chatId: string,
    callId: string | undefined,
    leftMs: number,
  ): Held | undefined {
    const now = this.deps.now();
    for (const [key, held] of this.direct) if (held.until <= now) this.direct.delete(key);
    const own = [...this.direct.values()].filter(
      (h) =>
        h.surfaceId === surfaceId &&
        (callId === undefined || h.callId === undefined || h.callId === callId),
    );
    return (
      own.find((h) => h.chatId === chatId) ??
      own.find((h) => now - (h.left?.get(chatId) ?? -Infinity) < leftMs)
    );
  }

  private recordFor(surfaceId: string, chatId: string, callId?: string): CallRecord | undefined {
    return this.source().find(
      (r) =>
        r.surfaceId === surfaceId &&
        r.chatId === chatId &&
        r.state !== 'ended' &&
        (callId === undefined || r.callId === callId),
    );
  }

  /** The chats `surfaceId` holds a live call on. */
  chatsHeldBy(surfaceId: string): Set<string> {
    const now = this.deps.now();
    const chats = new Set<string>();
    for (const held of this.direct.values()) {
      if (held.surfaceId === surfaceId && held.until > now) chats.add(held.chatId);
    }
    for (const session of this.sessions) {
      if (session.surfaceId === surfaceId) chats.add(session.chatId);
    }
    for (const r of this.source()) {
      if (r.surfaceId === surfaceId && r.state !== 'ended') chats.add(r.chatId);
    }
    return chats;
  }

  /** Told which surface's calls changed, so what it follows keeps to the chats it is calling. */
  onChange(listener: (surfaceId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Call when the call records change. */
  recordsChanged(): void {
    this.followMoves();
    const now = new Set(this.source().flatMap((r) => (r.surfaceId ? [r.surfaceId] : [])));
    for (const surfaceId of new Set([...this.onRecord, ...now])) this.changed(surfaceId);
    this.onRecord = now;
  }

  /**
   * A direct call that changed chat is held on the one it is on now. Its record says so only until it
   * ends, and the device reports the end, with what the call used, after that.
   */
  private followMoves(): void {
    for (const r of this.source()) {
      for (const [key, held] of this.direct) {
        if (held.callId !== r.callId || held.surfaceId !== r.surfaceId) continue;
        if (held.chatId === r.chatId) continue;
        this.direct.delete(key);
        this.direct.set(SurfaceCalls.key(held.surfaceId, r.chatId), {
          ...held,
          chatId: r.chatId,
          left: new Map(held.left).set(held.chatId, this.deps.now()),
        });
        break;
      }
    }
  }

  private changed(surfaceId: string): void {
    for (const listener of this.listeners) listener(surfaceId);
  }
}
