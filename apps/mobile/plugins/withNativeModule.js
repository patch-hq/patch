// A native module `<name>Module.kt` with its `<name>Package.kt`, and any `extra` files and `tests`.

const withNativePackage = require('./withNativePackage');

module.exports = (config, name, extra = [], tests = []) =>
  withNativePackage(config, `${name}Package`, [`${name}Module.kt`, ...extra], tests);
