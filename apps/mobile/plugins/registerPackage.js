// Shared by the plugins that ship a hand-rolled ReactPackage (not autolinked):
// adds `add(<Package>())` to the package list in MainApplication.kt.

const { withMainApplication } = require('expo/config-plugins');

const PACKAGE_LIST = 'PackageList(this).packages.apply {\n';

module.exports = (config, packageName) =>
  withMainApplication(config, (cfg) => {
    const src = cfg.modResults.contents;
    const call = `add(${packageName}())`;
    if (src.includes(call)) return cfg;
    if (!src.includes(PACKAGE_LIST)) {
      throw new Error(
        `registerPackage: could not register ${packageName} in MainApplication.kt — the ` +
          '`PackageList(this).packages.apply {` anchor changed.',
      );
    }
    cfg.modResults.contents = src.replace(PACKAGE_LIST, `${PACKAGE_LIST}          ${call}\n`);
    return cfg;
  });
