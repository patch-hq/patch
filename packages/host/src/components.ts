// Optional components (spec/02 § Optional components).
//
// The two weight sets too large for the installer — Kokoro TTS (~340 MB) and a
// local Whisper model (~1.5 GB) — downloaded on demand, PER HOST, from the
// upstream the repo's `scripts/fetch-models.sh` uses. The host owns the
// download because the weights land on the host's own disk.
//
// Behaviour this file is responsible for:
//   - real HTTP downloads with live progress (received/total bytes) streamed to
//     every surface as `host.component_progress`;
//   - resume: an interrupted download restarts from the bytes already on disk
//     via a Range request;
//   - a component counts as installed only once every file matches the size and
//     sha256 this build pins for it (@patch/auth pins.json);
//   - remove deletes the real bytes.
//
// NO FALLBACK: a failed or unverifiable download lands in `failed` carrying the
// reason. It is never reported installed, and nothing substitutes a stub file.
// That verdict is persisted beside the payload (`install-state.json`), so a
// host restart cannot silently promote unverified bytes to `installed`.

import { createHash } from 'node:crypto';
import {
  PINS,
  ReleaseRefused,
  checkPinned,
  compareVersions,
  type PinnedDownload,
} from '@patch/auth';
import { HOST_KOKORO_VOICES } from '@patch/wire/direct-call';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createReadStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import type { Logger } from 'pino';
import type { HostComponent, HostComponentProgressEvent, WireEvent } from '@patch/wire';
import { sidecarRuntimeReady } from './audio/sidecarRuntime.js';
import { downloadReleaseFile } from './update/fetch.js';
import { fetchRelease } from './update/manifest.js';
import { VOICE_COMPONENT_ID, VOICE_SENTINEL } from './voiceComponent.js';
import { SPEAKER_COMPONENT_ID, SPEAKER_MODEL_FILE } from './audio/speakerId.js';

const execFileAsync = promisify(execFile);

/** One file that makes up a component. */
interface ComponentFile extends PinnedDownload {
  /** Path under the component directory. */
  name: string;
}

export interface ComponentSpec {
  id: string;
  label: string;
  /** Advertised total size in bytes (what a surface shows before starting). */
  bytes: number;
  files: ComponentFile[];
  /**
   * `host-release`: not from huggingface but from the host's own release — a
   * per-platform tarball the build publishes beside the host artifact, named
   * by the signed release manifest (`voice` in this target's `hosts` entry).
   */
  source?: 'host-release';
  /** The file whose presence marks the component installed. */
  sentinel: string;
  /**
   * The Python sidecar this component's weights are useless without. Present ⇒
   * installing the component also builds that sidecar's runtime on this host
   * (spec/02 § Optional components). The artifact carries the sidecar's source
   * and none of its wheels, so this is where the wheels arrive.
   */
  runtime?: {
    /** Which sidecar package — names the artifact's `sidecars/<id>` directory. */
    sidecar: 'kokoro' | 'whisper';
    /** Wheels the sidecar's manifest cannot name (a URL, not a package). */
    extraWheels?: PinnedDownload[];
  };
}

/** The pinned file `path` of a model repository. */
function pinned(files: Record<string, PinnedDownload>, path: string): ComponentFile {
  const pin = files[path];
  if (pin === undefined) throw new Error(`no pinned digest for ${path}: add it to pins.json`);
  return { name: path, ...pin };
}

/**
 * The catalogue. Sources match `scripts/fetch-models.sh` — the Kokoro TTS
 * sidecar needs `kokoro-v1_0.pth` + `config.json`; faster-whisper needs the
 * ctranslate2 `medium.en` directory.
 */
