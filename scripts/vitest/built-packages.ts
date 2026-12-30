// The protocol library, as it is built. Vitest would load each of its modules through its own
// transformer, once for every test file, because it is not in node_modules. Node loads it itself,
// as it does in the app, and far faster.
//
// Only for packages whose tests replace nothing the library itself imports: a `vi.mock` does not
// reach a module that Node loads.
export const builtProtocol = [/\/packages\/wire\/dist\//];
