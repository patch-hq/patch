// The phone app's half of handing a pairing code to Patch Voice (spec/07 § Voice-only app),
// and the half of it any app on Patch's code shares: the signature-level permission both
// apps declare (so it exists whichever is installed first), the module that sends and takes
// the code, and the package name Patch Voice is looked up by. Patch Voice's own receiving
// activity is declared by that app's repository.

const { withAndroidManifest } = require('expo/config-plugins');
const withNativeModule = require('./withNativeModule');

const VOICE_ID = 'dev.patchhq.voice';
// Granted only to apps signed with the key of the app that declares it.
const HANDOVER_PERMISSION = 'dev.patchhq.app.permission.PAIR_VOICE';

const named = (name, more) => ({ $: { 'android:name': name, ...more } });

module.exports = (config) =>
  withNativeModule(
    withAndroidManifest(config, (cfg) => {
      const { manifest } = cfg.modResults;
      manifest.permission = [
        named(HANDOVER_PERMISSION, { 'android:protectionLevel': 'signature' }),
      ];
      manifest['uses-permission'].push(named(HANDOVER_PERMISSION));
      // Unlisted, Patch Voice looks uninstalled to the phone app.
      manifest.queries.push({ package: [named(VOICE_ID)] });
      return cfg;
    }),
    'PatchVoiceHandover',
    [],
    ['VoiceHandoverTest.kt'],
  );
module.exports.HANDOVER_PERMISSION = HANDOVER_PERMISSION;
