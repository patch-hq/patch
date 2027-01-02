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
  it('start empty when there is no file', () => {
    const { store, errors } = open();
    expect(store.broken).toBe(false);
    expect(store.list()).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('are kept across a restart, privately', () => {
    const { store, load, file } = open();
    store.setUp(row('a'));
    store.setUp(row('b'));
    const again = load();
    expect(again.list().map((r) => r.surfaceId)).toEqual(['a', 'b']);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('keep the first key of a device', () => {
    const { store } = open();
    expect(store.setUp(row('a'))).toBe(true);
    expect(store.setUp(row('a', { publicKey: 'new' }))).toBe(false);
    expect(store.get('a')).toMatchObject({ publicKey: 'k' });
  });

  it('are read as an earlier release wrote them', () => {
    const { store } = open(
      new Set(),
      JSON.stringify({ version: 1, setUp: true, devices: [row('a')] }),
    );
    expect(store.broken).toBe(false);
    expect(store.get('a')).toMatchObject({ publicKey: 'k' });
  });

  it('stop counting a device that was unlinked', () => {
    const { store, revoked, load } = open();
    store.setUp(row('a'));
    revoked.add('a');
    expect(store.list()).toEqual([]);
    expect(store.get('a')).toBeUndefined();
    store.setUp(row('c'));
    expect(
      load()
        .list()
        .map((r) => r.surfaceId),
    ).toEqual(['c']);
  });

  it('keep the counter of a passkey, and only a passkey’s', () => {
    const { store, load } = open();
    store.setUp(row('p', { kind: 'webauthn', credentialId: 'c', counter: 0, rpId: 'x' } as never));
    store.setUp(row('k'));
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
  ])('cannot be read as %s: broken, logged, and left as it was', (_what, text) => {
    const { store, errors, file } = open(new Set(), text);
    expect(store.broken).toBe(true);
    expect(errors).toHaveLength(1);
    expect(() => store.setUp(row('a'))).toThrow();
    expect(() => store.setCounter('a', 1)).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('are cleared by the reset, which also mends a broken file', () => {
    const { store, file, load } = open(new Set(), '{ nope');
    store.reset();
    expect(store.broken).toBe(false);
    expect(() => readFileSync(file)).toThrow();
    expect(store.setUp(row('a'))).toBe(true);
    expect(load().list()).toHaveLength(1);
  });
});
