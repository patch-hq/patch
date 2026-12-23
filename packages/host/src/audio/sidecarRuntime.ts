// Provisioning a voice sidecar's Python runtime, on demand, per host
// (spec/02 § Optional components).
//
// The voice sidecars are Python: a few KB of source the artifact carries, and
// ~2 GB of wheels (torch and friends) it must NOT. So the artifact ships the
// source and NOTHING that can run it, and the runtime is built here — when the
// user installs the component, not when they install the host.
//
// Until this existed, an artifact-installed host could never speak: `KOKORO_BACKEND=real`
// makes the host spawn `uv run … patch_kokoro_sidecar`, and on such a host
// there was no sidecar source, no venv and often no `uv` — so TTS was reachable
// only from the docker image, which bakes all three at build time.
//
// NO FALLBACK: every failure here is reported with the command that failed and
// what it printed. A component is never recorded installed on a runtime that
// cannot start.

import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { PINS, downloadPinned, type PinnedDownload } from '@patch/auth';

/** How a command is run. Injected so tests provision nothing. */
export interface RunCommand {
  (
    command: string,
    args: string[],
    opts: { cwd?: string; env?: Record<string, string | undefined> },
  ): Promise<{ code: number; stdout: string; stderr: string }>;
}

export interface ProvisionSidecarOptions {
  /** The sidecar package (pyproject.toml + uv.lock + its module). */
  sourceDir: string;
  /** Where this host's venv for that sidecar goes. */
  venvDir: string;
  run: RunCommand;
  /** Resolve `uv`, installing it for this host if it is missing. */
  resolveUv: () => Promise<string>;
  /** Progress line for the surface (spec/02 § Optional components). */
  onProgress?: (note: string) => void;
  /**
   * Extra wheels the sidecar needs that its manifest cannot express — Kokoro's
   * G2P wants spaCy's English model, published as a URL, not a package name.
   * Installed after the sync, into the same venv.
   */
  extraWheels?: PinnedDownload[];
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export class SidecarRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SidecarRuntimeError';
  }
}

/** The hashed build tools a sidecar with a source-only dependency ships beside its lock. */
const BUILD_REQUIREMENTS = 'build-requirements.txt';

/** The interpreter a venv exposes, if it has one built yet. */
export function venvPython(venvDir: string): string | undefined {
  const python = join(venvDir, 'bin', 'python');
  return existsSync(python) ? python : undefined;
}

/**
 * The stamp a COMPLETED provision leaves. An interpreter is not the same thing:
 * `uv sync` builds the venv first and the extra wheels go in after it, so a run
 * that died between the two leaves a perfectly good Python that is missing what
 * the sidecar needs. Resuming off "there's a python here" would skip the rest
 * for ever, and the gap would only show up as a failed voice call.
 */
const PROVISIONED_STAMP = '.patch-runtime-complete';

/** Whether this host has a FINISHED runtime for a sidecar. */
export function sidecarRuntimeReady(venvDir: string): boolean {
  return existsSync(join(venvDir, PROVISIONED_STAMP));
}

/**
 * Build (or confirm) the sidecar's venv. Idempotent: an already-provisioned
 * runtime returns without running anything, so re-installing a component after
 * a weights change costs nothing.
 *
 * `UV_TORCH_BACKEND=cpu` is not an optimisation — the default Linux torch wheel
 * drags in multi-GB CUDA libraries that a CPU box cannot use and, on a small
 * host, cannot even store.
 */
