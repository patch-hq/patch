// Expo config plugin: sign release builds with the upload key.
//
// The upload key is the same one EAS uses (see ../credentials.json), so a local
// `assembleRelease` APK shares EAS's signature and installs over EAS builds in
// place. The keystore lives outside android/ (apps/mobile/credentials/, never
// committed); the passwords and alias are gradle properties, with no default.

const { withAppBuildGradle } = require('expo/config-plugins');

const RELEASE_SIGNING = `        release {
            // The real upload key (same one EAS uses, see ../../credentials.json),
            // so local \`assembleRelease\` APKs share EAS's signature and install
            // over each other + over EAS builds in place. The passwords and alias
            // are gradle properties (scripts/build-apk-local.mjs). Blank without them, so signing
            // fails; null would build the release unsigned.
            storeFile file('../../credentials/patch-upload.keystore')
            storePassword findProperty('PATCH_RELEASE_STORE_PASSWORD') ?: ''
            keyAlias findProperty('PATCH_RELEASE_KEY_ALIAS') ?: ''
            keyPassword findProperty('PATCH_RELEASE_KEY_PASSWORD') ?: ''
        }
`;

// The template's release buildType signs with the debug key, under its own comment.
const TEMPLATE_RELEASE_SIGNING =
  /( *)\/\/ Caution! In production, you need to generate your own keystore file\.\n *\/\/ see https:\/\/reactnative\.dev\/docs\/signed-apk-android\.\n *signingConfig signingConfigs\.debug\n/;

module.exports = (config) =>
  withAppBuildGradle(config, (cfg) => {
    let src = cfg.modResults.contents;
    if (src.includes('signingConfigs.release')) return cfg;
    const debugBlock = /(signingConfigs \{\n {8}debug \{[\s\S]*?\n {8}\}\n)/;
    if (!debugBlock.test(src) || !TEMPLATE_RELEASE_SIGNING.test(src)) {
      throw new Error('withReleaseSigning: app/build.gradle signing anchors changed.');
    }
    src = src.replace(debugBlock, `$1${RELEASE_SIGNING}`);
    src = src.replace(TEMPLATE_RELEASE_SIGNING, '$1signingConfig signingConfigs.release\n');
    cfg.modResults.contents = src;
    return cfg;
  });
