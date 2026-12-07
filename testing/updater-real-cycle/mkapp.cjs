// Builds a signed test copy of the desktop app under another bundle id, so the real
// updater can be exercised without touching an installed Patch.
// usage: node mkapp.cjs <version> <outdir> <workdir>   (after `pnpm --filter @patch/desktop build`)
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

const D = path.resolve(__dirname, '../../packages/desktop');
const [version, out, work] = process.argv.slice(2);
// js-yaml is electron-builder's own dependency; resolve it from there.
const builderDir = path.dirname(fs.realpathSync(require.resolve('electron-builder/package.json', { paths: [D] })));
const yaml = createRequire(builderDir + '/')('js-yaml');

const cfg = yaml.load(fs.readFileSync(D + '/electron-builder.yml', 'utf8'));
cfg.appId = 'dev.patchhq.updatertest';
cfg.productName = 'PatchUT';
for (const k of ['extraResources', 'afterSign', 'dmg']) delete cfg[k];
for (const k of ['extraResources', 'binaries']) delete cfg.mac[k];
cfg.mac.target = [{ target: 'zip', arch: ['arm64'] }];
cfg.directories.output = out;
cfg.mac.extendInfo = {
  ...cfg.mac.extendInfo,
  LSEnvironment: { PATCH_USER_DATA_DIR: `${work}/ud`, PATCH_SERVER_URL: 'http://127.0.0.1:18765' },
};
cfg.publish.url = 'http://127.0.0.1:18765/api/desktop/';
const builderConfig = D + '/.ut-builder.yml'; // untracked scratch file, removed below
fs.writeFileSync(builderConfig, yaml.dump(cfg));
const info = JSON.parse(fs.readFileSync(D + '/dist/build-info.json', 'utf8'));
fs.writeFileSync(D + '/dist/build-info.json', JSON.stringify({ ...info, version }));
try {
  execFileSync(
    D + '/node_modules/.bin/electron-builder',
    ['--mac', '--config', '.ut-builder.yml', `-c.extraMetadata.version=${version}`, '--publish', 'never'],
    { cwd: D, stdio: 'inherit', env: { ...process.env, CSC_NAME: process.env.UT_SIGN_IDENTITY } },
  );
} finally {
  fs.unlinkSync(builderConfig);
}
