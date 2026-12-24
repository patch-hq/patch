import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  createAccountStore,
  createDeviceStore,
  forgetAccount,
} from '../src/stores/accountStore.js';

describe('account stores', () => {
  it('forgetAccount empties an account store and leaves a device store', () => {
    const account = createAccountStore<{ n: number }>(() => ({ n: 0 }));
    const device = createDeviceStore<{ n: number }>('a device fact', () => ({ n: 0 }));
    account.setState({ n: 5 });
    device.setState({ n: 5 });
    forgetAccount();
    expect(account.getState().n).toBe(0);
    expect(device.getState().n).toBe(5);
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('no store is made outside accountStore', () => {
  it.each([
    ['packages/client/src', join(__dirname, '../src')],
    ['apps/mobile/src and app', join(__dirname, '../../../apps/mobile')],
  ])('%s', (_name, root) => {
    const dirs = root.endsWith('mobile') ? [join(root, 'src'), join(root, 'app')] : [root];
    const raw = dirs
      .flatMap(sources)
      .filter((f) => !f.endsWith('stores/accountStore.ts'))
      .filter((f) =>
        /import\s*\{[^}]*\bcreate\b[^}]*\}\s*from\s*'zustand'/.test(readFileSync(f, 'utf8')),
      )
      .map((f) => relative(root, f));
    expect(raw).toEqual([]);
  });
});