export const COMPONENT_SPECS: readonly ComponentSpec[] = [
  {
    // onnxruntime, sherpa-onnx and the VAD / Smart Turn models (~120 MB). Local
    // voice calls and dictation need them; chat does not, so the host artifact
    // does not carry them and they arrive here on first use.
    id: VOICE_COMPONENT_ID,
    label: 'Voice detection and on-device speech',
    bytes: 120_000_000,
    source: 'host-release',
    sentinel: VOICE_SENTINEL,
    files: [],
  },
  {
    id: 'kokoro',
    label: 'Kokoro TTS',
    bytes: 340_000_000,
    sentinel: 'kokoro-v1_0.pth',
    runtime: {
      sidecar: 'kokoro',
      // Kokoro's misaki G2P needs spaCy's English model, which is published as a
      // wheel URL rather than a package name — so the manifest cannot name it,
      // and without it the first synthesis goes and fetches it mid-call.
      extraWheels: [PINS.spacyEnglish],
    },
    files: [
      pinned(PINS.kokoro, 'config.json'),
      pinned(PINS.kokoro, 'kokoro-v1_0.pth'),
      // The voice packs. Kokoro's weights are the model; a voice is what it
      // speaks WITH, and `patch_kokoro_sidecar` refuses a voice it has no pack
      // for (NO SILENT FALLBACK, sidecar.py). Every voice a surface offers
      // (HOST_KOKORO_VOICES) is installed with the model, so a voice a person
      // can pick is always one the host can speak.
      ...HOST_KOKORO_VOICES.map((voice) => pinned(PINS.kokoro, `voices/${voice}.pt`)),
    ],
  },
  {
    // Recognising who is speaking on a voice device (spec/16 § Who is
    // speaking): WeSpeaker's ResNet34 speaker model in sherpa-onnx's format.
    // The code that runs it is in the voice component.
    id: SPEAKER_COMPONENT_ID,
    label: 'Speaker recognition (voice profiles)',
    bytes: 26_530_550,
    sentinel: SPEAKER_MODEL_FILE,
    files: [{ name: SPEAKER_MODEL_FILE, ...PINS.speaker }],
  },
  {
    id: 'whisper',
    label: 'Whisper (local STT)',
    bytes: 1_500_000_000,
    sentinel: 'model.bin',
    runtime: { sidecar: 'whisper' },
    files: ['config.json', 'tokenizer.json', 'vocabulary.txt', 'model.bin'].map((path) =>
      pinned(PINS.whisper, path),
    ),
  },
];

/** What `install-state.json` records beside a component's payload. */
interface InstallRecord {
  state: 'installed' | 'failed';
  at: string;
  error?: string;
  /** Per-file digest proved at install time (informational / debuggable). */
  files?: Record<string, { bytes: number; algo: string; digest: string }>;
}

const INSTALL_RECORD = 'install-state.json';

/**
 * Where a component's sidecar runtime (its Python venv) lives on this host:
 * `<componentsRoot>/<id>/venv`. One definition, read by the install (which
 * builds it), by the settled state (which checks it) and by the boot gate
 * (which spawns from it), so the three can never disagree about which venv
 * counts.
 */
export function componentRuntimeDir(componentsRoot: string, componentId: string): string {
  return join(componentsRoot, componentId, 'venv');
}

export class ComponentNotOfferedError extends Error {
  readonly code = 'component_not_offered' as const;
  constructor(componentId: string, offered: readonly string[]) {
    super(`this host offers no component with id: ${componentId} (offered: ${offered.join(', ')})`);
    this.name = 'ComponentNotOfferedError';
  }
}

interface LiveDownload {
  receivedBytes: number;
  totalBytes: number;
  abort: AbortController;
  /** Set by `remove()`: this run's outcome must not be recorded or announced. */
  cancelled: boolean;
}

export interface ComponentManagerOptions {
  /** Where components live: `<patchHome>/components/<id>/…`. */
  root: string;
  hostId: string;
  /** The server that publishes this host's release, for `host-release` components. */
  serverUrl?: () => string;
  /** This host's build target (`linux-x64`…); absent when not running from an artifact. */
  target?: string;
  /** The version this host runs: a release signed as older than it is never a source of components. */
  version: string;
  emit: (event: WireEvent) => void;
  logger: Logger;
  /** Called when a component settles, so the host self-description is re-sent. */
  onSettled: () => void;
  /** The catalogue a test installs from; absent ⇒ COMPONENT_SPECS. */
  specs?: readonly ComponentSpec[];
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** The key a test signs its release with; absent ⇒ the project's. */
  releasePublicKey?: string;
  /**
   * Build the Python runtime a component's sidecar needs, once its weights have
   * verified. Injected (index.ts wires the real one) so this module never spawns
   * anything and its tests provision nothing. Absent ⇒ a component that declares
   * a `runtime` cannot be installed, and says so.
   */
  provisionRuntime?: (spec: ComponentSpec, onProgress: (note: string) => void) => Promise<void>;
}

