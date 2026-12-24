// Expo config plugin: the APK's versionCode comes from the build.
//
// Android compares only this number, and refuses to install a lower one over a
// higher one, so it is what stops an older signed APK replacing a newer one.
// scripts/build-apk-local.mjs passes it from the version being built. A build
// without it (a development build) is 1, the lowest there is, so it cannot be
// installed over a published app.

const { withAppBuildGradle } = require('expo/config-plugins');

const FROM_BUILD = "versionCode((findProperty('PATCH_VERSION_CODE') ?: '1').toInteger())";

module.exports = (config) =>
  withAppBuildGradle(config, (cfg) => {
    const src = cfg.modResults.contents;
    if (src.includes(FROM_BUILD)) return cfg;
    const template = /versionCode \d+\n/;
    if (!template.test(src)) {
      throw new Error('withVersionCode: app/build.gradle versionCode anchor changed.');
    }
    cfg.modResults.contents = src.replace(template, `${FROM_BUILD}\n`);
    return cfg;
  });
