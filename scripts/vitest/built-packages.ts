// The other packages of this repository are tested against as they are built. Vitest would load
// each of their modules through its own transformer, once for every test file, because they are
// not in node_modules. Node loads them itself, as it does in the app, and far faster.
export const builtPackages = [/\/packages\/[^/]+\/dist\//];
