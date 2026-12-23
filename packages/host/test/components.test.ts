// Optional components (spec/02 § Optional components): every file must be the one this
// build pins, whatever the server it comes from says, and the verdict must survive a host
// restart.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { PINS } from '@patch/auth';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { HOST_KOKORO_VOICES } from '@patch/wire/direct-call';
import {
  ComponentManager,
  ComponentNotOfferedError,
  COMPONENT_SPECS,
  type ComponentSpec,
  type ComponentManagerOptions,
} from '../src/components.js';

const logger = pino({ level: 'silent' });

const KOKORO = COMPONENT_SPECS.find((s) => s.id === 'kokoro');
if (KOKORO === undefined) throw new Error('kokoro spec missing');

const CONFIG_URL = KOKORO.files[0]?.url as string;
const WEIGHTS_URL = KOKORO.files[1]?.url as string;
/** The voice pack — the one file whose NAME carries a subdirectory. */
const VOICE_URLS = KOKORO.files.filter((f) => f.name.startsWith('voices/')).map((f) => f.url);

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/**
 * An upstream that serves the given bytes, and vouches for them in the headers
 * huggingface.co uses: the host must take nothing from those.
 */
function makeUpstream(files: Record<string, Buffer>): { fetchImpl: typeof fetch; gets: string[] } {
  const gets: string[] = [];
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const body = files[url];
    if (body === undefined) return new Response(null, { status: 404 });
    gets.push(url);
    const range = new Headers(init?.headers ?? {}).get('range');
    const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? '0');
    return new Response(body.subarray(from), {
      status: range === null ? 200 : 206,
      headers: { 'x-linked-etag': `"${sha256(body)}"` },
    });
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, gets };
}

const CONFIG_BODY = Buffer.from('{"model":"kokoro"}\n');
const WEIGHTS_BODY = Buffer.from('W'.repeat(4096));
const VOICE_BODY = Buffer.from('V'.repeat(512));

function goodFiles(): Record<string, Buffer> {
  return {
    [CONFIG_URL]: CONFIG_BODY,
    [WEIGHTS_URL]: WEIGHTS_BODY,
    // Files whose names are `voices/<id>.pt`: the write stream will not
    // create that subdirectory, so the download must.
    ...Object.fromEntries(VOICE_URLS.map((url) => [url, VOICE_BODY])),
  };
}

/** The real catalogue, with its pins describing this test's small files. */
const SPECS: ComponentSpec[] = COMPONENT_SPECS.map((spec) => ({
  ...spec,
  files: spec.files.map((f) => {
    const body = goodFiles()[f.url];
    return body ? { ...f, bytes: body.length, sha256: sha256(body) } : f;
  }),
}));

let root: string;

/**
 * Stand in for a completed `provisionSidecarRuntime`: an interpreter plus the
 * stamp it writes last. The stamp is what `installed` is read from.
 */
function buildRuntime(componentId: string): void {
  const venv = join(root, componentId, 'venv');
  mkdirSync(join(venv, 'bin'), { recursive: true });
  writeFileSync(join(venv, 'bin', 'python'), '');
  writeFileSync(join(venv, '.patch-runtime-complete'), `${new Date().toISOString()}\n`);
}

