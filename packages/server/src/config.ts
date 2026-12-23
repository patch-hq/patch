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

/** What the environment says, checked and nothing else: no file is made or written. */
export interface EnvConfig {
  port: number;
  host: string;
  socketPath?: string;
  /** The folder `PATCH_DATA_DIR` names, which exists; null when it is unset. */
  dataDir: string | null;
  relayUrl?: string;
  requestRetentionDays: number;
}

/**
 * An explicit value that cannot be used stops the boot. The installer's check reads the config through this,
 * so it answers as the boot would, and what it says is shown in Settings: it names a setting, never its value.
 */
export function readEnvConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  const port = Number(env.PORT ?? '3970');
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('Invalid PORT: not a whole number above zero');
  }
  const host = env.HOST ?? '0.0.0.0';
  const socketPath = env.PATCH_SOCKET || undefined;
  if (socketPath !== undefined && !isAbsolute(socketPath)) {
    throw new Error('PATCH_SOCKET must be an absolute path');
  }

  const dataDir = env.PATCH_DATA_DIR || null;
  if (dataDir !== null) {
    if (!existsSync(dataDir)) {
      throw new Error(
        `PATCH_DATA_DIR=${dataDir} does not exist (refusing to silently create a directory you named).`,
      );
    }
    if (!statSync(dataDir).isDirectory()) {
      throw new Error(`PATCH_DATA_DIR=${dataDir} is not a directory.`);
    }
  }

  const relayUrl = env.PATCH_RELAY_URL;
  if (relayUrl !== undefined && !/^wss?:\/\//.test(relayUrl)) {
    throw new Error('PATCH_RELAY_URL must be a ws:// or wss:// address');
  }
  if (socketPath !== undefined && relayUrl) {
    throw new Error(
      'PATCH_SOCKET cannot be combined with PATCH_RELAY_URL: the relay tunnel needs a TCP port.',
    );
  }
  const retentionEnv = env.PATCH_WEBHOOK_REQUEST_RETENTION_DAYS;
  const requestRetentionDays = retentionEnv === undefined ? 30 : Number(retentionEnv);
  if (!Number.isInteger(requestRetentionDays) || requestRetentionDays < 1) {
    throw new Error('PATCH_WEBHOOK_REQUEST_RETENTION_DAYS must be a whole number of days');
  }
  return {
    port,
    host,
    ...(socketPath ? { socketPath } : {}),
    dataDir,
    ...(relayUrl ? { relayUrl } : {}),
    requestRetentionDays,
  };
}

export function loadConfig(opts: LoadConfigOptions = {}): ServerConfig {
  const env = readEnvConfig();
  const { port, host, socketPath, relayUrl } = env;
  let dataDir = env.dataDir;
  if (dataDir === null) {
    if (opts.allowEphemeralDataDir) {
      dataDir = mkdtempSync(join(tmpdir(), 'patch-server-data-'));
    } else {
      dataDir = join(defaultServerHome(), 'data');
      mkdirSync(dataDir, { recursive: true });
    }
  }
  return {
    port,
    host,
    webhooks: { requestRetentionDays: env.requestRetentionDays },
    ...(socketPath ? { socketPath } : {}),
    internalToken: internalTokenFor(dataDir),
    dataDir,
    edge: loadTrustedProxy(dataDir, { port, ...(socketPath ? { socketPath } : {}) }),
    ...(relayUrl ? { relayUrl } : {}),
  };
}
