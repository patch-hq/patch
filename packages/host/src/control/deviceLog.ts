import type { FastifyInstance } from 'fastify';
import { deviceLog } from '@patch/wire/control';
import type { DeviceLogPuller } from '../deviceLog.js';
import { refuse } from './errors.js';
import { asks, type RouteKit } from './kit.js';

export interface DeviceLogDeps {
  deviceLogs: DeviceLogPuller;
}

/** `patch logs pull`: a paired device's developer log, saved on this host. */
export function registerDeviceLog(app: FastifyInstance, kit: RouteKit, deps: DeviceLogDeps): void {
  kit.route(
    app,
    deviceLog,
    asks(({ body: { device, since } }) => ({
      uses: [
        {
          action: 'computer.diagnostics',
          subject: {
            what: `Pull the developer log of device ${device}${since !== undefined ? ` for the last ${since}` : ''}`,
          },
        },
      ],
      value: { device, since },
      run: async () => {
        try {
          return await deps.deviceLogs.pull(device, since);
        } catch (err) {
          throw refuse(502, 'device_log_unavailable', (err as Error).message);
        }
      },
    })),
  );
}
