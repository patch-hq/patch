// Pick this host's Screen control driver (spec/02 § Screen control).

import type { Logger } from 'pino';
import { createDarwinScreenDriver } from './darwin.js';
import type { ScreenDriver } from './driver.js';
import { createLinuxScreenDriver } from './linux/index.js';
import { createUnsupportedScreenDriver } from './none.js';

export function createScreenDriver(opts: {
  platform: NodeJS.Platform;
  logger: Logger;
  /** Where a driver may keep its own state (the Wayland portal's restore token). */
  stateDir: string;
  /** False while the mode is Disabled, so no system prompt is raised for a host that will not use it. */
  enabled: () => boolean;
}): ScreenDriver {
  const logger = opts.logger.child({ component: 'screen' });
  if (opts.platform === 'darwin') return createDarwinScreenDriver({ logger });
  if (opts.platform === 'linux')
    return createLinuxScreenDriver({ logger, stateDir: opts.stateDir, enabled: opts.enabled });
  return createUnsupportedScreenDriver(opts.platform);
}

export * from './driver.js';
export * from './errors.js';
export * from './service.js';
export { ScreenSession, type ScreenCall } from './session.js';
