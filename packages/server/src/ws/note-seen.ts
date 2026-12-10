import type { Logger } from 'pino';
import type { Registry } from '../registry.js';

/** Note a device was heard from. A time that cannot be saved is logged, never thrown. */
export function noteSeen(
  deps: { logger: Logger; registry: Pick<Registry, 'touchSurface'> },
  surfaceId: string,
): void {
  const unsaved = deps.registry.touchSurface(surfaceId);
  if (unsaved) {
    deps.logger.error(
      { surfaceId, err: unsaved.message },
      'ws-hub: could not save when this device was last used',
    );
  }
}
