import type { CallRecord } from '@patch/wire';
import { VOICE_TOKEN_TTL_MS } from '@patch/auth';

/**
 * How long a direct call goes unheard-from before it is taken as abandoned. A
 * direct call ends with `POST /api/voice/direct/end`, but a phone that dies or a
 * killed app never sends it, and silence never ends a call (a hands-free line
 * sits open for hours), so the record outlives a long quiet and not a day.
 * Every request the call makes renews it.
 */
export const DIRECT_CALL_ABANDONED_MS = 24 * 60 * 60_000;

interface Held {
  surfaceId: string;
  chatId: string;
  callId?: string;
  /** When it stops counting: a direct call is renewed by each request, a session mint is fixed. */
  until: number;
}

export interface SurfaceCallsDeps {
  now(): number;
}

/**
 * Which calls each surface holds right now, for the server to hold a call-only
 * credential (spec/07 § Voice-only app → What its credential can do). Three
 * things say a surface holds a call on a chat: its direct call, from `start` to
 * `end`; the audio session it minted a token for, until the host announces the
 * call; and a call record the host keeps with that surface on the line (which
 * also follows a direct call that moved to another chat).
 */
export class SurfaceCalls {
  private readonly direct = new Map<string, Held>();
  private readonly sessions: Held[] = [];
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

  /** `POST /api/voice/direct/end`. */
  endDirect(surfaceId: string, chatId: string, callId?: string): void {
    this.direct.delete(SurfaceCalls.key(surfaceId, chatId));
    // A call that has moved is still kept under the chat it started on.
    for (const [key, held] of this.direct) {
      if (callId !== undefined && held.surfaceId === surfaceId && held.callId === callId) {
        this.direct.delete(key);
      }
    }
    this.changed(surfaceId);
  }

  /** `POST /api/voice/token`: an audio session is about to open on `chatId`. */
  noteSession(surfaceId: string, chatId: string): void {
    const now = this.deps.now();
    for (let i = this.sessions.length - 1; i >= 0; i--) {
      if (this.sessions[i]!.until <= now) this.sessions.splice(i, 1);
    }
    this.sessions.push({ surfaceId, chatId, until: now + VOICE_TOKEN_TTL_MS });
    this.changed(surfaceId);
  }

  /**
   * Whether `surfaceId` holds a direct call on `chatId` (and `callId`, when both
   * the call and the request name one). A request in a live call renews it.
   */
  holdsDirect(surfaceId: string, chatId: string, callId?: string): boolean {
    const now = this.deps.now();
    const held = this.direct.get(SurfaceCalls.key(surfaceId, chatId));
    if (held !== undefined && held.until > now) {
      if (callId === undefined || held.callId === undefined || held.callId === callId) {
        held.until = now + DIRECT_CALL_ABANDONED_MS;
        return true;
      }
    } else if (held !== undefined) {
      this.direct.delete(SurfaceCalls.key(surfaceId, chatId));
    }
    return this.recordFor(surfaceId, chatId, callId) !== undefined;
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
    for (const held of this.sessions) {
      if (held.surfaceId === surfaceId && held.until > now) chats.add(held.chatId);
    }
    for (const r of this.source()) {
      if (r.surfaceId === surfaceId && r.state !== 'ended') chats.add(r.chatId);
    }
    return chats;
  }

  /** Told which surface's calls changed, so a follow asked for too early can be taken up. */
  onChange(listener: (surfaceId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Call when the call records change. */
  recordsChanged(): void {
    this.followMoves();
    for (const r of this.source()) this.changed(r.surfaceId ?? undefined);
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
        this.direct.set(SurfaceCalls.key(held.surfaceId, r.chatId), { ...held, chatId: r.chatId });
        break;
      }
    }
  }

  private changed(surfaceId: string | undefined): void {
    if (surfaceId === undefined) return;
    for (const listener of this.listeners) listener(surfaceId);
  }
}