function manager(
  fetchImpl: typeof fetch,
  // A voice component's weights are useless without its Python sidecar, so the
  // install builds that runtime too (spec/02 § Optional components). A unit test
  // must not spawn `uv`, so it stands in for that step — and can fail it.
  provisionRuntime: ComponentManagerOptions['provisionRuntime'] = async (spec) => {
    buildRuntime(spec.id);
  },
): {
  mgr: ComponentManager;
  events: WireEvent[];
  settled: () => Promise<void>;
} {
  const events: WireEvent[] = [];
  const mgr = new ComponentManager({
    root,
    hostId: 'host-test',
    version: '1.0.0',
    emit: (e) => events.push(e),
    logger,
    onSettled: () => {},
    fetchImpl,
    provisionRuntime,
    specs: SPECS,
  });
  const settled = async (): Promise<void> => {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const done = events.some(
        (e) =>
          e.type === 'host.component_progress' && (e.state === 'installed' || e.state === 'failed'),
      );
      if (done) return;
      if (Date.now() > deadline) throw new Error('component never settled');
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { mgr, events, settled };
}

const stateOf = (mgr: ComponentManager, id: string): { state: string; error?: string } => {
  const entry = mgr.describe().find((c) => c.id === id);
  if (entry === undefined) throw new Error(`no component ${id}`);
  return entry as { state: string; error?: string };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'patch-components-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('ComponentManager install', () => {
  it('lands installed when every file matches its pin', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, events, settled } = manager(fetchImpl);
    expect(stateOf(mgr, 'kokoro').state).toBe('not-installed');

    mgr.install('kokoro');
    await settled();

    const settledFrame = events.filter(
      (e) => e.type === 'host.component_progress' && e.state !== 'downloading',
    );
    expect(settledFrame).toHaveLength(1);
    expect(settledFrame[0]).toMatchObject({ componentId: 'kokoro', state: 'installed' });

    // Real bytes on disk, byte-identical to the upstream payload.
    expect(readFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'))).toEqual(WEIGHTS_BODY);
    expect(readFileSync(join(root, 'kokoro', 'config.json'))).toEqual(CONFIG_BODY);
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');

    // The verdict is persisted beside the payload with the digest that proved it.
    const record = JSON.parse(readFileSync(join(root, 'kokoro', 'install-state.json'), 'utf8'));
    expect(record.state).toBe('installed');
    expect(record.files['kokoro-v1_0.pth']).toMatchObject({
      algo: 'sha256',
      digest: sha256(WEIGHTS_BODY),
    });
  });

  it('streams progress frames with the real resolved total, not the advertised estimate', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, events, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    const totals = new Set(
      events.flatMap((e) => (e.type === 'host.component_progress' ? [e.totalBytes] : [])),
    );
    expect(totals).toEqual(
      new Set([CONFIG_BODY.length + WEIGHTS_BODY.length + VOICE_BODY.length * VOICE_URLS.length]),
    );
  });

  it('refuses bytes that are not the pinned ones, though the upstream vouches for them', async () => {
    const files = goodFiles();
    files[WEIGHTS_URL] = Buffer.from('T'.repeat(4096));
    const { fetchImpl } = makeUpstream(files);
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();

    const entry = stateOf(mgr, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/does not match the pin in this build/);
    expect(existsSync(join(root, 'kokoro', 'kokoro-v1_0.pth'))).toBe(false);
  });

  it('reports an install made before a file joined the catalogue as failed, naming the file', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
    const recordPath = join(root, 'kokoro', 'install-state.json');
    const record = JSON.parse(readFileSync(recordPath, 'utf8'));
    delete record.files['voices/bf_emma.pt'];
    writeFileSync(recordPath, JSON.stringify(record));
    const entry = stateOf(mgr, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/missing voices\/bf_emma\.pt — install it again/);
  });

  it('resumes a partial file and still verifies the whole payload', async () => {
    mkdirSync(join(root, 'kokoro'), { recursive: true });
    writeFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'), WEIGHTS_BODY.subarray(0, 1000));
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
    expect(readFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'))).toEqual(WEIGHTS_BODY);
  });

  it('re-downloads a full-size file whose digest does not match (size is not proof)', async () => {
    mkdirSync(join(root, 'kokoro'), { recursive: true });
    writeFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'), Buffer.from('X'.repeat(4096)));
    const { fetchImpl, gets } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(gets).toContain(WEIGHTS_URL);
    expect(readFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'))).toEqual(WEIGHTS_BODY);
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
  });

  it('skips the download of a full-size file whose digest already matches', async () => {
    mkdirSync(join(root, 'kokoro'), { recursive: true });
    writeFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'), WEIGHTS_BODY);
    const { fetchImpl, gets } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(gets).not.toContain(WEIGHTS_URL);
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
  });

  it('ignores a second install while one is already running', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    expect(stateOf(mgr, 'kokoro').state).toBe('downloading');
    mgr.install('kokoro');
    await settled();
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
  });

  it('refuses an id this host does not offer, naming it', () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr } = manager(fetchImpl);
    expect(() => mgr.install('nope')).toThrow(ComponentNotOfferedError);
    expect(() => mgr.install('nope')).toThrow(/nope/);
  });
});

