// Where the trusted-proxy setting comes from: `PATCH_TRUSTED_PROXY` when set,
// else the choice this server recorded in its data directory. A server that
// finds the installer's Caddy in front of it records `x-forwarded-for` itself,
// so an installed server never has every caller sharing the proxy's address.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TRUSTED_PROXIES, type TrustedProxy } from './caller.js';

const SETTING_FILE = 'trusted-proxy';
/** Written by the installer when it puts Caddy in front of the server. */
export const INSTALLER_CADDYFILE = '/etc/patch/Caddyfile';

export interface TrustedProxySetting {
  /** Undefined: nothing has been set, and no proxy this server recognises is in front of it. */
  trustedProxy?: TrustedProxy;
  /** The proxy config this start recognised and recorded the setting from. */
  adoptedFrom?: string;
}

function parse(value: string, source: string): TrustedProxy {
  if ((TRUSTED_PROXIES as readonly string[]).includes(value)) return value as TrustedProxy;
  throw new Error(`${source} must be one of ${TRUSTED_PROXIES.join(', ')}; got "${value}"`);
}

/** True when the installer's Caddyfile proxies to where this server listens. */
function installerCaddyInFront(
  caddyfile: string,
  listen: { socketPath?: string; port: number },
): boolean {
  let text: string;
  try {
    text = readFileSync(caddyfile, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EACCES') return false;
    throw err;
  }
  const upstream = listen.socketPath ? `unix/${listen.socketPath}` : `127.0.0.1:${listen.port}`;
  return text.split('\n').some((line) => line.trim() === `reverse_proxy ${upstream}`);
}

export function loadTrustedProxy(
  dataDir: string,
  listen: { socketPath?: string; port: number },
  env: NodeJS.ProcessEnv = process.env,
  caddyfile: string = INSTALLER_CADDYFILE,
): TrustedProxySetting {
  const fromEnv = env.PATCH_TRUSTED_PROXY;
  if (fromEnv !== undefined) return { trustedProxy: parse(fromEnv, 'PATCH_TRUSTED_PROXY') };
  const path = join(dataDir, SETTING_FILE);
  if (existsSync(path)) return { trustedProxy: parse(readFileSync(path, 'utf8').trim(), path) };
  if (!installerCaddyInFront(caddyfile, listen)) return {};
  // Caddy discards a client's own X-Forwarded-For and writes the peer it saw.
  writeFileSync(`${path}.tmp`, 'x-forwarded-for\n', { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
  return { trustedProxy: 'x-forwarded-for', adoptedFrom: caddyfile };
}
