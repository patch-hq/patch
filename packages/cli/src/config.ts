// CLI configuration loader.
//
// Reads ~/.patch/config.json (server URL, default folder, voice prefs) and
// falls back to the host's machine.json serverUrl, and allows env overrides via PATCH_SERVER_URL / PATCH_HOST_SOCKET.
// NO FALLBACKS: a malformed config crashes loud.

import { addBridgeKeyToFetch } from '@patch/wire/bridge-key';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { startedByChat } from './chatProcess.js';

export interface PatchConfig {
  serverUrl: string;
  defaultFlags?: string[];
  defaultFolder?: string;
  voice?: { enabled?: boolean };
}

export interface ResolvedConfig {
  serverUrl: string;
  /** A chat started this command: it calls as that chat, through the host, and holds no key of the person's. */
  inChat: boolean;
  hostSocket: string | null;
  hostBearer: string | null;
  defaultFlags: string[];
  defaultFolder: string | null;
  configHome: string;
}

export function configHomeDir(): string {
  const home = process.env.PATCH_HOME;
  const cfg = process.env.PATCH_CONFIG_DIR;
  if (home && home.length > 0 && cfg && cfg.length > 0 && home !== cfg) {
    throw new Error(
      'set only one of PATCH_HOME / PATCH_CONFIG_DIR (they are aliases; got different values)',
    );
  }
  const override = home || cfg;
  if (override && override.length > 0) return override;
  return join(homedir(), '.patch');
}

export function configFilePath(): string {
  return join(configHomeDir(), 'config.json');
}

export function identityFilePath(): string {
  return join(configHomeDir(), 'identity.key');
}

export function credentialFilePath(): string {
  return join(configHomeDir(), 'credential.jwt');
}

/** Where an older CLI kept the origin of the server that issued the credential. */
export function credentialServerPath(): string {
  return join(configHomeDir(), 'credential.server');
}

/** Whether `url` is an address on this machine, so nothing sent to it crosses a network. */
export function isThisMachine(url: string): boolean {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
}

/**
 * Mirrors the host's `defaultSocketPath`: `<home>/host.sock` on Unix, a named
 * pipe keyed by the home on Windows. The two must agree, so the host test and
 * the CLI test pin the same value.
 */
export function defaultHostSocketPath(platform: NodeJS.Platform = process.platform): string {
  const home = configHomeDir();
  if (platform !== 'win32') return join(home, 'host.sock');
  const id = createHash('sha256').update(home.toLowerCase()).digest('hex').slice(0, 12);
  return `\\\\.\\pipe\\patch-host-${id}`;
}

/**
 * Where the running host keeps this run's local key — beside the socket,
 * under the host user's own `~/.patch` (spec/02 § Control IPC). The fixed
 * path is what makes it findable without a discovery step.
 */
export function defaultLocalKeyPath(): string {
  return join(configHomeDir(), 'local.key');
}

/** Load and resolve config, applying env overrides. */
export function loadConfig(chatAbove: () => boolean = startedByChat): ResolvedConfig {
  let fileConfig: Partial<PatchConfig> = {};
  const path = configFilePath();
  if (existsSync(path)) {
    const raw = readFileSync(path, 'utf8');
    fileConfig = JSON.parse(raw) as Partial<PatchConfig>;
    if (typeof fileConfig !== 'object' || fileConfig === null) {
      throw new Error(`config: ${path} is not an object`);
    }
  }

  // Empty env counts as unset, like every other override here. A value that
  // is present but empty/invalid in the file, or invalid in the env, throws.
  const envServer = process.env.PATCH_SERVER_URL;
  let serverUrl: string;
  let serverUrlSource: string;
  if (envServer !== undefined && envServer.length > 0) {
    serverUrl = envServer;
    serverUrlSource = 'PATCH_SERVER_URL';
  } else if (fileConfig.serverUrl !== undefined) {
    serverUrl = fileConfig.serverUrl;
    serverUrlSource = `serverUrl in ${path}`;
  } else {
    // A host with no config.json is still connected to a server: the host
    // installer records it in machine.json. No hardcoded default.
    const machinePath = join(configHomeDir(), 'machine.json');
    const machineUrl = existsSync(machinePath)
      ? (JSON.parse(readFileSync(machinePath, 'utf8')) as { serverUrl?: unknown }).serverUrl
      : undefined;
    if (typeof machineUrl !== 'string' || machineUrl.length === 0) {
      throw new Error(
        `config: no server URL configured. Set PATCH_SERVER_URL, serverUrl in ${path}, or serverUrl in ${machinePath}`,
      );
    }
    serverUrl = machineUrl;
    serverUrlSource = `serverUrl in ${machinePath}`;
  }
  try {
    new URL(serverUrl);
  } catch {
    throw new Error(
      `config: invalid server URL ${JSON.stringify(serverUrl)} from ${serverUrlSource}`,
    );
  }

  // Host socket auto-detection: env override > default path if it exists
  // and is reachable as a socket.
  const envSocket = process.env.PATCH_HOST_SOCKET;
  let hostSocket: string | null = null;
  if (envSocket && envSocket.length > 0) {
    hostSocket = envSocket;
  } else {
    const defaultPath = defaultHostSocketPath();
    // A Windows named pipe stats as something other than a socket.
    if (
      existsSync(defaultPath) &&
      (process.platform === 'win32' || statSync(defaultPath).isSocket())
    ) {
      hostSocket = defaultPath;
    }
  }

  // Inside a chat the host has put that chat's token in the environment, and
  // the CLI calls as the chat. Anywhere else it is a person's terminal: the
  // host mints `local.key` and writes it beside the socket, and the CLI reads
  // it from that file (spec/02 § Control IPC). A host gives an empty one to what
  // it starts for a chat that can no longer act.
  let hostBearer: string | null = process.env.PATCH_CHAT_BEARER || null;
  const inChat = hostBearer !== null;
  if (!inChat) {
    if (process.env.PATCH_CHAT_BEARER !== undefined || chatAbove()) {
      throw new Error(
        'config: this command was started by a chat but has no token for it in PATCH_CHAT_BEARER, so it cannot call as that chat, and only a person may use the keys kept here. The token was dropped, or the chat is archived, gone or on another computer',
      );
    }
    const keyPath = defaultLocalKeyPath();
    if (existsSync(keyPath)) {
      const value = readFileSync(keyPath, 'utf8').trim();
      // An empty file means a rotation is mid-flight or the host is gone.
      // Leaving it null makes the socket call fail with a clear 401 rather
      // than sending an empty bearer that reads as a bug elsewhere.
      hostBearer = value.length > 0 ? value : null;
    }
  }

  // A host that reaches its server through a relay has the bridge as its server address.
  addBridgeKeyToFetch(configHomeDir());

  return {
    serverUrl,
    inChat,
    hostSocket,
    hostBearer,
    defaultFlags: fileConfig.defaultFlags ?? [],
    defaultFolder: fileConfig.defaultFolder ?? null,
    configHome: configHomeDir(),
  };
}
