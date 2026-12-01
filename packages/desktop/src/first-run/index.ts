// The first-run machinery, as one bundle the Electron main process loads
// (scripts/bundle-first-run.mjs → dist/first-run.cjs). It is bundled rather than
// compiled with the rest of the shell because it uses packages that are ES
// modules (the relay, the wire), which the shell's CommonJS main process cannot
// `require`.

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSaved, welcomeUrl, writeSaved, type SavedConnection } from './connection.js';

export { welcomeUrl };
import { launchPatch, type Launch, type SetupUi } from './launch.js';
import { APP_BUNDLE_ID } from '../app-id.js';
import { readPrefs } from '../keep-running.js';
import { freePort, startLocalServer, startLocalService } from './local-server.js';
import { serviceControl, type ServiceControl } from './server-service.js';
import { bringUpLocal } from './setup-local.js';

export type { Launch, SetupUi };

export interface FirstRunEnv {
  /** Electron's `userData` directory. */
  userData: string;
  /** The user's home, for the host installer. */
  home: string;
  /** The app's `resources` directory, where the server release and host builds ride. */
  resources: string;
  /** The app's own Node: the executable that runs the server with `ELECTRON_RUN_AS_NODE`. */
  execPath: string;
  /** The relay a phone reaches this Mac's server through. */
  relayUrl: string;
  /** What servers call this app in their device lists. */
  label: string;
  /** This computer's fixed identity (`machine-id.ts`). */
  deviceId: string;
  ui: SetupUi;
  /** The shell's own host installer (`local-host.ts`). */
  installHost(
    origin: string,
    code: string,
    name?: string,
  ): Promise<{ ok: boolean; exitCode: number | null; output: string }>;
  hostInstalled(): boolean;
}

const connectionFile = (userData: string): string => join(userData, 'connection.json');
const localHome = (userData: string): string => join(userData, 'server');
const localCredentialFile = (userData: string): string =>
  join(localHome(userData), 'desktop.credential');

async function post(
  origin: string,
  path: string,
  body: unknown,
  bearer?: string,
): Promise<{ status: number; json: { credential?: string; nonce?: string; error?: string } }> {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json()) as { credential?: string; nonce?: string; error?: string },
  };
}

/** The Mac's launchd agent for this app's own server. */
export function macService(userHome: string, userData: string): ServiceControl {
  return serviceControl({
    userHome,
    serverHome: localHome(userData),
    // Only a user who has said yes at "Keep Patch running" gets a login-time agent.
    atLogin: () => {
      const file = join(userData, 'keep-running.json');
      return existsSync(file) && readPrefs(file).openAtLogin;
    },
    uid: process.getuid?.() ?? 0,
  });
}

/** The server agent follows the "Open at login" choice (macOS). */
export function setServerAtLogin(userHome: string, userData: string, on: boolean): void {
  macService(userHome, userData).setAtLogin(on);
}

/** Settings → Hosts → turn the server on this Mac off (spec/11 § Server on a Mac). */
export function turnOffLocalServer(userHome: string, userData: string): Promise<void> {
  return macService(userHome, userData).turnOff();
}

export function launch(env: FirstRunEnv): Promise<Launch> {
  return launchPatch({
    file: connectionFile(env.userData),
    ui: env.ui,
    label: env.label,
    deviceId: env.deviceId,
    relayUrl: env.relayUrl,
    installHost: async (origin, credential, name) => {
      const started = await post(origin, '/api/auth/daemon/pair/start', {}, credential);
      if (started.status !== 200 || !started.json.nonce) {
        throw new Error(
          `The server gave no pairing code for this computer: ${started.json.error ?? `HTTP ${started.status}`}`,
        );
      }
      const installed = await env.installHost(origin, started.json.nonce, name);
      if (!installed.ok) {
        throw new Error(
          `Installing the host failed (${installed.exitCode ?? 'did not run'}):\n${installed.output.trim()}`,
        );
      }
    },
    startLocal: (existing, progress, name) =>
      bringUpLocal(
        existing,
        {
          freePort,
          startServer: ({ port }) => {
            const base = {
              releaseDir: join(env.resources, 'server'),
              home: localHome(env.userData),
              port,
              relayUrl: env.relayUrl,
              hostArtifacts: join(env.resources, 'host'),
              node: { execPath: env.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } },
            };
            // On a Mac the server is a launchd agent of its own (spec/11 § Server on a
            // Mac); elsewhere the app still starts it and stops it at quit.
            return process.platform === 'darwin'
              ? startLocalService({
                  ...base,
                  userHome: env.home,
                  appId: APP_BUNDLE_ID,
                  service: macService(env.home, env.userData),
                })
              : startLocalServer(base);
          },
          call: post,
          hostInstalled: env.hostInstalled,
          installHost: env.installHost,
          save: (saved) => {
            mkdirSync(localHome(env.userData), { recursive: true });
            writeSaved(localCredentialFile(env.userData), saved);
            writeSaved(connectionFile(env.userData), saved);
          },
          recover: () =>
            existsSync(localCredentialFile(env.userData))
              ? readSaved(localCredentialFile(env.userData))
              : null,
          progress,
          label: env.label,
          deviceId: env.deviceId,
        },
        name,
      ),
  });
}

/** Forget which server this app uses; the next launch asks again. Nothing on any server is touched. */
export function forgetConnection(userData: string): void {
  rmSync(connectionFile(userData), { force: true });
}

/**
 * The page holds a new credential for this server (a sign-in on this device, after
 * the old one was revoked). Remember it, or every launch hands the page the old
 * one again and sends the person back to sign in.
 */
export function updateCredential(userData: string, credential: string): void {
  const saved = readSaved(connectionFile(userData));
  if (saved === null) return;
  const next = { ...saved, credential };
  writeSaved(connectionFile(userData), next);
  if (existsSync(localCredentialFile(userData))) writeSaved(localCredentialFile(userData), next);
}

/** What is remembered, for the shell to know which feed and which services apply. */
export function remembered(userData: string): SavedConnection | null {
  return readSaved(connectionFile(userData));
}
