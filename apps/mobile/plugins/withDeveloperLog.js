// Expo config plugin: the phone's developer log (spec/21). Writes PatchLog, its
// module and package, starts it from MainApplication.onCreate (before React Native
// loads, so native services log from their first line) and registers the package.

const fs = require('fs');
const path = require('path');
const { withDangerousMod, withMainApplication } = require('expo/config-plugins');
const registerPackage = require('./registerPackage');

const PKG_PATH = 'dev/patchhq/app';
const FILES = ['PatchLog.kt', 'PatchLogModule.kt', 'PatchLogPackage.kt'];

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

const withInit = (config) =>
  withMainApplication(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes('PatchLog.init(')) return cfg;
    const out = src.replace(
      /override fun onCreate\(\) \{\n\s*super\.onCreate\(\)\n/,
      (m) => `${m}    PatchLog.init(this)\n`,
    );
    if (out === src) {
      throw new Error(
        'withDeveloperLog: could not start the logger in MainApplication.onCreate — ' +
          'the onCreate anchor changed.',
      );
    }
    cfg.modResults.contents = out;
    return cfg;
  });

module.exports = (config) => registerPackage(withInit(withNativeFiles(config)), 'PatchLogPackage');
