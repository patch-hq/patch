// The first-run machinery, as one bundle the Electron main process loads
// (scripts/bundle-first-run.mjs → dist/first-run.cjs). It is bundled rather than
// compiled with the rest of the shell because it uses packages that are ES
// modules (the relay, the wire), which the shell's CommonJS main process cannot
// `require`.

import { hostInstallFailure, noInstallCodeFailure } from './failure.js';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deviceKeyFile, isSeed, keepSeed, pageStorageFile, readDeviceKey } from '../device-key.js';
import { sealAs, sealedAs, writeWhole, type KeyStore } from '../key-store.js';
import { resealOlder, savedFile, type SavedConnection, type SavedFile } from './connection.js';

/** The build calls this to prove the pairing-code WebAssembly loads from the finished bundle. */
export { loadTypedCode } from '@patch/auth/typed-code';
export { machineName } from '@patch/wire/machine-name';
export { keyBridgeRequests } from './bridge-key-requests.js';
export {
  verifyRelease,
  isStableRelease,
  checkReleaseFile,
  checkReleaseIsNewer,
  compareVersions,
} from '@patch/auth';
export { PINS, downloadPinned } from '@patch/auth';
export { isProofForNow, RELEASE_REPO } from '@patch/wire';
import { DEVICE_PROOF_HEADER, requestProofMessage } from '@patch/wire';
import { appCsp, cspHeader } from '@patch/wire/app-csp';
import { launchPatch, type Launch, type SetupUi } from './launch.js';
import { APP_BUNDLE_ID } from '../app-id.js';
import { freePort, readLocalSecret, startLocalServer, startLocalService } from './local-server.js';
import { serviceControl, type ServiceControl } from './server-service.js';
import { bringUpLocal, type LocalDeps } from './setup-local.js';
import { repointAfterHandover, watchHandover } from './handover.js';

export type { Launch, SetupUi };

/** The Content-Security-Policy of the app's screens when they talk to the server at `server` (an origin). */
export const appPolicy = (server: string): string => cspHeader(appCsp(server));

export interface FirstRunEnv {
  /** Electron's `userData` directory. */
  userData: string;
  /** What a credential is sealed with on disk. */
  keyStore: KeyStore;
  /** The user's home, for the host installer. */
  home: string;
  /** The app's `resources` directory, where the server release and host builds ride. */
  resources: string;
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
  hostInstalled(origin: string, credential: string): Promise<boolean>;
}

/** The Node the app carries to run this computer's server (electron-builder.yml extraResources). */
const nodeIn = (env: FirstRunEnv): string => join(env.resources, 'node', 'bin', 'node');
const connectionPath = (userData: string): string => join(userData, 'connection.json');
const connectionFile = (userData: string, keyStore: KeyStore): SavedFile =>
  savedFile(connectionPath(userData), keyStore);
const localHome = (userData: string): string => join(userData, 'server');
/** The sign-in to this computer's own server, kept through a Switch Server so it can be picked up again. */
const localCredentialPath = (userData: string): string =>
  join(localHome(userData), 'desktop.credential');
const localCredentialFile = (userData: string, keyStore: KeyStore): SavedFile =>
  savedFile(localCredentialPath(userData), keyStore);

/**
 * Brings the files of an older app to the form they are read in. A device key sealed for its purpose says that is
 * done, so it is sealed last, and from then on no older form is taken.
 */
function resealOlderFiles(userData: string, keyStore: KeyStore): void {
  const keyFile = deviceKeyFile(userData);
  const seed = existsSync(keyFile)
    ? keyStore.open(readFileSync(keyFile, 'utf8'), keyFile)
    : undefined;
  if (seed !== undefined && !isSeed(seed)) return;
  for (const file of [connectionPath(userData), localCredentialPath(userData)])
    resealOlder(file, keyStore, seed === undefined);
  const held = pageStorageFile(userData);
  if (existsSync(held)) {
    const opened = keyStore.open(readFileSync(held, 'utf8'), held);
    if (sealedAs('page-storage', opened) === null)
      writeWhole(held, sealAs(keyStore, 'page-storage', opened));
  }
  if (seed !== undefined) keepSeed(keyFile, seed, keyStore);
}

