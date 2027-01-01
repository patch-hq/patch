import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { markHidden, type ScreenMode } from '@patch/wire';
import { CheckDevices } from '../check/devices.js';
import { CheckGate } from '../check/gate.js';
import { checkGuard } from '../check/guard.js';
import { JoinRequests } from '../check/requests.js';
import type { SharedSettingsService } from '../shared-settings/index.js';
import type { CoreArea } from './core.js';

export interface CheckArea {
  gate: CheckGate;
  devices: CheckDevices;
  requests: JoinRequests;
  labelOf: (surfaceId: string) => string;
  log: Logger;
}

/** The device check before an approval (spec/10 § Device check): what decides it, and the devices that can give it. */
export function buildCheckArea(
  app: FastifyInstance,
  core: CoreArea,
  settings: SharedSettingsService,
): CheckArea {
  const { registry, hostLink, connections, now } = core;
  const log = core.log.child({ component: 'check' });
  const devices = new CheckDevices(
    join(core.accountDir, 'check-devices.json'),
    (surfaceId) => registry.isSurfaceRevoked(surfaceId),
    log,
  );
  const modes = new Map<string, ScreenMode | undefined>();
  const unwatch = hostLink.onEvent((event) => {
    if (event.type === 'host.host') modes.set(event.hostId, event.screenMode);
  });
  app.addHook('onClose', async () => unwatch());
  const labelOf = (surfaceId: string): string =>
    markHidden(registry.getSurface(surfaceId)?.label ?? surfaceId);
  const gate = new CheckGate({
    now,
    accountId: () => registry.getAccount()?.accountId,
    computerUseOn: () => settings.current().experimentalComputerUse,
    hostModes: () =>
      [...new Set([...registry.listedHostIds(), ...hostLink.onlineHostIds()])].map((id) =>
        modes.get(id),
      ),
    labelOf,
    devices,
    log,
  });
  core.internalCallers.check = checkGuard(gate, () => ({
    settings: settings.current(),
    screenMode: (hostId) => modes.get(hostId),
  }));
  const requests = new JoinRequests(now, (id, outcome) =>
    connections.sendToAll({ type: 'check.device_resolved', id, outcome }),
  );
  return { gate, devices, requests, labelOf, log };
}
