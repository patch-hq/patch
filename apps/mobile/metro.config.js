// Expo Metro config. The default resolver ignores the `exports` field, so
// workspace subpath imports like `@patch/wire/jobs` (a valid export in
// packages/wire/package.json) fail to bundle even though tsc/vitest/vite
// resolve them fine. Enable package-exports resolution so those subpaths work.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.resolver.unstable_enablePackageExports = true;

// @patch/client has its own install of these; a second copy of react or zustand
// would split every hook and store from the app's. Resolve them as the app does.
const appFile = path.join(__dirname, 'package.json');
const sharedWithApp = /^(react|zustand)(\/|$)/;
const clientDir = path.resolve(__dirname, '../../packages/client') + path.sep;
config.resolver.resolveRequest = (context, moduleName, platform) =>
  sharedWithApp.test(moduleName) && context.originModulePath.startsWith(clientDir)
    ? context.resolveRequest({ ...context, originModulePath: appFile }, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);

module.exports = config;
