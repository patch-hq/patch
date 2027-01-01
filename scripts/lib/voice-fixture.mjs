// What Patch Voice's release workflow hands over (`patch-voice-unsigned`), for tests of what signs,
// carries, promotes and mirrors it. The shape is what scripts/sign-voice-release.mjs holds a folder to:
// a bundle whose manifest names its files by this release's URLs, each in the folder.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const VOICE_REPO = 'patch-hq/patch-voice';

/** Writes the handed-over folder into `dir` (which is made) and returns it. */
export function handOver(
  dir,
  {
    version,
    tag = `dev-${version}`,
    repo = VOICE_REPO,
    runtime = 'voice-0.3.39',
    apk,
    sidecar,
    update,
    files,
  } = {},
) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `patch-voice-app-${version}.apk`), apk ?? `VOICE-APK-${version}`);
  // The bundle: a launch asset and one image, each a file of this release named by its content.
  const base = `https://github.com/${repo}/releases/download/${tag}/`;
  const made = (name, body, launch) => {
    const bytes = Buffer.from(body);
    const key = createHash('md5').update(bytes).digest('hex');
    const file = `mobile-update-${key}.${launch ? 'bundle' : 'png'}`;
    writeFileSync(join(dir, file), bytes);
    return {
      hash: createHash('sha256').update(bytes).digest('base64url'),
      key,
      url: `${base}${file}`,
    };
  };
  const manifest = {
    id: `bundle-${version}`,
    runtimeVersion: runtime,
    launchAsset: made('launch', `JS ${version}`, true),
    assets: [made('image', `PNG ${version}`, false)],
    ...files,
  };
  writeFileSync(
    join(dir, 'voice-latest.json'),
    JSON.stringify({
      version,
      file: `patch-voice-app-${version}.apk`,
      runtimeVersion: runtime,
      repo,
      tag,
      ...sidecar,
    }),
  );
  writeFileSync(
    join(dir, 'voice-mobile-update.json'),
    JSON.stringify({
      platform: 'android',
      runtimeVersion: runtime,
      version,
      gitSha: 'abc1234',
      builtAt: '2027-01-01T00:00:00Z',
      manifest: JSON.stringify(manifest),
      ...update,
    }),
  );
  return dir;
}
