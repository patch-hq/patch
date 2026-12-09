// Expo config plugin: native crash capture. PatchCrashModule installs an
// uncaught-exception handler (from MainApplication.onCreate) that writes the
// stack to disk, and hands it to JS on the next launch (src/lib/crashReport.ts).
// Writes the module + package and registers the package (not autolinked).

const fs = require('fs');
const path = require('path');
const { withDangerousMod, withMainApplication } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

const PKG_PATH = 'dev/patchhq/app';
const FILES = ['PatchCrashModule.kt', 'PatchCrashPackage.kt'];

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

// The handler must be installed before React Native loads, so right after super.onCreate().
const withInstall = (config) =>
  withMainApplication(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes('PatchCrashModule.install(')) return cfg;
    const out = src.replace(
      /override fun onCreate\(\) \{\n\s*super\.onCreate\(\)\n/,
      (m) => `${m}    PatchCrashModule.install(this)\n`,
    );
    if (out === src) {
      throw new Error(
        'withCrashCapture: could not install the handler in MainApplication.onCreate — ' +
          'the onCreate anchor changed.',
      );
    }
    cfg.modResults.contents = out;
    return cfg;
  });

module.exports = (config) =>
  registerPackage(withInstall(withNativeFiles(config)), 'PatchCrashPackage');
