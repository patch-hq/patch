// Expo config plugin: the device check key (spec/10 § Device check): PatchDeviceCheckModule and
// the androidx.biometric prompt it signs through.

const { withAppBuildGradle } = require('expo/config-plugins');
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

module.exports = (config) =>
  withBiometric(
    withNativeModule(config, 'PatchDeviceCheck', ['CheckMessage.kt'], ['CheckMessageTest.kt']),
  );
