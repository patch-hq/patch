// The sign-in, as the app's own pages reach it (spec/10 § On the desktop): the
// credential they send and signatures by the device key, over the page's bridge.
// Neither is in a page's storage, which is a readable folder on disk.

import type { WebContents } from 'electron';
import type { DeviceKey } from './device-key';
import type { IpcRegistry } from './ipc-registry';

export function servePageSignIn(
  ipc: Pick<IpcRegistry, 'sync' | 'on'>,
  held: {
    credential: string | null;
    deviceKey: DeviceKey;
    /** Whether `message` is a proof made for now, which is all a page has signed. */
    maySign(message: string): boolean;
    /** What the next launch hands its pages: a credential, or null once signed out. */
    save(credential: string | null): void;
    pages(): Pick<WebContents, 'send'>[];
  },
): void {
  let { credential } = held;
  ipc.sync('patch:credential', 'app', () => credential);
  ipc.sync('patch:device-key', 'app', () => held.deviceKey.publicKey);
  ipc.sync('patch:device-key:sign', 'app', (_e, message) => {
    // The device check signs with this key too, after the system's own window (check.ts).
    if (typeof message === 'string' && !message.startsWith('patch-check') && held.maySign(message))
      return held.deviceKey.sign(message);
    console.error('[patch] a page asked for a signature on what is not a proof for now');
    return null;
  });
  ipc.on('patch:credential:save', 'app', (e, next: unknown) => {
    if (next !== null && !(typeof next === 'string' && /^[A-Za-z0-9._-]+$/.test(next))) {
      throw new Error('patch:credential:save expects a credential, or null');
    }
    if (next === credential) return;
    credential = next;
    held.save(next);
    // Told that it changed, not what to: each page asks, and only the app's own are answered.
    for (const page of held.pages()) if (page !== e.sender) page.send('patch:credential:changed');
  });
}
