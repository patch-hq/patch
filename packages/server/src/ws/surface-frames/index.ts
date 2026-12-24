import {
  encode,
  isHostAddressedSurfaceEvent,
  sentBy,
  CLOSE_MALFORMED_FRAME,
  VOICE_APP_FORBIDDEN,
  voiceAppMaySend,
  WireEvent,
} from '@patch/wire';
import type { Logger } from 'pino';
import { serverClose, type ConnectedSurface } from '../../areas/connections.js';
import type { Registry } from '../../registry.js';
import { callFrames, type CallFrameDeps } from './calls.js';
import { chatFrames, type ChatFrameDeps } from './chat.js';
import { queueFrames } from './queue.js';
import { feedFrames, refollowVoiceApp, type FeedFrameDeps } from './feed.js';
import { hostFrames, type HostFrameDeps } from './hosts.js';
import { storeFrames, type StoreFrameDeps } from './stores.js';
import { surfaceFrames, type SurfaceFrameDeps } from './surface.js';
import { sendControlError, type FrameTable, type Handler, type Verdict } from './table.js';

/** How a frame came out: taken, or why it was not. */
type Answer = Verdict | { refused: string } | null;

export type SurfaceFramesDeps = SurfaceFrameDeps &
  ChatFrameDeps &
  FeedFrameDeps &
  StoreFrameDeps &
  HostFrameDeps &
  CallFrameDeps & { registry: Pick<Registry, 'isRegisteredHost' | 'registeredHostIds'> };

/** The handler of each frame type a surface may send (`EVENT_DIRECTIONS`). */
export function surfaceFrameTable(deps: SurfaceFramesDeps): FrameTable {
  return {
    ...surfaceFrames(deps),
    ...chatFrames(deps),
    ...queueFrames(deps),
    ...feedFrames(deps),
    ...storeFrames(deps),
    ...hostFrames(deps),
    ...callFrames(deps),
  };
}

/** How many finished change ids are remembered. A resend arrives within a drop of the socket, so the newest are the ones that matter. */
const DONE_KEPT = 2000;

export class SurfaceFrames {
  private readonly handlers: Map<string, Handler>;
  /** Changes answered done, by account and id: a resend of one (its answer lost with a socket) is answered done, not done twice. */
  private readonly done = new Set<string>();
  /** Changes being handled, by the same key: a copy that arrives meanwhile (a resend over a new socket) waits for this one's answer. */
  private readonly running = new Map<string, Promise<Answer>>();

  constructor(private readonly deps: SurfaceFramesDeps) {
    this.handlers = new Map(Object.entries(surfaceFrameTable(deps)) as [string, Handler][]);
  }

  /**
   * One frame the server fails to handle is that frame's failure, logged with
   * its type. Thrown from the socket's message handler it exited the server, and
   * the surface resending the same frame on reconnect did it again.
   */
  /** Take up what a voice-app surface asked to follow, now that its calls have changed. */
  readonly refollow = (conn: ConnectedSurface): void => {
    if (conn.surfaceKind !== 'voice-app') return;
    refollowVoiceApp(this.deps, conn);
  };

  readonly handle = (conn: ConnectedSurface, event: WireEvent, log: Logger): void => {
    void this.run(conn, event, log).then((answer) => {
      if (event.type !== 'change') return;
      conn.socket.send(
        encode({
          type: 'change.result',
          id: event.id,
          ...(answer === null
            ? { outcome: 'done' }
            : typeof answer === 'string'
              ? { outcome: answer }
              : { outcome: 'refused', message: answer.refused }),
        }),
      );
    });
  };

  /** Handles one frame; resolves with how it came out. Nothing throws out of it. */
  private async run(conn: ConnectedSurface, event: WireEvent, log: Logger): Promise<Answer> {
    try {
      return await this.dispatch(conn, event, log);
    } catch (err) {
      log.error(
        { err, type: event.type, surfaceId: conn.surfaceId },
        'ws: handling a surface frame failed',
      );
      return { refused: `${event.type} failed on the server` };
    }
  }

