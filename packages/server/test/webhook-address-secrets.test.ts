import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { AddressSecrets, ADDRESS_SECRETS_FILE } from '../src/jobs/webhook/address-secrets.js';
import { AddressStore } from '../src/jobs/webhook/addresses.js';
import { memoryKeyStore } from './helpers/key-store.js';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'patch-webhook-secrets-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const check = { type: 'hmac' } as never;
const open = (keys = () => memoryKeyStore(dir)) =>
  new AddressStore(dir, pino({ level: 'silent' }), () => 1, new AddressSecrets(dir, keys));
const onDisk = () => readFileSync(join(dir, 'addresses', 'a.json'), 'utf8');

/** An address as a release from before the locked file left it. */
function oldAddress(secret: string): void {
  const file = JSON.parse(onDisk()) as Record<string, unknown>;
  writeFileSync(join(dir, 'addresses', 'a.json'), JSON.stringify({ ...file, secret }));
}

describe('webhook secrets', () => {
  beforeEach(() => {
    open().create({ id: 'a', name: 'A', check: { type: 'none' } });
    rmSync(join(dir, ADDRESS_SECRETS_FILE), { force: true });
    oldAddress('first-secret');
  });

  it('locks the secret and keeps the plain copy an earlier release reads', () => {
    open();
    expect(open().get('a')?.secret).toBe('first-secret');
    expect(onDisk()).toContain('first-secret');
    expect(readFileSync(join(dir, ADDRESS_SECRETS_FILE), 'utf8')).not.toContain('first-secret');
  });

  it('takes a plain copy an older release changed', () => {
    open();
    oldAddress('rotated-by-old');
    expect(open().get('a')?.secret).toBe('rotated-by-old');
    expect(onDisk()).toContain('rotated-by-old');
  });

  it('writes a replaced secret to both, and forgets a deleted address', () => {
    const store = open();
    store.rotate('a', 'second-secret', 100);
    expect(onDisk()).toContain('second-secret');
    expect(open().get('a')?.previousSecret).toEqual({ secret: 'first-secret', until: 100 });
    open().delete('a');
    expect(open().list()).toEqual([]);
  });

  it('says why when the key is gone, and leaves the locked file alone', () => {
    open();
    const sealed = readFileSync(join(dir, ADDRESS_SECRETS_FILE), 'utf8');
    const gone = () => ({ get: () => undefined, set: () => undefined }) as never;
    const file = JSON.parse(onDisk()) as Record<string, unknown>;
    delete file['secret'];
    writeFileSync(join(dir, 'addresses', 'a.json'), JSON.stringify(file));
    const signed = open(gone);
    signed.patch('a', { check });
    expect(signed.secretProblem('a')).toMatch(/can't be read/);
    expect(() => signed.patch('a', { secret: 'x' })).toThrow(/can't be read/);
    expect(readFileSync(join(dir, ADDRESS_SECRETS_FILE), 'utf8')).toBe(sealed);
  });
});