describe('ComponentManager settled state survives a restart', () => {
  it('keeps a failed install failed after the manager is rebuilt', async () => {
    const files = goodFiles();
    files[WEIGHTS_URL] = Buffer.from('T'.repeat(4096));
    const { fetchImpl } = makeUpstream(files);
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(stateOf(mgr, 'kokoro').state).toBe('failed');
    // Restart: a brand new manager over the same root, no memory of the run.
    const { mgr: restarted } = manager(makeUpstream(goodFiles()).fetchImpl);
    const entry = stateOf(restarted, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/does not match the pin/);
  });

  it('keeps an installed component installed after the manager is rebuilt', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    const { mgr: restarted } = manager(fetchImpl);
    expect(stateOf(restarted, 'kokoro').state).toBe('installed');
  });

  it('never reports a payload with no install record as installed', () => {
    mkdirSync(join(root, 'kokoro'), { recursive: true });
    writeFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'), WEIGHTS_BODY);
    const { mgr } = manager(makeUpstream(goodFiles()).fetchImpl);
    const entry = stateOf(mgr, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/no verified install record/);
  });

  it('fails when the record says installed but the payload is gone', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    rmSync(join(root, 'kokoro', 'kokoro-v1_0.pth'));
    const entry = stateOf(mgr, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/missing from disk/);
  });

  // The 18 Sep 2026 outage: the venv was moved aside by hand, the next sidecar
  // spawn's `uv run` recreated it EMPTY, and Settings → Hosts kept saying Kokoro
  // was installed off a record written in August — while every voice call
  // failed with "No module named patch_kokoro_sidecar".
  it('reports a voice component whose venv was emptied as failed, not installed', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');

    const venv = join(root, 'kokoro', 'venv');
    rmSync(venv, { recursive: true, force: true });
    // What `uv run --no-sync` leaves where a venv was missing: an interpreter
    // and nothing installed into it.
    mkdirSync(join(venv, 'bin'), { recursive: true });
    writeFileSync(join(venv, 'bin', 'python'), '');

    const { mgr: restarted } = manager(fetchImpl);
    const entry = stateOf(restarted, 'kokoro');
    expect(entry.state).toBe('failed');
    expect(entry.error).toMatch(/Python runtime is missing or incomplete/);
    expect(entry.error).toContain(venv);
  });

  it('reports a voice component whose venv is gone entirely as failed', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    rmSync(join(root, 'kokoro', 'venv'), { recursive: true, force: true });
    expect(stateOf(mgr, 'kokoro')).toMatchObject({ state: 'failed' });
  });

  it('treats an unreadable install record as a failure, not as installed', () => {
    mkdirSync(join(root, 'kokoro'), { recursive: true });
    writeFileSync(join(root, 'kokoro', 'kokoro-v1_0.pth'), WEIGHTS_BODY);
    writeFileSync(join(root, 'kokoro', 'install-state.json'), '{not json');
    const { mgr } = manager(makeUpstream(goodFiles()).fetchImpl);
    expect(stateOf(mgr, 'kokoro')).toMatchObject({ state: 'failed' });
    expect(stateOf(mgr, 'kokoro').error).toMatch(/unreadable/);

    writeFileSync(join(root, 'kokoro', 'install-state.json'), '{"state":"whatever"}');
    expect(stateOf(mgr, 'kokoro').error).toMatch(/malformed/);
  });
});

describe('ComponentManager remove', () => {
  it('deletes the real bytes and the install record', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, events, settled } = manager(fetchImpl);
    mgr.install('kokoro');
    await settled();
    mgr.remove('kokoro');
    expect(existsSync(join(root, 'kokoro'))).toBe(false);
    expect(stateOf(mgr, 'kokoro').state).toBe('not-installed');
    expect(events.at(-1)).toMatchObject({ state: 'not-installed', componentId: 'kokoro' });
  });

  it('aborts an in-flight download and the aborted run records nothing', async () => {
    const { fetchImpl } = makeUpstream(goodFiles());
    const { mgr, events } = manager(fetchImpl);
    mgr.install('kokoro');
    mgr.remove('kokoro');
    expect(stateOf(mgr, 'kokoro').state).toBe('not-installed');
    // Let the aborted run reject and settle: it must not resurrect the
    // component as `failed`, nor emit a settled frame for bytes that are gone.
    await new Promise((r) => setTimeout(r, 200));
    expect(stateOf(mgr, 'kokoro').state).toBe('not-installed');
    expect(existsSync(join(root, 'kokoro'))).toBe(false);
    expect(events.at(-1)).toMatchObject({ state: 'not-installed' });
  });
});

