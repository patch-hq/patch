import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEVICE_LOG_SINCE } from '@patch/wire/control';
import type { ServerApiRpc } from './accountsClient.js';
import { sensitiveIn, throwIfSensitive, type Asking } from './permission/asking.js';

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;

/** `2h` as the epoch ms that long before `now`; no `since` is the whole log. */
export function sinceToMs(since: string | undefined, now: number): number {
  if (since === undefined) return 0;
  if (!DEVICE_LOG_SINCE.test(since)) throw new Error(`since is a count and a unit: 30m, 2h, 7d`);
  return Math.max(
    0,
    now - Number(since.slice(0, -1)) * UNIT_MS[since.slice(-1) as 'm' | 'h' | 'd'],
  );
}

export interface DeviceLogPuller {
  pull(
    device: string,
    /** The start of the window, epoch ms: fixed once, so asking again with an approval is the same request. */
    sinceMs: number,
    asker?: { chatId?: string } & Asking,
  ): Promise<{ device: string; path: string; lines: number }>;
}

/**
 * Ask the server for a paired device's developer log and keep it under
 * `<patchHome>/logs/devices/<device>/`. The server refuses while developer
 * logging is off, or when the device is offline or silent; that is passed on as is.
 */
export function createDeviceLogPuller(deps: {
  serverApi: ServerApiRpc;
  patchHome: string;
  now?: () => number;
}): DeviceLogPuller {
  const now = deps.now ?? Date.now;
  return {
    async pull(device, sinceMs, asker) {
      const answer = await deps.serverApi({
        method: 'POST',
        path: '/api/devices/log-pull',
        body: { device, sinceMs },
        ...asker,
      });
      throwIfSensitive(sensitiveIn(answer));
      const body = answer.body as
        | { device?: string; content?: string; message?: string }
        | undefined;
      if (answer.status !== 200 || body?.content === undefined || body.device === undefined) {
        throw new Error(body?.message ?? `the Patch server refused (status ${answer.status})`);
      }
      const dir = join(
        deps.patchHome,
        'logs',
        'devices',
        body.device.replace(/[^A-Za-z0-9._-]/g, '_'),
      );
      mkdirSync(dir, { recursive: true });
      const path = join(dir, `${new Date(now()).toISOString().replace(/[:.]/g, '-')}.jsonl`);
      writeFileSync(path, body.content);
      return { device: body.device, path, lines: body.content.split('\n').filter(Boolean).length };
    },
  };
}