export async function provisionSidecarRuntime(opts: ProvisionSidecarOptions): Promise<string> {
  const existing = venvPython(opts.venvDir);
  if (existing !== undefined && sidecarRuntimeReady(opts.venvDir)) return existing;

  if (!existsSync(join(opts.sourceDir, 'pyproject.toml'))) {
    throw new SidecarRuntimeError(
      `no sidecar source at ${opts.sourceDir} (expected pyproject.toml). This host artifact ` +
        'does not carry the voice sidecars; a newer build does.',
    );
  }

  const uv = await opts.resolveUv();
  const env = {
    ...process.env,
    UV_TORCH_BACKEND: 'cpu',
    UV_PROJECT_ENVIRONMENT: opts.venvDir,
  };

  opts.onProgress?.('building the Python runtime (this is the slow part)');
  const step = async (what: string, args: string[]): Promise<void> => {
    const res = await opts.run(uv, args, { cwd: opts.sourceDir, env });
    if (res.code !== 0) {
      throw new SidecarRuntimeError(
        `${what} failed in ${opts.sourceDir} (exit ${res.code}): ${(res.stderr || res.stdout).trim()}`,
      );
    }
  };
  const interpreter = join(opts.venvDir, 'bin', 'python');

  // Every package comes from a list this build ships with its hashes: uv.lock for the
  // runtime, build-requirements.txt for what compiles a source-only package. A sidecar
  // with no such list may compile nothing, so uv never fetches a build tool of its own.
  // `--no-install-project`: the sidecar's source is run from PYTHONPATH (sidecar.ts).
  const sync = ['sync', '--frozen', '--no-dev', '--no-install-project'];
  if (existsSync(join(opts.sourceDir, BUILD_REQUIREMENTS))) {
    await step('uv venv', ['venv', '--allow-existing', opts.venvDir]);
    await step('uv pip install (build tools)', [
      'pip',
      'install',
      '--python',
      interpreter,
      '--require-hashes',
      '--only-binary',
      ':all:',
      '-r',
      BUILD_REQUIREMENTS,
    ]);
    await step('uv sync', [...sync, '--inexact', '--no-build-isolation']);
  } else {
    await step('uv sync', [...sync, '--no-build']);
  }

  const built = venvPython(opts.venvDir);
  if (built === undefined) {
    throw new SidecarRuntimeError(
      `uv reported success but ${opts.venvDir} has no interpreter. The runtime is not usable; ` +
        'nothing has been left claiming otherwise.',
    );
  }

  for (const wheel of opts.extraWheels ?? []) {
    const name = basename(new URL(wheel.url).pathname);
    opts.onProgress?.(`installing ${name}`);
    const file = join(opts.venvDir, name);
    await downloadPinned(wheel, file, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
    // `--python` names the environment explicitly. `uv pip` is not a project
    // command and does NOT read `UV_PROJECT_ENVIRONMENT`, so without this it
    // looked for a venv in the current directory, found none, and failed with
    // "No virtual environment found" — after the multi-minute sync had already
    // built the right one. `--no-deps`: anything it needs is in uv.lock.
    await step(`uv pip install ${name}`, ['pip', 'install', '--python', built, '--no-deps', file]);
    rmSync(file);
  }

  // Only now is the runtime complete. The stamp is what a later run reads, so a
  // provision interrupted between the sync and the wheels is redone rather than
  // mistaken for a finished one.
  writeFileSync(join(opts.venvDir, PROVISIONED_STAMP), `${new Date().toISOString()}\n`);
  return built;
}

export interface ResolveUvOptions {
  /** Candidate paths tried in order before anything is installed. */
  candidates: string[];
  /** Where a freshly installed `uv` is put (its own directory, per host). */
  installDir: string;
  run: RunCommand;
  onProgress?: (note: string) => void;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** The pinned uv build to install; a test supplies its own. */
  pin?: PinnedDownload;
  /** Injected for tests. Defaults to `existsSync`. */
  exists?: (path: string) => boolean;
}

/** The uv this build pins for the machine it runs on. */
function uvPin(): PinnedDownload {
  const target = `${process.platform}-${process.arch}`;
  const pin = (PINS.uv.targets as Record<string, PinnedDownload>)[target];
  if (pin === undefined) {
    throw new SidecarRuntimeError(
      `this build pins no uv for ${target}. Install uv on this host ` +
        '(https://docs.astral.sh/uv/) and install the component again.',
    );
  }
  return pin;
}

/**
 * Find `uv`, installing it for this host if the host hasn't got one.
 *
 * Voice is meant to install itself when the user asks for it, so "you need to
 * install uv first" is not an acceptable outcome of pressing Install. What is
 * installed is the pinned release archive, checked before it is unpacked, into
 * this host's patch home — it touches nothing outside it and no shell profile.
 */
export async function resolveUv(opts: ResolveUvOptions): Promise<string> {
  const exists = opts.exists ?? existsSync;
  for (const candidate of opts.candidates) {
    if (exists(candidate)) return candidate;
  }
  const installed = join(opts.installDir, 'uv');
  if (exists(installed)) return installed;

  opts.onProgress?.('installing uv (the Python package manager the sidecar needs)');
  const pin = opts.pin ?? uvPin();
  mkdirSync(opts.installDir, { recursive: true });
  const work = mkdtempSync(join(opts.installDir, '.uv-'));
  try {
    const archive = join(work, 'uv.tar.gz');
    await downloadPinned(pin, archive, opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {});
    const result = await opts.run('tar', ['-xzf', archive, '-C', work, '--strip-components=1'], {});
    if (result.code !== 0) {
      throw new SidecarRuntimeError(
        `could not unpack uv (exit ${result.code}): ${(result.stderr || result.stdout).trim()}`,
      );
    }
    renameSync(join(work, 'uv'), installed);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return installed;
}
