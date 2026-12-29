// The sign-in, as the app's own pages reach it (spec/10 § On the desktop): the
// credential they send and signatures by the device key, over the page's bridge.
// Neither is in a page's storage, which is a readable folder on disk.

import type { WebContents } from 'electron';
import type { DeviceKey } from './device-key';
import type { IpcRegistry } from './ipc-registry';

export function servePageSignIn(
  ipc: Pick<IpcRegistry, 'sync' | 'on'>,
  held: {
    credential: string;
    deviceKey: DeviceKey;
    /** Remember a credential for the next launch. */
    save(credential: string): void;
    pages(): Pick<WebContents, 'send'>[];
  },
): void {
  let credential: string | null = held.credential;
  ipc.sync('patch:credential', 'app', () => credential);
  ipc.sync('patch:device-key', 'app', () => held.deviceKey.publicKey);
  ipc.sync('patch:device-key:sign', 'app', (_e, message) => held.deviceKey.sign(String(message)));
  ipc.on('patch:credential:save', 'app', (e, next: unknown) => {
    if (next !== null && !(typeof next === 'string' && /^[A-Za-z0-9._-]+$/.test(next))) {
      throw new Error('patch:credential:save expects a credential, or null');
    }
    if (next === credential) return;
    credential = next;
    if (next !== null) held.save(next);
    // Told that it changed, not what to: each page asks, and only the app's own are answered.
    for (const page of held.pages()) if (page !== e.sender) page.send('patch:credential:changed');
  });
}
