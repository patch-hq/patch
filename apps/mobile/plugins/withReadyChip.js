// Expo config plugin: the status-bar ready chip (spec/15 § Ready chip).
// PatchReadyChipModule posts one ongoing notification that asks to be a Live
// Update, so Android 16 shows its short text ("2 ready") as a chip by the
// clock. Writes the module + package and registers the package (not
// autolinked), same pattern as withCrashCapture.js. POST_PROMOTED_NOTIFICATIONS
// is already in app.config.ts's permissions for the call notification.

const fs = require('fs');
const path = require('path');
const { withDangerousMod, withMainApplication } = require('expo/config-plugins');

const PKG_PATH = 'dev/patchhq/app';
const FILES = ['PatchReadyChipModule.kt', 'PatchReadyChipPackage.kt'];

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

const withRegistration = (config) =>
  withMainApplication(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (!src.includes('PatchReadyChipPackage()')) {
      src = src.replace(
        /val packages = PackageList\(this\)\.packages\n/,
        'val packages = PackageList(this).packages\n' +
          '            // Status-bar ready chip (not autolinked) — see plugins/withReadyChip.js.\n' +
          '            packages.add(PatchReadyChipPackage())\n',
      );
      if (!src.includes('PatchReadyChipPackage()')) {
        throw new Error(
          'withReadyChip: could not register PatchReadyChipPackage in MainApplication.kt — ' +
            'the getPackages() anchor changed.',
        );
      }
    }
    cfg.modResults.contents = src;
    return cfg;
  });

module.exports = (config) => withRegistration(withNativeFiles(config));