describe('the catalogue', () => {
  it('pins every file it downloads to the digest in pins.json', () => {
    const pins = [...Object.values(PINS.kokoro), ...Object.values(PINS.whisper), PINS.speaker];
    for (const file of COMPONENT_SPECS.flatMap((s) => s.files)) {
      expect(pins).toContainEqual({ url: file.url, bytes: file.bytes, sha256: file.sha256 });
      expect(file.url).toMatch(/\/resolve\/[0-9a-f]{40}\//);
    }
  });
});

// spec/02 § Optional components. A voice component is weights PLUS the Python
// sidecar that reads them, and the artifact carries the sidecar's source and
// none of its ~2 GB of wheels — deliberately, so a host install stays small.
// Pressing Install is therefore the moment that runtime gets built, and until
// it did, an artifact-installed host downloaded 340 MB of Kokoro weights and
// still could not say a word.
describe('a voice component builds its runtime as part of installing', () => {
  it('provisions the sidecar runtime once the weights verify', async () => {
    const seen: string[] = [];
    const { mgr, settled } = manager(
      makeUpstream(goodFiles()).fetchImpl,
      async (spec, onProgress) => {
        seen.push(spec.id);
        onProgress('building the Python runtime');
        buildRuntime(spec.id);
      },
    );
    mgr.install('kokoro');
    await settled();
    expect(seen).toEqual(['kokoro']);
    expect(stateOf(mgr, 'kokoro').state).toBe('installed');
  });

  it('tells the surface what the slow part is doing', async () => {
    // The bytes are all in by then, so a byte count alone renders as a bar
    // stuck at 100% for several minutes.
    const { mgr, events, settled } = manager(
      makeUpstream(goodFiles()).fetchImpl,
      async (spec, onProgress) => {
        onProgress('building the Python runtime (this is the slow part)');
        buildRuntime(spec.id);
      },
    );
    mgr.install('kokoro');
    await settled();
    expect(
      events.some(
        (e) => e.type === 'host.component_progress' && e.note?.includes('Python runtime') === true,
      ),
    ).toBe(true);
  });

  it('fails the install when the runtime cannot be built', async () => {
    // A component recorded installed on a runtime that cannot start would
    // surface as silence at the first voice call, far from the cause.
    const { mgr, settled } = manager(makeUpstream(goodFiles()).fetchImpl, async () => {
      throw new Error('uv sync failed: no solution found for torch==2.9');
    });
    mgr.install('kokoro');
    await settled();
    const state = stateOf(mgr, 'kokoro');
    expect(state.state).toBe('failed');
    expect(state.error).toMatch(/no solution found for torch/);
  });

  it('fails the install when the provisioner returns without a completed runtime', async () => {
    // "No error" from the build step is not proof there is anything to run.
    const { mgr, settled } = manager(makeUpstream(goodFiles()).fetchImpl, async () => {});
    mgr.install('kokoro');
    await settled();
    const state = stateOf(mgr, 'kokoro');
    expect(state.state).toBe('failed');
    expect(state.error).toMatch(/not a completed runtime/);
  });

  it('refuses a component whose runtime this host cannot provision', async () => {
    const events: WireEvent[] = [];
    const mgr = new ComponentManager({
      root,
      hostId: 'host-test',
      version: '1.0.0',
      emit: (e) => events.push(e),
      logger,
      onSettled: () => {},
      fetchImpl: makeUpstream(goodFiles()).fetchImpl,
      specs: SPECS,
      // No provisioner wired at all.
    });
    mgr.install('kokoro');
    for (let i = 0; i < 200 && stateOf(mgr, 'kokoro').state !== 'failed'; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(stateOf(mgr, 'kokoro').error).toMatch(/no way to provision/);
  });
});

// The catalogue has to describe a component that WORKS. Installing Kokoro
// fetched its weights and its config and stopped there — and the sidecar died
// on first start with "KOKORO_MODEL_PATH missing voices/ directory", because a
// Kokoro model without a voice pack cannot synthesise anything. Found by
// installing it on the real host; pinned here so the catalogue can't lose it.
describe('the Kokoro component describes everything the sidecar opens', () => {
  const kokoro = COMPONENT_SPECS.find((s) => s.id === 'kokoro');
  if (kokoro === undefined) throw new Error('kokoro spec missing');

  it('carries the default voice, in voices/', () => {
    // `patch_kokoro_sidecar` defaults to `af_heart` and refuses to start
    // without it (NO SILENT FALLBACK, sidecar.py).
    const names = kokoro.files.map((f) => f.name);
    expect(names).toContain('voices/af_heart.pt');
  });

  it('installs every voice the surfaces offer, so a voice a person can pick is one the host can speak', () => {
    const names = kokoro.files.map((f) => f.name);
    for (const voice of HOST_KOKORO_VOICES) expect(names).toContain(`voices/${voice}.pt`);
  });

  it('fetches each voice from the model repo', () => {
    for (const file of kokoro.files.filter((f) => f.name.startsWith('voices/'))) {
      expect(file.url).toContain('hexgrad/Kokoro-82M');
      expect(file.url.endsWith(file.name)).toBe(true);
    }
  });

  it('counts the voices in the advertised size', () => {
    const total = kokoro.files.reduce((a, f) => a + f.bytes, 0);
    expect(kokoro.bytes).toBeGreaterThanOrEqual(total);
  });
});

it('creates the subdirectory a file’s name asks for', async () => {
  // `voices/af_heart.pt` — the write stream will not make `voices/`, so the
  // download must, or the whole install dies on the last file.
  const { fetchImpl } = makeUpstream(goodFiles());
  const { mgr, settled } = manager(fetchImpl);
  mgr.install('kokoro');
  await settled();
  expect(stateOf(mgr, 'kokoro').state).toBe('installed');
  expect(readFileSync(join(root, 'kokoro', 'voices', 'af_heart.pt'))).toEqual(VOICE_BODY);
});
