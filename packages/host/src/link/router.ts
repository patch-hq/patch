import { isHostAddressedSurfaceEvent, type WireEvent } from '@patch/wire';
import type { Logger } from 'pino';

export type Sender = (event: WireEvent) => void;
type FrameType = WireEvent['type'];
export type Handler<T extends FrameType = FrameType> = (
  event: Extract<WireEvent, { type: T }>,
  send: Sender,
) => unknown;

/** Frame type to handler. A handler that returns a promise is awaited by the link; return nothing to leave slow work running. */
export type FrameTable = { [T in FrameType]?: Handler<T> };

/** One handler for several frame types. */
export function rows<T extends FrameType>(types: readonly T[], handler: Handler<T>): FrameTable {
  return Object.fromEntries(types.map((type) => [type, handler]));
}

/** The same table with every handler left running rather than awaited. */
export function detach(table: FrameTable): FrameTable {
  return Object.fromEntries(
    Object.entries(table).map(([type, handler]) => [
      type,
      (event: never, send: Sender) => {
        void (handler as Handler)(event, send);
      },
    ]),
  );
}

export interface FrameTables {
  /** Frames a handler takes whatever they say about hosts. */
  open: FrameTable;
  /** Frames that carry a `hostId` and are acted on only when it names this host. */
  hostScoped: FrameTable;
}

/**
 * The one place an inbound server frame is routed. A frame naming another host
 * is refused before any handler sees it: obeying it would spawn a chat, edit a
 * registry or open a shell on the wrong host.
 */
export class FrameRouter {
  #tables: FrameTables | undefined;

  constructor(
    private readonly hostId: string,
    private readonly logger: Logger,
    private readonly onMisaddressed: (event: WireEvent, addressedTo: string, send: Sender) => void,
  ) {}

  attach(tables: FrameTables): void {
    if (this.#tables !== undefined) throw new Error('FrameRouter: attach() called twice');
    this.#tables = tables;
  }

  readonly route = async (event: WireEvent, send: Sender): Promise<void> => {
    if (this.#tables === undefined) throw new Error('FrameRouter used before attach()');
    const scoped = this.#tables.hostScoped[event.type] as Handler | undefined;
    const addressed =
      scoped || isHostAddressedSurfaceEvent(event.type)
        ? (event as { hostId?: unknown }).hostId
        : undefined;
    if (typeof addressed === 'string' && addressed !== this.hostId) {
      this.logger.warn(
        { frameType: event.type, addressedTo: addressed, selfHostId: this.hostId },
        'host-scoped frame addressed to another host; dropping',
      );
      this.onMisaddressed(event, addressed, send);
      return;
    }
    const handler = scoped ?? (this.#tables.open[event.type] as Handler | undefined);
    if (!handler) {
      this.logger.debug({ type: event.type }, 'link: no handler for frame type');
      return;
    }
    await handler(event, send);
  };
}
