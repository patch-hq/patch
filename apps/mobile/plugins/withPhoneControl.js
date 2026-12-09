// Expo config plugin: PatchMediaKey, the native half of the experimental phone
// control (src/lib/phoneControl.ts). Writes the module + package and registers
// the package (not autolinked), same pattern as withImagePaste.js.

const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

const PKG_PATH = 'dev/patchhq/app';
const FILES = ['PatchMediaKeyModule.kt', 'PatchMediaKeyPackage.kt'];

const withNativeFiles = (config) =>
  withDangerousMod(config, [
    'android',
    (cfg) => {
      const javaDir = path.join(cfg.modRequest.platformProjectRoot, 'app/src/main/java', PKG_PATH);
      fs.mkdirSync(javaDir, { recursive: true });
      for (const f of FILES) {
        fs.writeFileSync(path.join(javaDir, f), fs.readFileSync(path.join(__dirname, 'native', f)));
      }
      return cfg;
    },
  ]);

module.exports = (config) => registerPackage(withNativeFiles(config), 'PatchMediaKeyPackage');
