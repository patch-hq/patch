// What this host was installed with, kept under the user's own ~/.patch.
//
// spec/10 § Host registration: "Re-running the installer on a host that is already registered
// re-uses what is already stored." That has to cover the host's settings too, not just its
// credential: a re-run invoked without, say, HTTPS_PROXY in its environment must not quietly
// rewrite the service unit without it. Anything named on the re-run wins; anything not
// named is what it already was.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { seedPatchStore } from '@patch/auth';
import { privateDir } from '@patch/wire/private-dir';
import { join } from 'node:path';
import { PLAIN_HTTP_OPT_IN } from '../serverAddress.js';
import type { JoinRelay } from './join.js';

/**
 * Host-level settings the host reads from its own environment (spec/11 § Env). They are
 * passed to the installer and written into the service unit, so the host has them on every
 * start without anyone editing the unit.
 */
export const PASSTHROUGH_ENV = [
  'WHISPER_LOCAL_SIDECAR_URL',
  'PARAKEET_MODEL_DIR',
  'PARAKEET_STREAMING_MODEL_DIR',
  'KOKORO_BACKEND',
  'KOKORO_SIDECAR_URL',
  'TZ',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  PLAIN_HTTP_OPT_IN,
] as const;

/** Also taken by the installer, but a login and not a setting: `writeMachineSettings` puts it in the host's own store. */
const CLAUDE_LOGIN = 'CLAUDE_CODE_OAUTH_TOKEN';

export function passThroughEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...PASSTHROUGH_ENV, CLAUDE_LOGIN]) {
    const v = env[key];
    if (v !== undefined && v !== '') out[key] = v;
  }
  return out;
}

export interface MachineSettings {
  serverUrl?: string;
  hostName?: string;
  env?: Record<string, string>;
  /** Set when the server is reached through a relay: the host dials a loopback bridge to it. */
  relay?: JoinRelay & { port: number };
}

export function machineSettingsPath(patchHome: string): string {
  return join(patchHome, 'machine.json');
}

export function readMachineSettings(patchHome: string): MachineSettings {
  const path = machineSettingsPath(patchHome);
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as MachineSettings;
}

/**
 * Keep what an install was given, and return the settings kept. A Claude login among them, named on
 * this run or stored by an earlier release, goes to the host's own store instead. A store that already
 * exists is left alone, so a host someone signed out stays signed out.
 */
export function writeMachineSettings<T extends MachineSettings>(patchHome: string, given: T): T {
  const { [CLAUDE_LOGIN]: login, ...env } = given.env ?? {};
  const settings = { ...given, env };
  privateDir(patchHome);
  if (login) {
    seedPatchStore({
      storePath: join(patchHome, 'claude-oauth.json'),
      env: { [CLAUDE_LOGIN]: login },
    });
  }
  writeFileSync(machineSettingsPath(patchHome), `${JSON.stringify(settings, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  return settings;
}
