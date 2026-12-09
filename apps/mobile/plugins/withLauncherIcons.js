// Expo config plugin: the launcher icon rasters.
//
// The circular green icon (spec/15 § App icon) is rasterised by
// scripts/gen-launcher-icon.py into plugins/res/mipmap-* (the monochrome layer
// is a kept copy of an earlier Expo output). Expo writes its own, differently
// resampled, `.webp`-named files under the same names, and Android treats `ic_launcher.png`
// and `ic_launcher.webp` as one resource (__tests__/androidResources.test.ts),
// so this runs last (finalized), drops Expo's files and writes ours.

const fs = require('fs');
const path = require('path');
const { withFinalizedMod } = require('expo/config-plugins');

const TEMPLATES = path.join(__dirname, 'res');

module.exports = (config) =>
  withFinalizedMod(config, [
    'android',
    (cfg) => {
      const res = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/res');
      for (const dir of fs.readdirSync(TEMPLATES)) {
        for (const file of fs.readdirSync(path.join(TEMPLATES, dir))) {
          fs.rmSync(path.join(res, dir, file.replace(/\.png$/, '.webp')), { force: true });
          fs.copyFileSync(path.join(TEMPLATES, dir, file), path.join(res, dir, file));
        }
      }
      return cfg;
    },
  ]);
