import type { FastifyInstance } from 'fastify';
import { deviceLog } from '@patch/wire/control';
import type { DeviceLogPuller } from '../deviceLog.js';
import { refuse } from './errors.js';
import type { RouteKit } from './kit.js';

export interface DeviceLogDeps {
  deviceLogs: DeviceLogPuller;
}

/** `patch logs pull` and `patch_device_log`: a paired device's developer log, saved on this host. */
export function registerDeviceLog(app: FastifyInstance, kit: RouteKit, deps: DeviceLogDeps): void {
  kit.route(app, deviceLog, async ({ body }) => {
    try {
      return await deps.deviceLogs.pull(body.device, body.since);
    } catch (err) {
      throw refuse(502, 'device_log_unavailable', (err as Error).message);
    }
  });
}