export class ComponentManager {
  private readonly inFlight = new Map<string, LiveDownload>();
  private readonly fetchImpl: typeof fetch;
  private readonly specs: readonly ComponentSpec[];

  constructor(private readonly opts: ComponentManagerOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.specs = opts.specs ?? COMPONENT_SPECS;
  }

  private dir(componentId: string): string {
    return join(this.opts.root, componentId);
  }

  private spec(componentId: string): ComponentSpec {
    const spec = this.specs.find((c) => c.id === componentId);
    if (!spec) {
      throw new ComponentNotOfferedError(
        componentId,
        this.specs.map((c) => c.id),
      );
    }
    return spec;
  }

  /** The venv a component's sidecar runs from (see `componentRuntimeDir`). */
  runtimeDir(componentId: string): string {
    return componentRuntimeDir(this.opts.root, componentId);
  }

  private recordPath(componentId: string): string {
    return join(this.dir(componentId), INSTALL_RECORD);
  }

  /**
   * The persisted verdict of the last install attempt. Survives a restart, so a
   * payload this host declared unverifiable can never come back as
   * `installed`. An unreadable record is itself a failure — never a shrug.
   */
  private readRecord(componentId: string): InstallRecord | null {
    const path = this.recordPath(componentId);
    if (!existsSync(path)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch (err) {
      return {
        state: 'failed',
        at: new Date().toISOString(),
        error: `install record unreadable (${path}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    const rec = parsed as InstallRecord;
    if (
      rec === null ||
      typeof rec !== 'object' ||
      (rec.state !== 'installed' && rec.state !== 'failed')
    ) {
      return {
        state: 'failed',
        at: new Date().toISOString(),
        error: `install record malformed (${path})`,
      };
    }
    return rec;
  }

  private writeRecord(componentId: string, record: InstallRecord): void {
    mkdirSync(this.dir(componentId), { recursive: true });
    writeFileSync(this.recordPath(componentId), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  }

  private clearRecord(componentId: string): void {
    rmSync(this.recordPath(componentId), { force: true });
  }

  /**
   * The settled state of a component from what is on disk alone (no in-memory
   * state), so it reads the same before and after a host restart.
   */
  private settledState(spec: ComponentSpec): {
    state: 'installed' | 'failed' | 'not-installed';
    error?: string;
  } {
    const record = this.readRecord(spec.id);
    const sentinel = existsSync(join(this.dir(spec.id), spec.sentinel));
    if (record === null) {
      // Payload with no verdict beside it was never verified by this host.
      // Reporting it `installed` would be exactly the silent promotion the
      // NO-FALLBACK rule forbids.
      if (sentinel) {
        return {
          state: 'failed',
          error: `${spec.sentinel} is on disk but no verified install record is beside it — remove and re-install`,
        };
      }
      return { state: 'not-installed' };
    }
    if (record.state === 'failed') {
      return { state: 'failed', error: record.error ?? 'install failed' };
    }
    if (!sentinel) {
      return {
        state: 'failed',
        error: `install record says installed but ${spec.sentinel} is missing from disk`,
      };
    }
    // Every file the catalogue lists must have been verified at install. A
    // component installed before a file joined the list (a new voice pack) is
    // not whole, and must say so rather than fail later on the missing file.
    const recorded = record.files ?? {};
    const missing = spec.files.filter((f) => recorded[f.name] === undefined);
    if (missing.length > 0) {
      return {
        state: 'failed',
        error: `${spec.label} is missing ${missing.map((f) => f.name).join(', ')} — install it again`,
      };
    }
    // Weights are half a voice component. The record is written once, at
    // install time, and says nothing about the venv afterwards — a venv that
    // is later moved, emptied or rebuilt by a bare `uv run` (which silently
    // creates an EMPTY environment where one is missing) left the record
    // saying `installed` while every synthesis died with "No module named
    // patch_kokoro_sidecar". Settings then showed Kokoro installed and voice
    // calls went silent. Only the stamp a completed provision writes counts.
    if (spec.runtime !== undefined && !sidecarRuntimeReady(this.runtimeDir(spec.id))) {
      return {
        state: 'failed',
        error:
          `${spec.label} weights are installed but its Python runtime is missing or incomplete ` +
          `(${this.runtimeDir(spec.id)} was not built by a completed install) — install it again`,
      };
    }
    return { state: 'installed' };
  }

  /** The `components[]` entry set for `host.host`. */
  describe(): HostComponent[] {
    return this.specs.map((spec) => {
      const live = this.inFlight.get(spec.id);
      if (live) {
        return {
          id: spec.id,
          label: spec.label,
          bytes: spec.bytes,
          state: 'downloading' as const,
          progress: live.totalBytes > 0 ? live.receivedBytes / live.totalBytes : 0,
        };
      }
      const settled = this.settledState(spec);
      if (settled.state === 'failed') {
        return {
          id: spec.id,
          label: spec.label,
          bytes: spec.bytes,
          state: 'failed' as const,
          error: settled.error as string,
        };
      }
      return {
        id: spec.id,
        label: spec.label,
        bytes: spec.bytes,
        state: settled.state,
      };
    });
  }

  private progress(
    componentId: string,
    state: HostComponentProgressEvent['state'],
    receivedBytes: number,
    totalBytes: number,
    error?: string,
    note?: string,
  ): void {
    this.opts.emit({
      type: 'host.component_progress',
      hostId: this.opts.hostId,
      componentId,
      state,
      receivedBytes,
      totalBytes,
      ...(error !== undefined ? { error } : {}),
      ...(note !== undefined ? { note } : {}),
    });
  }

  /**
   * Start (or resume) a component download. Returns immediately; progress
   * streams as `host.component_progress` and the settled state lands on
   * `host.host`. Throws `ComponentNotOfferedError` for an id this host
   * does not offer.
   */
  install(componentId: string): void {
    const spec = this.spec(componentId);
    if (this.inFlight.has(componentId)) {
      this.opts.logger.info({ componentId }, 'component install already running');
      return;
    }
    this.clearRecord(componentId);
    const control: LiveDownload = {
      receivedBytes: 0,
      totalBytes: spec.bytes,
      abort: new AbortController(),
      cancelled: false,
    };
    this.inFlight.set(componentId, control);
    this.opts.onSettled();
    void this.run(spec, control)
      .then((verified) => {
        this.inFlight.delete(componentId);
        // `remove()` won the race: the bytes are gone, so neither a record nor
        // a settled frame belongs to this component any more.
        if (control.cancelled) return;
        this.writeRecord(componentId, {
          state: 'installed',
          at: new Date().toISOString(),
          files: verified,
        });
        this.progress(componentId, 'installed', control.receivedBytes, control.totalBytes);
        this.opts.logger.info({ componentId }, 'component installed');
        this.opts.onSettled();
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.inFlight.delete(componentId);
        if (control.cancelled) {
          this.opts.logger.info({ componentId }, 'component install aborted by remove');
          return;
        }
        this.writeRecord(componentId, {
          state: 'failed',
          at: new Date().toISOString(),
          error: message,
        });
        this.progress(componentId, 'failed', control.receivedBytes, control.totalBytes, message);
        this.opts.logger.error({ componentId, err: message }, 'component install failed');
        this.opts.onSettled();
      });
  }

  /** Delete an installed component's bytes. */
  remove(componentId: string): void {
    const spec = this.spec(componentId);
    const live = this.inFlight.get(componentId);
    if (live) {
      live.cancelled = true;
      live.abort.abort();
      this.inFlight.delete(componentId);
    }
    // Takes the install record with it — the whole component directory goes.
    rmSync(this.dir(spec.id), { recursive: true, force: true });
    this.progress(componentId, 'not-installed', 0, spec.bytes);
    this.opts.logger.info({ componentId }, 'component removed');
    this.opts.onSettled();
  }

  /**
   * Fetch a component the host's own release publishes: the release manifest,
   * verified against the project key, names a per-target tarball and its sha256.
   * A release or tarball that does not verify fails the install before a byte
   * is unpacked. The tarball holds one top-level directory, stripped on extract.
   */
  private async runHostRelease(
    spec: ComponentSpec,
    control: LiveDownload,
  ): Promise<Record<string, { bytes: number; algo: string; digest: string }>> {
    const { serverUrl, target, version, releasePublicKey } = this.opts;
    if (target === undefined) {
      throw new Error(
        `${spec.label} comes with the host's release, and this host is not running from one ` +
          '(a source checkout uses its workspace dependencies).',
      );
    }
    if (serverUrl === undefined) {
      throw new Error(`${spec.label}: this host has no server URL to download it from`);
    }
    const server = serverUrl();
    const manifest = await fetchRelease({
      serverUrl: server,
      fetchImpl: this.fetchImpl,
      ...(releasePublicKey ? { releasePublicKey } : {}),
    });
    const age = compareVersions(manifest.version, version);
    if (age === null || age < 0) {
      throw new ReleaseRefused(
        `release ${manifest.version} is older than this host's ${version}: refusing its ${spec.id} component`,
      );
    }
    const file = manifest.hosts.find((h) => h.target === target)?.voice;
    if (file === undefined) {
      throw new Error(`the published release has no ${spec.id} component for ${target}`);
    }
    control.totalBytes = manifest.files[file]?.bytes ?? control.totalBytes;
    control.receivedBytes = 0;
    this.progress(spec.id, 'downloading', 0, control.totalBytes);

    const dir = this.dir(spec.id);
    let lastEmit = 0;
    const tar = await downloadReleaseFile({
      serverUrl: server,
      manifest,
      name: file,
      dir,
      signal: control.abort.signal,
      fetchImpl: this.fetchImpl,
      onBytes: (received) => {
        control.receivedBytes = received;
        if (!control.cancelled && received - lastEmit >= 2_000_000) {
          lastEmit = received;
          this.progress(spec.id, 'downloading', received, control.totalBytes);
        }
      },
    });
    if (control.cancelled) throw new Error('install cancelled');
    await execFileAsync('tar', ['-xzf', tar.path, '-C', dir, '--strip-components=1']);
    rmSync(tar.path, { force: true });
    if (!existsSync(join(dir, spec.sentinel))) {
      throw new Error(`${file} unpacked without ${spec.sentinel}`);
    }
    return { [file]: { bytes: tar.bytes, algo: 'sha256', digest: tar.sha256 } };
  }

  private async run(
    spec: ComponentSpec,
    control: LiveDownload,
  ): Promise<Record<string, { bytes: number; algo: string; digest: string }>> {
    const dir = this.dir(spec.id);
    mkdirSync(dir, { recursive: true });
    if (spec.source === 'host-release') return this.runHostRelease(spec, control);

    // Progress for a run `remove()` has cancelled is noise about bytes that no
    // longer exist — never fan it out to surfaces.
    const emitProgress = (received: number): void => {
      if (control.cancelled) return;
      this.progress(spec.id, 'downloading', received, control.totalBytes);
    };

    control.totalBytes = spec.files.reduce((a, f) => a + f.bytes, 0);
    control.receivedBytes = 0;
    emitProgress(0);

    const verified: Record<string, { bytes: number; algo: string; digest: string }> = {};
    let doneBytes = 0;
    let lastEmit = 0;
    for (const file of spec.files) {
      if (control.cancelled) throw new Error('install cancelled');
      const target = join(dir, file.name);
      // A file's name can carry a subdirectory (`voices/af_heart.pt`), and the
      // write stream will not create one.
      mkdirSync(dirname(target), { recursive: true });
      const expected = file.bytes;
      const already = existsSync(target) ? statSync(target).size : 0;
      if (already === expected) {
        // Full size on disk — that is size, not proof. Hash it: matching bytes
        // are a real resume, non-matching bytes are junk that must be
        // re-downloaded rather than trusted.
        const actual = await hashFile(target);
        if (actual === file.sha256) {
          verified[file.name] = { bytes: expected, algo: 'sha256', digest: actual };
          doneBytes += expected;
          control.receivedBytes = doneBytes;
          emitProgress(doneBytes);
          continue;
        }
        this.opts.logger.warn(
          { componentId: spec.id, file: file.name, expected: file.sha256, actual },
          'existing full-size file failed digest check — re-downloading',
        );
        rmSync(target, { force: true });
      }
      const stale = existsSync(target) ? statSync(target).size : 0;
      const resumeFrom = stale > 0 && stale < expected ? stale : 0;
      if (stale > expected) rmSync(target, { force: true });

      const res = await this.fetchImpl(file.url, {
        redirect: 'follow',
        signal: control.abort.signal,
        // Identity encoding: the bytes on the wire must be the bytes on disk,
        // or the resume offset and the resolved size both mean nothing.
        headers: {
          'accept-encoding': 'identity',
          ...(resumeFrom > 0 ? { range: `bytes=${resumeFrom}-` } : {}),
        },
      });
      if (!res.ok || res.body === null) {
        throw new Error(`GET ${file.url} → HTTP ${res.status}`);
      }

      const out = createWriteStream(target, resumeFrom > 0 ? { flags: 'a' } : { flags: 'w' });
      let fileReceived = resumeFrom;
      const source = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
      source.on('data', (chunk: Buffer) => {
        fileReceived += chunk.length;
        control.receivedBytes = doneBytes + fileReceived;
        // Throttle the fan-out: one frame per 2 MB is enough to animate a bar
        // without flooding every surface on a 1.5 GB download.
        if (control.receivedBytes - lastEmit >= 2_000_000) {
          lastEmit = control.receivedBytes;
          emitProgress(control.receivedBytes);
        }
      });
      await pipeline(source, out);

      const landed = statSync(target).size;
      const actual = await hashFile(target);
      try {
        if (landed !== expected) {
          throw new ReleaseRefused(
            `${file.name}: size mismatch after download (expected ${expected} bytes, got ${landed})`,
          );
        }
        checkPinned(file, actual);
      } catch (err) {
        // Bytes this build does not accept do not stay on disk.
        rmSync(target, { force: true });
        throw err;
      }
      verified[file.name] = { bytes: expected, algo: 'sha256', digest: actual };
      doneBytes += expected;
      control.receivedBytes = doneBytes;
      emitProgress(doneBytes);
    }

    // Weights are only half of a voice component: the sidecar that reads them is
    // Python, and the artifact carries its source but nothing that can run it —
    // the ~2 GB of wheels is exactly what a host install must not contain
    // (spec/02 § Optional components). Build that runtime HERE, while the user
    // is already watching an install, and let a failure fail the install: a
    // component recorded installed on a runtime that cannot start would surface
    // as silence at the first voice call, far from the cause.
    if (spec.runtime !== undefined) {
      if (control.cancelled) throw new Error('install cancelled');
      if (this.opts.provisionRuntime === undefined) {
        throw new Error(
          `${spec.id} needs a ${spec.runtime.sidecar} runtime, and this host has no way to ` +
            'provision one.',
        );
      }
      await this.opts.provisionRuntime(spec, (note) => {
        if (control.cancelled) return;
        this.progress(
          spec.id,
          'downloading',
          control.receivedBytes,
          control.totalBytes,
          undefined,
          note,
        );
      });
      // The provisioner reporting success is not proof: the settled state reads
      // the runtime stamp, so an install that recorded `installed` without one
      // would read back as failed on the very next describe. Fail it here, at
      // the cause, instead.
      if (!sidecarRuntimeReady(this.runtimeDir(spec.id))) {
        throw new Error(
          `${spec.id}: the ${spec.runtime.sidecar} runtime build finished but ` +
            `${this.runtimeDir(spec.id)} is not a completed runtime`,
        );
      }
    }
    return verified;
  }
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}
