import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckDevices, type DeviceRow } from '../../src/check/devices.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const row = (surfaceId: string, over: Partial<DeviceRow> = {}): DeviceRow =>
  ({ surfaceId, label: surfaceId, addedAt: 1, kind: 'p256', publicKey: 'k', ...over }) as DeviceRow;

function open(revoked = new Set<string>(), existing?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'patch-check-store-'));
  dirs.push(dir);
  const file = join(dir, 'check-devices.json');
  if (existing !== undefined) writeFileSync(file, existing);
  const errors: unknown[] = [];
  const log = { error: (...a: unknown[]) => void errors.push(a), info() {} };
  const load = () => new CheckDevices(file, (id) => revoked.has(id), log);
  return { file, errors, load, store: load(), revoked };
}

describe('the records of devices that can check', () => {
  it('start empty, and not set up, when there is no file', () => {
    const { store, errors } = open();
    expect(store.setUp).toBe(false);
    expect(store.broken).toBe(false);
    expect(store.list()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('let one device be first, once', () => {
    const { store } = open();
    expect(store.first(row('a'))).toBe(true);
    expect(store.first(row('b'))).toBe(false);
    expect(store.list().map((r) => r.surfaceId)).toEqual(['a']);
  });

  it('are kept across a restart, privately', () => {
    const { store, load, file } = open();
    store.first(row('a'));
    store.add(row('b'));
    const again = load();
    expect(again.setUp).toBe(true);
    expect(again.list().map((r) => r.surfaceId)).toEqual(['a', 'b']);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('replace a device that is added again', () => {
    const { store } = open();
    store.first(row('a'));
    store.add(row('a', { publicKey: 'new' }));
    expect(store.list()).toHaveLength(1);
    expect(store.get('a')).toMatchObject({ publicKey: 'new' });
  });

  it('stop counting a device that was unlinked, and do not reopen setup for it', () => {
    const { store, revoked, load } = open();
    store.first(row('a'));
    revoked.add('a');
    expect(store.list()).toEqual([]);
    expect(store.get('a')).toBeUndefined();
    expect(store.first(row('b'))).toBe(false);
    store.add(row('c'));
    expect(
      load()
        .list()
        .map((r) => r.surfaceId),
    ).toEqual(['c']);
    expect(load().setUp).toBe(true);
  });

  it('keep the counter of a passkey, and only a passkey’s', () => {
    const { store, load } = open();
    store.first(row('p', { kind: 'webauthn', credentialId: 'c', counter: 0, rpId: 'x' } as never));
    store.add(row('k'));
    store.setCounter('p', 7);
    store.setCounter('k', 9);
    expect(load().get('p')).toMatchObject({ counter: 7 });
    expect(load().get('k')).not.toHaveProperty('counter');
  });

  it.each([
    ['not json', '{ nope'],
    ['an empty file', ''],
    ['the wrong shape', JSON.stringify({ version: 1, setUp: true, devices: [{ surfaceId: 'a' }] })],
    ['another version', JSON.stringify({ version: 2, setUp: true, devices: [] })],
    ['a stray key', JSON.stringify({ version: 1, setUp: true, devices: [], extra: 1 })],
  ])('cannot be read as %s: broken, logged, and left as it was', (_what, text) => {
    const { store, errors, file } = open(new Set(), text);
    expect(store.broken).toBe(true);
    expect(errors).toHaveLength(1);
    expect(store.first(row('a'))).toBe(false);
    expect(() => store.add(row('a'))).toThrow();
    expect(() => store.setCounter('a', 1)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('are cleared by the reset, which also mends a broken file', () => {
    const { store, file, load } = open(new Set(), '{ nope');
    store.reset();
    expect(store.broken).toBe(false);
    expect(store.setUp).toBe(false);
    expect(() => readFileSync(file)).toThrow();
    expect(store.first(row('a'))).toBe(true);
    expect(load().list()).toHaveLength(1);
  });
});