  /** A change is its frame, handled as the bare frame is and answered once it has been. A change inside a change is refused. */
  private async change(
    conn: ConnectedSurface,
    event: Extract<WireEvent, { type: 'change' }>,
    log: Logger,
  ): Promise<Answer> {
    const inner = WireEvent.safeParse(event.event);
    if (!inner.success || inner.data.type === 'change' || !sentBy('surface', inner.data.type)) {
      return { refused: `not a frame this server takes: ${event.event.type}` };
    }
    const key = `${conn.accountId}\0${event.id}`;
    if (this.done.has(key)) return null;
    const first = this.running.get(key);
    if (first) return first;
    const handling = this.run(conn, inner.data, log);
    this.running.set(key, handling);
    const answer = await handling;
    this.running.delete(key);
    if (answer === null) {
      this.done.add(key);
      if (this.done.size > DONE_KEPT) this.done.delete(this.done.values().next().value!);
    }
    return answer;
  }

  private async dispatch(conn: ConnectedSurface, event: WireEvent, log: Logger): Promise<Answer> {
    if (event.type === 'change') return this.change(conn, event, log);
    const slog = log.child({
      accountId: conn.accountId,
      surfaceId: conn.surfaceId,
      ...('chatId' in event && typeof event.chatId === 'string' ? { chatId: event.chatId } : {}),
    });

    // Patch Voice sends calls and presence only (spec/07 § Voice-only app). Anything else
    // is dropped with a named error; the socket stays open so the call goes on.
    if (conn.surfaceKind === 'voice-app' && !voiceAppMaySend(event.type)) {
      slog.warn({ type: event.type }, 'voice-only app refused: frame not allowed');
      sendControlError(
        conn,
        VOICE_APP_FORBIDDEN.error,
        VOICE_APP_FORBIDDEN.message,
        'chatId' in event && typeof event.chatId === 'string' ? event.chatId : 'pending-spawn',
      );
      return { refused: VOICE_APP_FORBIDDEN.message };
    }

    // A frame that names a host this account has not registered is refused before
    // anything is allocated or relayed: relaying it would hand the work to whichever
    // host is attached, which is the wrong filesystem the moment there are two.
    // Gated by type, so a type that is not valid surface→server at all is still
    // closed as a bad frame rather than answered with a host error.
    const addressed = isHostAddressedSurfaceEvent(event.type)
      ? (event as { hostId?: unknown }).hostId
      : undefined;
    if (typeof addressed === 'string' && !this.deps.registry.isRegisteredHost(addressed)) {
      slog.warn(
        { type: event.type, hostId: addressed, known: this.deps.registry.registeredHostIds() },
        'host-addressed frame rejected: unregistered hostId',
      );
      const chatId =
        'chatId' in event && typeof event.chatId === 'string' ? event.chatId : 'pending-spawn';
      conn.socket.send(
        encode({
          type: 'chat.error',
          chatId,
          error: {
            code: 'host_not_registered',
            message: `no host registered with hostId: ${addressed}`,
          },
        }),
      );
      return { refused: `no host registered with hostId: ${addressed}` };
    }

    if (!sentBy('surface', event.type)) {
      slog.warn({ type: event.type }, 'rejecting surface→server frame of disallowed type');
      serverClose(conn.socket, CLOSE_MALFORMED_FRAME, 'frame type not valid surface→server');
      return { refused: 'frame type not valid surface→server' };
    }
    const handler = this.handlers.get(event.type);
    if (!handler) throw new Error(`no handler for surface frame type ${event.type}`);
    const run = async (): Promise<Verdict | void> => handler(event as never, conn, slog);
    // Handlers read the chat's row (its host, its status) synchronously. A registered chat the server has
    // not loaded yet (after a restart) is loaded first, in arrival order: the row's own write lane serialises
    // the read, so frames for one chat keep their order.
    const chatId = 'chatId' in event && typeof event.chatId === 'string' ? event.chatId : undefined;
    const verdict =
      chatId === undefined || this.deps.chatState.held(chatId) !== undefined
        ? await run()
        : await this.deps.chatState.open(chatId).then(run);
    return verdict ?? null;
  }
}
