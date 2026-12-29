// Expo config plugin: the device check key (spec/10 § Device check): PatchDeviceCheckModule and
// the androidx.biometric prompt it signs through.

const { withAppBuildGradle, withMainApplication } = require('expo/config-plugins');
const withNativeModule = require('./withNativeModule');

const BIOMETRIC = [
  '    // The prompt the device check key signs through (spec/10 § Device check).',
  '    implementation("androidx.biometric:biometric:1.1.0")',
].join('\n');

const withBiometric = (config) =>
  withAppBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    const anchor = 'implementation("com.facebook.react:react-android")';
    if (!src.includes(anchor)) {
      throw new Error('withDeviceCheck: could not add androidx.biometric (no react-android line)');
    }
    if (!src.includes('androidx.biometric:biometric')) {
      cfg.modResults.contents = src.replace(anchor, `${anchor}\n\n${BIOMETRIC}`);
    }
    return cfg;
  });

// Before React Native loads, so the activity is known whenever the prompt is asked for.
const withTracking = (config) =>
  withMainApplication(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes('ActiveActivity.install(')) return cfg;
    const out = src.replace(
      /override fun onCreate\(\) \{\n\s*super\.onCreate\(\)\n/,
      (m) => `${m}    ActiveActivity.install(this)\n`,
    );
    if (out === src) {
      throw new Error(
        'withDeviceCheck: could not track the activity in MainApplication.onCreate — the onCreate anchor changed.',
      );
    }
    cfg.modResults.contents = out;
    return cfg;
  });

module.exports = (config) =>
  withTracking(
    withBiometric(
      withNativeModule(
        config,
        'PatchDeviceCheck',
        ['CheckMessage.kt', 'ActiveActivity.kt'],
        ['CheckMessageTest.kt'],
      ),
    ),
  );
