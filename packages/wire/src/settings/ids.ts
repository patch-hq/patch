import { SETTINGS } from './entries/index.js';
import type { Platform } from './types.js';

export type SettingId = keyof typeof SETTINGS;

type Entries = typeof SETTINGS;

type Shown<Ps, P extends Platform> = Ps extends readonly Platform[]
  ? P extends Ps[number]
    ? true
    : P extends 'desktop'
      ? 'web' extends Ps[number]
        ? true
        : false
      : false
  : true;

/**
 * The ids of the custom and local entries an app has to draw, so its renderer
 * table can be typed `{ [K in CustomIdsFor<'web'>]: ComponentType }` and the
 * compiler reports a missing or an extra component.
 */
export type CustomIdsFor<P extends Platform> = {
  [K in SettingId]: Entries[K] extends { kind: 'custom' | 'local' }
    ? Shown<Entries[K] extends { platforms: infer Ps } ? Ps : undefined, P> extends true
      ? K
      : never
    : never;
}[SettingId];
