// What makes a write to a route marked for the device check one that gives agents more than they have (spec/10 §
// Device check). A write that only takes something away needs no check.

import {
  isWiderModeOn,
  permissionModeForProviders,
  PROVIDERS,
  SCREEN_MODES,
  type HarnessId,
  type PermissionMode,
  type ScreenMode,
  type SharedSettings,
} from '@patch/wire';
import { ACCESS_SETTINGS, SETTING_GROUPS, type Level } from '@patch/wire/access';

export interface Now {
  settings: SharedSettings;
  /** What a computer last reported; undefined before it has. */
  screenMode(hostId: string): ScreenMode | undefined;
}

export type Widening = (
  req: { body: unknown; params: Readonly<Record<string, string>> },
  now: Now,
) => boolean;

const field = (body: unknown, name: string): unknown =>
  body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined;

/** A value the list does not have ranks below everything: the write is refused later, and takes nothing. */
const rank = (order: readonly string[], value: unknown): number =>
  typeof value === 'string' ? order.indexOf(value) : -1;

const widerMode = (provider: string, to: unknown, now: PermissionMode | undefined): boolean => {
  const harness = PROVIDERS.find((p) => p.id === provider)?.id as HarnessId | undefined;
  if (harness === undefined || typeof to !== 'string') return false;
  const was = now ?? permissionModeForProviders('auto', [harness]);
  return isWiderModeOn(harness, to as PermissionMode, was);
};

/** A settings write that gives an agent more: a group more open, or a permission mode with more freedom. */
export const settingsWiden: Widening = ({ body }, { settings }) => {
  const access = field(body, 'agentAccess');
  const modes = field(body, 'permissionModes');
  const one = field(body, 'permissionModeDefault');
  return (
    (field(body, 'outsideContent') === 'settings' && settings.outsideContent !== 'settings') ||
    SETTING_GROUPS.some(
      (group) =>
        rank(ACCESS_SETTINGS, field(access, group)) >
        rank(ACCESS_SETTINGS, settings.agentAccess[group]),
    ) ||
    Object.entries((modes ?? {}) as Record<string, unknown>).some(([provider, mode]) =>
      widerMode(provider, mode, settings.permissionModes[provider]),
    ) ||
    (one !== undefined &&
      PROVIDERS.some(({ id }) => widerMode(id, one, settings.permissionModes[id])))
  );
};

/** Screen control moved towards letting agents use the screen unasked. A computer that has not reported counts as on. */
export const screenModeWidens: Widening = ({ body, params }, { screenMode }) =>
  rank(SCREEN_MODES_LEAST_FIRST, field(body, 'mode')) >
  rank(SCREEN_MODES_LEAST_FIRST, screenMode(params['hostId'] ?? '') ?? 'enabled');

const SCREEN_MODES_LEAST_FIRST: readonly string[] = [...SCREEN_MODES].reverse();

/** An answer at a level that changes a setting (all agents, a job), which needs the check whatever the request is. */
export const levelWidens = (level: Level | undefined): boolean =>
  level === 'all-agents' || level === 'job';

/** Letting a job or subscription use the account's settings. */
export const grantsJob: Widening = ({ body }) => field(body, 'full') === true;
