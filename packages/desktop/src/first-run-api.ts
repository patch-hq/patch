// The shell's view of the first-run bundle (dist/first-run.cjs, built from
// src/first-run by scripts/bundle-first-run.mjs). Declared here, by hand, because
// the bundle's sources use ES-module packages this CommonJS project's compiler
// cannot resolve; `src/first-run/tsconfig.json` type-checks the other side.

import type { Session } from 'electron';
import type { KeyStore } from './key-store';

export type SetupChoice =
  | { kind: 'local'; name: string }
  | { kind: 'code'; code: string; host: { name: string } }
  | { kind: 'remote'; input: string; host?: { name: string } };

/** A release whose signature has verified against the project key (@patch/auth release.ts). */
export interface ReleaseManifest {
  version: string;
  files: Record<string, { bytes: number; sha256: string }>;
}

/** @patch/auth's release verification: the one check before anything downloaded is installed. Each refusal throws its reason. */
export interface ReleaseVerifier {
  verifyRelease(manifest: Uint8Array, signature: string): ReleaseManifest;
  isStableRelease(release: ReleaseManifest, manifest: Uint8Array, signature: string): boolean;
  checkReleaseFile(manifest: ReleaseManifest, name: string, sha256Hex: string): void;
  checkReleaseIsNewer(manifest: Pick<ReleaseManifest, 'version'>, running: string): void;
  compareVersions(a: string, b: string): number | null;
}

/** @patch/auth's third-party pins and the download that checks them (pins.json). */
export interface PinnedDownloads {
  PINS: { sherpa: Record<SherpaPin, { url: string; bytes: number; sha256: string }> };
  downloadPinned(
    pin: { url: string; bytes: number; sha256: string },
    dest: string,
    opts?: { fetchImpl?: typeof fetch; onBytes?: (received: number) => void },
  ): Promise<void>;
}

export type SherpaPin = 'parakeetLive' | 'parakeetAccurate' | 'kokoro';

export interface FirstRunApi extends ReleaseVerifier, PinnedDownloads {
  /** The project's repository on GitHub, whose releases an app with no server to follow takes. */
  RELEASE_REPO: string;
  launch(env: {
    userData: string;
    keyStore: KeyStore;
    home: string;
    resources: string;
    relayUrl: string;
    label: string;
    deviceId: string;
    ui: {
      choose(): Promise<SetupChoice>;
      progress(message: string): void;
      fail(message: string, detail?: string): void;
    };
    installHost(
      origin: string,
      code: string,
      name?: string,
    ): Promise<{ ok: boolean; exitCode: number | null; output: string }>;
    hostInstalled(origin: string, credential: string): Promise<boolean>;
  }): Promise<{
    origin: string;
    address: string;
    credential: string | null;
    mode: 'local' | 'remote' | 'relay';
    firstRun: boolean;
    installedHost?: true;
    stop(): Promise<void>;
  }>;
  /** The Content-Security-Policy of the app's screens when they talk to the server at `server` (an origin). */
  appPolicy(server: string): string;
  /** The name the person gave this computer. */
  machineName(): string;
  /** Adds those headers to every request the session makes. */
  keyBridgeRequests(session: Session, patchHome: string): void;
  forgetConnection(userData: string, keyStore: KeyStore): void;
  /** Remember the credential the page now holds, null once signed out, so a relaunch hands over that. */
  updateCredential(userData: string, keyStore: KeyStore, credential: string | null): void;
  /** Whether `message` is one of the proofs an app signs with its device key, made for now. */
  isProofForNow(message: string): boolean;
  /** Calls `handler` once when this Mac's server hands over to another machine; returns a stop function. */
  onHandover(userData: string, handler: () => void): () => void;
  remembered(
    userData: string,
    keyStore: KeyStore,
  ): { connection: { mode: 'local' | 'remote' | 'relay' } } | null;
}

/** Load the bundle. A missing one is a build that was not finished: an error, not a shell without first run. */
export function loadFirstRun(): FirstRunApi {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('./first-run.cjs') as FirstRunApi;
}