/** What signs a call in as this app, with its device key's proof once it has a key (spec/10 § Proof of the device key). */
export function signedInHeaders(
  userData: string,
  keyStore: KeyStore,
  credential: string,
): Record<string, string> {
  const authorization = `Bearer ${credential}`;
  const file = deviceKeyFile(userData);
  if (!existsSync(file)) return { authorization };
  const at = Math.floor(Date.now() / 1000);
  const signature = readDeviceKey(file, keyStore).sign(requestProofMessage(credential, at));
  return { authorization, [DEVICE_PROOF_HEADER]: `${at}.${signature}` };
}

async function post(
  env: FirstRunEnv,
  origin: string,
  path: string,
  body: unknown,
  auth: { bearer: string } | { localSecret: string },
): Promise<{ status: number; json: { credential?: string; nonce?: string; error?: string } }> {
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...('bearer' in auth
        ? signedInHeaders(env.userData, env.keyStore, auth.bearer)
        : { 'x-patch-local-admin': auth.localSecret }),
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
    uid: process.getuid?.() ?? 0,
  });
}

const localDataDir = (userData: string): string => join(localHome(userData), 'data');

/** Call `onHandover` when this Mac's server hands over to another machine (spec/11 § Moving the server). */
export function onHandover(userData: string, handler: () => void): () => void {
  return watchHandover(localDataDir(userData), handler);
}

export function launch(env: FirstRunEnv): Promise<Launch> {
  const file = connectionFile(env.userData, env.keyStore);
  const local = localCredentialFile(env.userData, env.keyStore);
  const call: LocalDeps['call'] = (...args) => post(env, ...args);
  return launchPatch({
    afterHandover: (saved) =>
      repointAfterHandover(saved, {
        dataDir: localDataDir(env.userData),
        relayUrl: env.relayUrl,
        freePort,
        turnOff: () =>
          process.platform === 'darwin'
            ? macService(env.home, env.userData).stopAfterHandover()
            : Promise.resolve(),
        save: file.write,
      }),
    file,
    patchHome: join(env.home, '.patch'),
    ui: env.ui,
    label: env.label,
    deviceId: env.deviceId,
    relayUrl: env.relayUrl,
    installHost: async (origin, credential, name) => {
      const started = await call(origin, '/api/auth/daemon/pair/start', {}, { bearer: credential });
      if (started.status !== 200 || !started.json.nonce) {
        throw noInstallCodeFailure(
          `The server gave no pairing code for this computer: ${started.json.error ?? `HTTP ${started.status}`}`,
        );
      }
      const installed = await env.installHost(origin, started.json.nonce, name);
      if (!installed.ok) {
        throw hostInstallFailure(installed);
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
              nodePath: nodeIn(env),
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
          call,
          localSecret: () =>
            readLocalSecret({
              releaseDir: join(env.resources, 'server'),
              home: localHome(env.userData),
              nodePath: nodeIn(env),
            }),
          hostInstalled: env.hostInstalled,
          installHost: env.installHost,
          save: (saved) => {
            mkdirSync(localHome(env.userData), { recursive: true });
            local.write(saved);
            file.write(saved);
          },
          recover: local.read,
          progress,
          label: env.label,
          deviceId: env.deviceId,
        },
        name,
      ),
  });
}

/** Forget which server this app uses; the next launch asks again. Nothing on any server is touched. */
export function forgetConnection(userData: string, keyStore: KeyStore): void {
  connectionFile(userData, keyStore).forget();
}

/**
 * The page holds a new credential for this server (a renewal, or a sign-in on this
 * device after the old one was revoked), or null once signed out. Remember it, or every
 * launch hands the page the old one again.
 */
export function updateCredential(
  userData: string,
  keyStore: KeyStore,
  credential: string | null,
): void {
  const file = connectionFile(userData, keyStore);
  const saved = file.read();
  if (saved === null) return;
  file.write({ ...saved, credential });
  if (saved.connection.mode === 'local') {
    localCredentialFile(userData, keyStore).write({ ...saved, credential });
  }
}

/** What is remembered, asked first at every launch. */
export function remembered(userData: string, keyStore: KeyStore): SavedConnection | null {
  resealOlderFiles(userData, keyStore);
  return connectionFile(userData, keyStore).read();
}
