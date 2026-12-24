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
  /** A change that is now or never: a host that is not reachable refuses it rather than holding it. */
  live?: true;
}

const waiting = new Map<string, Waiter>();
/** What waits for the host to say it has it (an answer's echo), by the request it names. */
const echoing = new Map<string, Waiter>();
let serverTakesChanges = false;

export const changeFrames = {
  /** What the server's greeting said: whether it takes `change`. */
  takesChanges(on: boolean): void {
    serverTakesChanges = on;
  },

  async send(
    id: string,
    event: WireEvent,
    signal: AbortSignal,
    opts: { live?: true } = {},
  ): Promise<void> {
    await untilConnected(signal);
    try {
      if (!serverTakesChanges) {
        // An older server reads no `turnId`, and refuses a frame that carries one.
        const { turnId: _turn, ...bare } = event as WireEvent & { turnId?: string };
        deliveryPlatform().send(bare as WireEvent);
        return;
      }
      const answered = new Promise<void>((done, fail) => {
        waiting.set(id, { done, fail, ...opts });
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
    else if (event.outcome === 'later')
      waiter.fail(
        waiter.live
          ? new Error('The host is not connected, so that did not reach it')
          : new TryLater('host'),
      );
    else waiter.fail(new Error(event.message));
  },

  /** Wait until the host echoes `requestId`: for an answer, that is when it is done. */
  awaitEcho(requestId: string, signal: AbortSignal): Promise<void> {
    const echoed = new Promise<void>((done, fail) => {
      echoing.set(requestId, { done, fail });
      signal.addEventListener(
        'abort',
        () => {
          echoing.delete(requestId);
          fail(signal.reason);
        },
        { once: true },
      );
    });
    // Whoever waits sees a refusal; one that comes before it is waited on is not an unhandled rejection.
    echoed.catch(() => undefined);
    return echoed;
  },

  /** The host echoed `requestId`. False when nothing here was waiting on it. */
  echoed(requestId: string): boolean {
    const waiter = echoing.get(requestId);
    if (!waiter) return false;
    echoing.delete(requestId);
    waiter.done();
    return true;
  },

  /** The socket closed: what waits for an answer will not get one, and goes again when the link is back. */
  dropped(): void {
    for (const waiter of [...waiting.values(), ...echoing.values()])
      waiter.fail(new TryLater('link'));
    waiting.clear();
    echoing.clear();
  },
};
