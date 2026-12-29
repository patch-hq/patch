import type { FastifyInstance } from 'fastify';
import { deviceLog } from '@patch/wire/control';
import { sinceToMs, type DeviceLogPuller } from '../deviceLog.js';
import { askingChat } from './caller.js';
import { Refusal, refuse } from './errors.js';
import { serverDecides, type RouteKit } from './kit.js';

export interface DeviceLogDeps {
  deviceLogs: DeviceLogPuller;
}

/** `patch logs pull`: a paired device's developer log, saved on this host. */
export function registerDeviceLog(app: FastifyInstance, kit: RouteKit, deps: DeviceLogDeps): void {
  kit.route(
    app,
    deviceLog,
    serverDecides(async ({ body: { device, since }, req, attempt }) => {
      const sinceMs = sinceToMs(since, Date.now());
      try {
        return await attempt((asking) =>
          deps.deviceLogs.pull(device, sinceMs, { ...askingChat(req), ...asking }),
        );
      } catch (err) {
        if (err instanceof Refusal) throw err;
        throw refuse(502, 'device_log_unavailable', (err as Error).message);
      }
    }),
  );
}
