import { launchdOps } from './launchd.js';
import { systemdOps } from './systemd.js';
import type { ServiceManager, ServiceOps } from './ops.js';

export * from './ops.js';
export * from './definition.js';
export { launchdOps, systemdOps };

export function opsFor(manager: ServiceManager): ServiceOps {
  return manager === 'launchd' ? launchdOps : systemdOps;
}
