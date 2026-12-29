// The device check, as the app's own pages reach it (spec/10 § Device check): a status that
// never asks, and a signature after the system's own window. The page's text is held to a
// shape here, and only the app's own trusted pages may call.

import type { DeviceKey } from './device-key';
import type { IpcRegistry } from './ipc-registry';
import { checkMessage, checkTitle } from './check-message';
import type { CheckBackend } from './check-backend';
import { checkKeyFile, macCheck, runHelper } from './check-mac';
import { linuxCheck, policyInstalled, runCommand, selfProcess } from './check-linux';

export function checkBackend(env: {
  platform: NodeJS.Platform;
  userData: string;
  /** Where the Mac helper is; read when first used. */
  helper: () => string;
  deviceKey: () => DeviceKey;
}): CheckBackend {
  if (env.platform === 'darwin') {
    return macCheck({
      run: (op, request) => runHelper(env.helper())(op, request),
      keyFile: checkKeyFile(env.userData),
    });
  }
  if (env.platform === 'linux') {
    return linuxCheck({
      run: runCommand,
      policyInstalled,
      self: selfProcess,
      deviceKey: env.deviceKey,
    });
  }
  return {
    kind: 'ed25519',
    status: () => Promise.resolve('unsupported'),
    sign: () => Promise.reject(new Error('The device check is not available on this computer.')),
  };
}

export function serveCheck(ipc: Pick<IpcRegistry, 'handle'>, backend: CheckBackend): void {
  let open = false;
  ipc.handle('patch:check:status', 'app', () => backend.status());
  ipc.handle('patch:check:sign', 'app', async (_e, message: unknown, what: unknown) => {
    const text = checkMessage(message);
    const title = checkTitle(what);
    if (open) throw new Error('A check is already open. Answer it first.');
    open = true;
    try {
      return await backend.sign(text, title);
    } finally {
      open = false;
    }
  });
}
