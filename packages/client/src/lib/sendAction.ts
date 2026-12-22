import { errorCopy, type FailedVerb, type WireEvent } from '@patch/wire';
import { deliveryPlatform, platform } from '../platform.js';

/** Send a frame the user is waiting on. A failure is told, not swallowed; returns whether the frame went out. */
export function sendAction(what: FailedVerb, event: WireEvent): boolean {
  try {
    deliveryPlatform().send(event);
    return true;
  } catch (err) {
    platform().toast.error(errorCopy.failed(what), { detail: err as Error });
    return false;
  }
}
