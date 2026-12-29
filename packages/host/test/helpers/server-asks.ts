import type { WireEvent } from '@patch/wire';
import pino from 'pino';
import type { LinkDrop } from '../../src/linkDropCause.js';
import { createServerAsks } from '../../src/server-asks.js';

/** The host's one owner of asking the server, over a link that records what it sends and delivers answers by hand. */
export function serverAsksRig(
  o: {
    online?: boolean;
    ids?: string[];
    /** Called with each frame as the link takes it, for a test that answers from inside the send. */
    onSend?: (event: WireEvent) => void;
  } = {},
) {
  const sent: WireEvent[] = [];
  let online = o.online ?? true;
  let n = 0;
  const ids = o.ids ?? [];
  const asks = createServerAsks({
    link: { send: (e) => (sent.push(e), o.onSend?.(e)), isLinkOnline: () => online },
    logger: pino({ level: 'silent' }),
    idGenerator: () => ids[n++] ?? `req-${n}`,
  });
  return {
    asks,
    sent,
    /** An answer arrives on the link. */
    deliver: (event: Record<string, unknown>): void => asks.hear(event as unknown as WireEvent),
    setOnline: (value: boolean): void => void (online = value),
    /** The link drops: as the host's link says it did. */
    drop: (cause: LinkDrop['cause'] = 'unexplained'): void => {
      online = false;
      asks.gone({ at: Date.now(), cause, code: cause === 'unexplained' ? 1006 : 4000 });
    },
  };
}
