// Expo config plugin: the phone's developer log (spec/21). Writes PatchLog, its
// module and package, starts it from MainApplication.onCreate (before React Native
// loads, so native services log from their first line) and registers the package.

const { withMainApplication } = require('expo/config-plugins');
const withNativeModule = require('./withNativeModule');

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

module.exports = (config) => withInit(withNativeModule(config, 'PatchLog', ['PatchLog.kt']));
