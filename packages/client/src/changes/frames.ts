// A change that is a frame on the socket (stop, model, settings, an answer): it goes as `change {id, event}` and is
// done when the server answers `change.result` for that id. A server that does not say it takes changes is sent the
// bare frame, as before, and the change is done once sent. The answer comes to the connection that asked, so a
// socket that drops first leaves the change held for the link, to be sent again under the same id.

import { TryLater } from '@patch/outbox';
import type { ChangeResultEvent, WireEvent } from '@patch/wire';
import { NOT_CONNECTED_MESSAGE } from '../connection/connection.js';
import { deliveryPlatform } from '../platform.js';
import { untilConnected } from '../rest/hold.js';

interface Waiter {
  done(): void;
  fail(e: Error): void;
}

const waiting = new Map<string, Waiter>();
let serverTakesChanges = false;

export const changeFrames = {
  /** What the server's greeting said: whether it takes `change`. */
  takesChanges(on: boolean): void {
    serverTakesChanges = on;
  },

  async send(id: string, event: WireEvent, signal: AbortSignal): Promise<void> {
    await untilConnected(signal);
    try {
      if (!serverTakesChanges) {
        // An older server reads no `turnId`, and refuses a frame that carries one.
        const { turnId: _turn, ...bare } = event as WireEvent & { turnId?: string };
        deliveryPlatform().send(bare as WireEvent);
        return;
      }
      const answered = new Promise<void>((done, fail) => {
        waiting.set(id, { done, fail });
        signal.addEventListener(
          'abort',
          () => {
            waiting.delete(id);
            fail(signal.reason);
          },
          { once: true },
        );
      });
      deliveryPlatform().send({ type: 'change', id, event });
      await answered;
    } catch (e) {
      waiting.delete(id);
      if ((e as Error).message === NOT_CONNECTED_MESSAGE) throw new TryLater('link');
      throw e;
    }
  },

  /** The server's answer to a change. */
  result(event: ChangeResultEvent): void {
    const waiter = waiting.get(event.id);
    if (!waiter) return;
    waiting.delete(event.id);
    // `stale` is that what the change meant has already come about or passed: nothing is owed.
    if (event.outcome === 'done' || event.outcome === 'stale') waiter.done();
    else if (event.outcome === 'later') waiter.fail(new TryLater('host'));
    else waiter.fail(new Error(event.message));
  },

  /** The socket closed: what waits for an answer will not get one, and goes again when the link is back. */
  dropped(): void {
    for (const waiter of [...waiting.values()]) waiter.fail(new TryLater('link'));
    waiting.clear();
  },
};
