// Server config (spec/01 § Starting with no settings). A server starts with
// NOTHING set: the port, the data directory and the diagnostics token all have
// a home of their own, and a secret the server needs it makes itself — into the
// data directory, the first time it starts. Anything that
// IS set is taken at its word: an explicit value that cannot be used (a data
// directory that does not exist, a token that is too short) stops the boot
// rather than being quietly replaced by a default.

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { loadTrustedProxy, type TrustedProxySetting } from './edge/trusted-proxy.js';

export interface ServerConfig {
  port: number;
  host: string;
  /** When set, listen on this Unix socket instead of port/host. */
  socketPath?: string;
  /**
   * Guards the dev-only diagnostic routes (`PATCH_INTERNAL_TOKEN`). It stays on
   * the server: nothing is signed with it and it is never sent to a host.
   */
  internalToken: string;
  /** Directory for the persistent registry.json. */
  dataDir: string;
  /**
   * A relay to be reachable through (`PATCH_RELAY_URL`, spec/10 § Relay). Unset
   * for a server with a public address of its own.
   */
  relayUrl?: string;
  /** Which proxy header names the caller (`PATCH_TRUSTED_PROXY`, edge/trusted-proxy.ts). */
  edge: TrustedProxySetting;
  webhooks?: {
    /** Days a request to a webhook stays in its log (`PATCH_WEBHOOK_REQUEST_RETENTION_DAYS`, default 30). */
    requestRetentionDays: number;
  };
}

export interface LoadConfigOptions {
  /**
   * If `true`, an unset `PATCH_DATA_DIR` becomes a throwaway temporary directory
   * instead of the install home's `data/`. Strictly for tests.
   */
  allowEphemeralDataDir?: boolean;
}

/** Where the server keeps its state when nothing says otherwise. */
export function defaultServerHome(env: NodeJS.ProcessEnv = process.env): string {
  // `HOME` first: `os.homedir()` reads the process's own environment block,
  // which a change to `process.env` inside a worker thread does not reach.
  return env['PATCH_SERVER_HOME'] || join(env['HOME'] || homedir(), '.patch-server');
}

const TOKEN_FILE = 'internal.token';
const MIN_TOKEN_LENGTH = 16;

/**
 * The diagnostics token: `PATCH_INTERNAL_TOKEN` when set, else the one in the
 * data directory, made on the first start. `wx` so two servers starting on one
 * data directory cannot each write a different one.
 */
function internalTokenFor(dataDir: string): string {
  const fromEnv = process.env.PATCH_INTERNAL_TOKEN;
  if (fromEnv !== undefined) {
    if (fromEnv.length < MIN_TOKEN_LENGTH) {
      throw new Error(
        `PATCH_INTERNAL_TOKEN is set but only ${fromEnv.length} chars (need >=${MIN_TOKEN_LENGTH}). Refusing to start.`,
      );
    }
    return fromEnv;
  }
  const path = join(dataDir, TOKEN_FILE);
  if (!existsSync(path)) {
    try {
      writeFileSync(path, randomBytes(24).toString('hex'), { mode: 0o600, flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  const token = readFileSync(path, 'utf8').trim();
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new Error(
      `${path} is not a token (${token.length} chars, need >=${MIN_TOKEN_LENGTH}). Delete it to have the server make a new one.`,
    );
  }
  return token;
}

export function loadConfig(opts: LoadConfigOptions = {}): ServerConfig {
  const port = Number(process.env.PORT ?? '3970');
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }
  const host = process.env.HOST ?? '0.0.0.0';
  const socketPath = process.env.PATCH_SOCKET || undefined;
  if (socketPath !== undefined && !isAbsolute(socketPath)) {
    throw new Error(`PATCH_SOCKET must be an absolute path, got ${socketPath}`);
  }

  const dataDirEnv = process.env.PATCH_DATA_DIR;
  let dataDir: string;
  if (dataDirEnv) {
    if (!existsSync(dataDirEnv)) {
      throw new Error(
        `PATCH_DATA_DIR=${dataDirEnv} does not exist (refusing to silently create a directory you named).`,
      );
    }
    if (!statSync(dataDirEnv).isDirectory()) {
      throw new Error(`PATCH_DATA_DIR=${dataDirEnv} is not a directory.`);
    }
    dataDir = dataDirEnv;
  } else if (opts.allowEphemeralDataDir) {
    dataDir = mkdtempSync(join(tmpdir(), 'patch-server-data-'));
  } else {
    dataDir = join(defaultServerHome(), 'data');
    mkdirSync(dataDir, { recursive: true });
  }

  const relayUrl = process.env.PATCH_RELAY_URL;
  if (relayUrl !== undefined && !/^wss?:\/\//.test(relayUrl)) {
    throw new Error(`PATCH_RELAY_URL must be a ws:// or wss:// address, got ${relayUrl}`);
  }
  if (socketPath !== undefined && relayUrl) {
    throw new Error(
      'PATCH_SOCKET cannot be combined with PATCH_RELAY_URL: the relay tunnel needs a TCP port.',
    );
  }
  const retentionEnv = process.env.PATCH_WEBHOOK_REQUEST_RETENTION_DAYS;
  const requestRetentionDays = retentionEnv === undefined ? 30 : Number(retentionEnv);
  if (!Number.isInteger(requestRetentionDays) || requestRetentionDays < 1) {
    throw new Error(
      `PATCH_WEBHOOK_REQUEST_RETENTION_DAYS must be a whole number of days, got ${retentionEnv}`,
    );
  }
  return {
    port,
    host,
    webhooks: { requestRetentionDays },
    ...(socketPath ? { socketPath } : {}),
    internalToken: internalTokenFor(dataDir),
    dataDir,
    edge: loadTrustedProxy(dataDir, { port, ...(socketPath ? { socketPath } : {}) }),
    ...(relayUrl ? { relayUrl } : {}),
  };
}
