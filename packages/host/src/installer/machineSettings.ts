// What this host was installed with, kept under the user's own ~/.patch.
//
// spec/10 § Host registration: "Re-running the installer on a host that is already registered
// re-uses what is already stored." That has to cover the host's settings too, not just its
// credential: a re-run invoked without, say, HTTPS_PROXY in its environment must not quietly
// rewrite the service unit without it. Anything named on the re-run wins; anything not
// named is what it already was.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  'CLAUDE_CODE_OAUTH_TOKEN',
  'TZ',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
] as const;

/** Passed-through variables that are credentials, kept out of the unit file. */
export const SECRET_ENV = ['CLAUDE_CODE_OAUTH_TOKEN'] as const;

export function passThroughEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV) {
    const v = env[key];
    if (v !== undefined && v !== '') out[key] = v;
  }
  return out;
}

export interface MachineSettings {
  serverUrl?: string;
  internalToken?: string;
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

export function writeMachineSettings(patchHome: string, settings: MachineSettings): void {
  mkdirSync(patchHome, { recursive: true });
  writeFileSync(machineSettingsPath(patchHome), `${JSON.stringify(settings, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

/** Derive the WebSocket URL the host dials from the server's HTTP URL. */
export function wsUrlFor(serverUrl: string): string {
  const u = new URL(serverUrl);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws`;
  return u.toString();
}

/**
 * The voice-session secret this install may reuse: one named on the command
 * line, else the stored one, but only for the server it came from and only when
 * no pairing code was given. A host pointed at another server, or paired again
 * with a code, takes the secret that server hands over: keeping the old one
 * leaves every voice token the new server mints failing as "signature mismatch".
 */
export function storedSecretFor(
  args: { internalToken?: string | undefined; code?: string | undefined },
  stored: { internalToken?: string | undefined; serverUrl?: string | undefined },
  serverUrl: string,
): string | undefined {
  if (args.internalToken !== undefined) return args.internalToken;
  if (args.code !== undefined) return undefined;
  return sameServer(stored.serverUrl, serverUrl) ? stored.internalToken : undefined;
}

function sameServer(a: string | undefined, b: string): boolean {
  return a !== undefined && a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
}
