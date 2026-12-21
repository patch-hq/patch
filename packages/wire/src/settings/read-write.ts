// Reading and writing a generic entry against SharedSettings. A nested path
// writes its whole parent object, merged over what is there, because the
// server takes objects such as `autoJobs` and `agentIdentity` whole.

import type { SharedSettings } from '../events.js';
import type { GenericEntry, SettingPath } from './types.js';

export function readPath(s: SharedSettings, path: SettingPath): unknown {
  let node: unknown = s;
  for (const key of path.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** The patch that sets `path` to `value`: the top-level key, whole. */
export function writePath(
  s: SharedSettings,
  path: SettingPath,
  value: unknown,
): Partial<SharedSettings> {
  const keys = path.split('.');
  const build = (node: unknown, rest: readonly string[]): unknown => {
    const [key, ...tail] = rest;
    if (key === undefined) return value;
    const base = node !== null && typeof node === 'object' ? (node as Record<string, unknown>) : {};
    return { ...base, [key]: build(base[key], tail) };
  };
  const [top = ''] = keys;
  const patch = build(s, keys) as Record<string, unknown>;
  return { [top]: patch[top] } as Partial<SharedSettings>;
}

/** The value an entry shows: the saved one, or its default while the key is absent. */
export function readValue(entry: GenericEntry, s: SharedSettings): unknown {
  const saved = readPath(s, entry.path);
  return saved === undefined ? ('default' in entry ? entry.default : undefined) : saved;
}

export function writeValue(
  entry: GenericEntry,
  s: SharedSettings,
  value: unknown,
): Partial<SharedSettings> {
  return writePath(s, entry.path, value);
}
