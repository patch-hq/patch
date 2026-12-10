// A phone paired to a server points expo-updates at it with a runtime URL
// override (apps/mobile/src/lib/updateSource.ts). expo-updates 58 then drops the
// embedded update, and the update it keeps in its database for the build-time
// URL is filtered out for the new one, so until the first over-the-air update
// has been launched there is nothing to launch: the app runs the bundled JS
// with no launched update, and "Restart to update" failed with "Cannot relaunch
// without a launched update" although a downloaded update was waiting.
//
// The relaunch itself never needed the old launch: it builds a new launcher
// from the database and starts the best update there, failing with its own
// reason when there is none. The patch removes the guard in front of it. It is
// native, so this pins that it is registered and still removes the guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const PATCH = 'patches/expo-updates@58.0.23.patch';

test('the workspace applies the expo-updates patch', () => {
  assert.match(read('pnpm-workspace.yaml'), /expo-updates@58\.0\.23:\s*patches\/expo-updates@58\.0\.23\.patch/);
  assert.match(read('pnpm-lock.yaml'), /patchedDependencies:\s*\n\s*expo-updates@58\.0\.23:/);
});

test('reloading no longer requires a launched update', () => {
  const patch = read(PATCH);
  assert.match(patch, /EnabledUpdatesController\.kt/);
  assert.match(patch, /-\s*val canRelaunch = launchedUpdate != null/);
  assert.match(patch, /-\s*continuation\.resumeWithException\(object : CodedException\("ERR_UPDATES_RELOAD", "Cannot relaunch without a launched update\."/);
});
