// Expo config plugin: PatchMediaKey, the native half of the experimental phone
// control (src/lib/phoneControl.ts). Writes the module + package and registers
// the package (not autolinked), same pattern as withImagePaste.js.

const withNativeModule = require('./withNativeModule');

module.exports = (config) => withNativeModule(config, 'PatchMediaKey');
