// Expo config plugin: PatchMediaKey, the native half of the experimental phone
// control (src/lib/phoneControl.ts). Writes the module + package and registers
// the package (not autolinked), same pattern as withImagePaste.js.

const fs = require('fs');
const path = require('path');
const { withDangerousMod, withMainApplication } = require('expo/config-plugins');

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

const withPackageRegistration = (config) =>
  withMainApplication(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (!src.includes('PatchMediaKeyPackage()')) {
      src = src.replace(
        /val packages = PackageList\(this\)\.packages\n/,
        'val packages = PackageList(this).packages\n' +
          '            // Media key presses for phone control (not autolinked) — see\n' +
          '            // plugins/withPhoneControl.js.\n' +
          '            packages.add(PatchMediaKeyPackage())\n',
      );
      if (!src.includes('PatchMediaKeyPackage()')) {
        throw new Error(
          'withPhoneControl: could not register PatchMediaKeyPackage in MainApplication.kt — ' +
            'the getPackages() anchor changed.',
        );
      }
      cfg.modResults.contents = src;
    }
    return cfg;
  });

module.exports = (config) => withPackageRegistration(withNativeFiles(config));
