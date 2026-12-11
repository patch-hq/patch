// The Android project is committed (bare workflow) and the APK is built from it
// as committed (build-apk-local.mjs) — nothing runs `expo prebuild` in CI. So a
// change to app.config.ts or a plugin that is not followed by
// `pnpm native:prebuild` ships an APK without it: on 18 Oct the runtime stayed 0.1.3
// while app.config said 0.1.5, and the APK lacked PatchCrash, which the JS
// requires at startup. The committed tree must also BE what prebuild plus our
// plugins produce, with no hand edits, so that it can be regenerated (an Expo SDK
// upgrade is `expo prebuild --clean`). Fix a failure here with
// `cd apps/mobile && pnpm native:prebuild` and commit android/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { runtimeVersionOf } from './build-mobile-update.mjs';

const MOBILE = 'apps/mobile';
const JAVA = join(MOBILE, 'android/app/src/main/java/dev/patchhq/app');
const JAVA_TEST = join(MOBILE, 'android/app/src/test/java/dev/patchhq/app');

test('the committed Android project runs the runtimeVersion app.config.ts declares', () => {
  const config = readFileSync(join(MOBILE, 'app.config.ts'), 'utf8');
  const declared = /runtimeVersion:\s*'([^']+)'/.exec(config)?.[1];
  assert.ok(declared, 'no runtimeVersion in app.config.ts');
  const runtime = runtimeVersionOf(join(MOBILE, 'android'));
  assert.equal(runtime, declared, 'android/ is stale: run `pnpm native:prebuild` in apps/mobile');
});

test('every native source in plugins/native is in the committed Android project, unchanged', () => {
  for (const file of readdirSync(join(MOBILE, 'plugins/native'))) {
    const src = readFileSync(join(MOBILE, 'plugins/native', file), 'utf8');
    let copied;
    try {
      copied = readFileSync(join(JAVA, file), 'utf8');
    } catch {
      assert.fail(`${file} is not in android/: run \`pnpm native:prebuild\` in apps/mobile`);
    }
    assert.equal(
      copied,
      src,
      `${file} in android/ differs: run \`pnpm native:prebuild\` in apps/mobile`,
    );
  }
});

test('every JVM test in plugins/native-test is in the committed Android project, unchanged', () => {
  for (const file of readdirSync(join(MOBILE, 'plugins/native-test'))) {
    const src = readFileSync(join(MOBILE, 'plugins/native-test', file), 'utf8');
    let copied;
    try {
      copied = readFileSync(join(JAVA_TEST, file), 'utf8');
    } catch {
      assert.fail(`${file} is not in android/: run \`pnpm native:prebuild\` in apps/mobile`);
    }
    assert.equal(
      copied,
      src,
      `${file} in android/ differs: run \`pnpm native:prebuild\` in apps/mobile`,
    );
  }
});

// Build outputs and local files inside android/ (apps/mobile/.gitignore), not part of the source tree.
const BUILD_OUTPUT = /^(\.gradle|\.idea|build|app\/build|app\/\.cxx|local\.properties)(\/|$)/;

function filesUnder(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (BUILD_OUTPUT.test(rel)) continue;
      if (entry.isDirectory()) walk(full);
      else out.push(rel);
    }
  };
  walk(root);
  return out.sort();
}

test('a clean `expo prebuild` of apps/mobile reproduces the committed Android project exactly', () => {
  // Prebuild into a throwaway copy of the app (its config, assets, plugins and certs, with
  // the real node_modules linked in), so a local run never touches the working tree.
  const work = mkdtempSync(join(tmpdir(), 'patch-prebuild-'));
  try {
    const mobile = resolve(MOBILE);
    cpSync(mobile, work, {
      recursive: true,
      filter: (src) =>
        !/^(node_modules|android|\.expo|coverage|__tests__|src|app|maestro)$/.test(
          relative(mobile, src),
        ),
    });
    symlinkSync(join(mobile, 'node_modules'), join(work, 'node_modules'));
    const run = spawnSync(
      join(mobile, 'node_modules/.bin/expo'),
      ['prebuild', '--clean', '--platform', 'android', '--no-install'],
      { cwd: work, encoding: 'utf8', env: { ...process.env, CI: '1' } },
    );
    assert.equal(run.status, 0, `expo prebuild failed:\n${run.stdout}\n${run.stderr}`);

    const fresh = join(work, 'android');
    const committed = join(mobile, 'android');
    assert.ok(existsSync(fresh), 'prebuild produced no android/');
    const want = filesUnder(fresh);
    const have = filesUnder(committed);
    assert.deepEqual(
      have.filter((f) => !want.includes(f)),
      [],
      'committed android/ has files no plugin or template writes (a hand edit): move them into a plugin',
    );
    assert.deepEqual(
      want.filter((f) => !have.includes(f)),
      [],
      'prebuild writes files that are not committed: run `pnpm native:prebuild` in apps/mobile',
    );
    for (const file of want) {
      assert.ok(
        readFileSync(join(fresh, file)).equals(readFileSync(join(committed, file))),
        `android/${file} differs from a clean prebuild: if it was edited by hand, move the edit into a plugin; otherwise run \`pnpm native:prebuild\` in apps/mobile`,
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
