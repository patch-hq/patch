// Copies `<name>Module.kt` and `<name>Package.kt` (and any `extra` files) from plugins/native
// into the Android project and registers the package, which is not autolinked.

const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

module.exports = (config, name, extra = []) =>
  registerPackage(
    withDangerousMod(config, [
      'android',
      (cfg) => {
        const root = cfg.modRequest.platformProjectRoot;
        const javaDir = path.join(root, 'app/src/main/java/dev/patchhq/app');
        fs.mkdirSync(javaDir, { recursive: true });
        for (const f of [`${name}Module.kt`, `${name}Package.kt`, ...extra]) {
          fs.copyFileSync(path.join(__dirname, 'native', f), path.join(javaDir, f));
        }
        return cfg;
      },
    ]),
    `${name}Package`,
  );
