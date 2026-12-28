// In-memory MMKV stand-in for unit tests. Real MMKV persists to disk keyed
// by `id`, surviving a JS reload — so two `createMMKV({id: 'x'})` calls (e.g.
// across a test's `vi.resetModules()`, which gives credential.ts/config.ts a
// fresh module instance and hence a fresh MMKV construction) must share the
// same underlying storage. A plain per-instance Map would NOT do that (each
// `createMMKV()` would start empty), so the backing maps live in a
// `globalThis`-keyed registry — untouched by resetModules(), which only
// clears the module cache, not global object state.
import { __clearSecureStore, setItem } from './expo-secure-store';

type Value = string | number | boolean;
interface Options {
  id?: string;
  encryptionKey?: string;
  encryptionType?: string;
}
type StoreFile = { values: Map<string, Value>; encrypted: boolean };
const disk = globalThis as unknown as { __mmkvRegistry?: Map<string, StoreFile> };
const firstLoad = disk.__mmkvRegistry === undefined;
const registry = (disk.__mmkvRegistry ??= new Map());

class MMKVStub {
  private file: StoreFile;
  private map: Map<string, Value>;
  constructor(opts?: Options) {
    const id = opts?.id ?? 'default';
    const file = registry.get(id) ?? {
      values: new Map<string, Value>(),
      encrypted: opts?.encryptionKey !== undefined,
    };
    registry.set(id, file);
    this.file = file;
    this.map = file.values;
  }
  encrypt(_key: string, _type?: string): void {
    this.file.encrypted = true;
  }
  importAllFrom(other: MMKVStub): number {
    if (this.file.encrypted)
      throw new Error('MMKV 2.4.1 aborts after an import into an encrypted store');
    for (const [k, v] of other.map) this.map.set(k, v);
    return other.map.size;
  }
  set(key: string, v: Value): void {
    this.map.set(key, v);
  }
  getString(key: string): string | undefined {
    const v = this.map.get(key);
    return typeof v === 'string' ? v : undefined;
  }
  getNumber(key: string): number | undefined {
    const v = this.map.get(key);
    return typeof v === 'number' ? v : undefined;
  }
  getBoolean(key: string): boolean | undefined {
    const v = this.map.get(key);
    return typeof v === 'boolean' ? v : undefined;
  }
  remove(key: string): boolean {
    return this.map.delete(key);
  }
  clearAll(): void {
    this.map.clear();
  }
  contains(key: string): boolean {
    return this.map.has(key);
  }
  getAllKeys(): string[] {
    return [...this.map.keys()];
  }
}

export type MMKV = MMKVStub;
export function createMMKV(opts?: Options): MMKV {
  return new MMKVStub(opts);
}
export function existsMMKV(id: string): boolean {
  return registry.has(id);
}
export function deleteMMKV(id: string): boolean {
  return registry.delete(id);
}

/** Test helper: every value readable from the phone's disk without a key. */
export function __plainTextOnDisk(): Value[] {
  return [...registry.values()].flatMap((f) => (f.encrypted ? [] : [...f.values.values()]));
}

/** Test helper: a phone Patch was never installed on — no stores and no key. */
export function __factoryReset(): void {
  registry.clear();
  __clearSecureStore();
}

/** Test helper: wipe every MMKV-backed store (all ids). Call in afterEach/
 * beforeEach if a test suite needs a clean slate across resetModules().
 *
 * NOTE: composer drafts (`composerDraftStore.ts` in `@patch/client`) additionally keep an
 * in-memory mirror of MMKV for reactive live-sync (spec/14 § Composer) — a
 * suite that mounts `<Composer>` for the same chatId more than once must ALSO
 * reset `useComposerDraftStore` (see its own `_reset()`), or the mirror keeps
 * showing what a previous test typed even after this clears the disk-backed
 * maps. Not done here: importing the store from this generic stub would wire
 * a real circular load-order dependency (composerDraft -> credential ->
 * 'react-native-mmkv' -> this file) into every test, for a reset only
 * Composer-mounting suites need.
 */
export function __clearAllMmkv(): void {
  for (const f of registry.values()) f.values.clear();
  seedRoute();
}

/**
 * The paired server is part of the fixture: nothing in the app can build a URL
 * without one (config.ts), and clearing the store is meant to forget the
 * conversation, not who it is with. Tests of the no-route case delete it.
 */
export const TEST_SERVER_URL = 'https://patch.test';
export function seedRoute(): void {
  setItem('patch.storeKey.v1', 'test-key');
  createMMKV({ id: 'patch.mobile.encrypted', encryptionKey: 'test-key' }).set(
    'patch.route.v1',
    JSON.stringify({ kind: 'direct', url: TEST_SERVER_URL }),
  );
}
// Not on a re-import: a relaunch finds the disk as it was left.
if (firstLoad) seedRoute();
