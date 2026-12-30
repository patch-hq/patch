// Vitest globalSetup for suites that boot the server from source. Every boot starts its database threads, and
// in source mode each thread compiles its TypeScript again. This compiles the server's source once, when the
// run starts, and `packages/server/src/db/ts-worker-boot.mjs` loads the threads from the result.
//
// Bundled, with the protocol library and zod inside: a thread then reads a few files instead of a few hundred.
// What the files share is split out, so that everything in one thread uses the same copy of it.
//
// The folder is new for each run, so a thread never runs code older than the checkout. It sits inside the
// package so the compiled files resolve the package's own dependencies.
import { globSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import type { GlobalSetupContext } from 'vitest/node';

const SERVER = join(dirname(fileURLToPath(import.meta.url)), '../../packages/server');
const ENV = 'PATCH_TEST_COMPILED_SERVER';

export async function setup({ config }: GlobalSetupContext): Promise<(() => void) | undefined> {
  // A watch run outlives edits to the source, so its threads keep compiling what they load.
  if (config.watch) return undefined;
  const cache = join(SERVER, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const outdir = mkdtempSync(join(cache, 'test-server-'));
  await build({
    entryPoints: globSync('src/**/*.ts', { cwd: SERVER }).map((f) => join(SERVER, f)),
    outbase: join(SERVER, 'src'),
    outdir,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'error',
    bundle: true,
    splitting: true,
    plugins: [
      {
        name: 'packages-stay-outside',
        setup: ({ onResolve }) =>
          onResolve({ filter: /^[^./]/ }, ({ kind, path }) =>
            kind === 'entry-point' || path === 'zod' || path.startsWith('@patch/wire')
              ? undefined
              : { path, external: true },
          ),
      },
    ],
  });
  process.env[ENV] = pathToFileURL(`${outdir}/`).href;
  return () => {
    delete process.env[ENV];
    rmSync(outdir, { recursive: true, force: true });
  };
}
