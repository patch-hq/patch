// Copies native sources from plugins/native (and any JVM `tests` from plugins/native-test) into
// the Android project, and registers `packageName`, which is not autolinked.

const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

module.exports = (config, packageName, extra = [], tests = []) =>
  registerPackage(
    withDangerousMod(config, [
      'android',
      (cfg) => {
        const root = cfg.modRequest.platformProjectRoot;
        const copy = (f, from, set) => {
          const dir = path.join(root, `app/src/${set}/java/dev/patchhq/app`);
          fs.mkdirSync(dir, { recursive: true });
          fs.copyFileSync(path.join(__dirname, from, f), path.join(dir, f));
        };
        for (const f of [`${packageName}.kt`, ...extra]) copy(f, 'native', 'main');
        for (const f of tests) copy(f, 'native-test', 'test');
        return cfg;
      },
    ]),
    packageName,
  );
