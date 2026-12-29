import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { webhookPreset } from '@patch/wire/jobs';
import { buildAll } from '../src/app.js';
import type { JobStore } from '../src/jobs/store.js';
import { AddressSecrets, ADDRESS_SECRETS_FILE } from '../src/jobs/webhook/address-secrets.js';
import { AddressStore } from '../src/jobs/webhook/addresses.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';
import { memoryKeyStore } from './helpers/key-store.js';

let dir: string;
let logged: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-webhook-secrets-'));
  logged = '';
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const logger = pino({ level: 'error' }, { write: (line: string) => void (logged += line) });
const open = (keys = () => memoryKeyStore(dir)) =>
  new AddressStore(dir, logger, () => 1, new AddressSecrets(dir, keys));
const forgetful = () => ({ get: () => undefined, set: () => undefined }) as never;
const pathOf = (id: string) => join(dir, 'addresses', `${id}.json`);
const onDisk = (id = 'a') => readFileSync(pathOf(id), 'utf8');
const locked = () => readFileSync(join(dir, ADDRESS_SECRETS_FILE), 'utf8');

/** Puts secrets in an address's file, as the releases that kept them there in plain did. */
function plainCopy(id: string, secrets: object): void {
  const file = JSON.parse(onDisk(id)) as Record<string, unknown>;
  writeFileSync(pathOf(id), JSON.stringify({ ...file, ...secrets }));
}

describe('webhook secrets', () => {
  beforeEach(() => {
    open().create({ id: 'a', name: 'A', check: { type: 'none' } });
    rmSync(join(dir, ADDRESS_SECRETS_FILE), { force: true });
    plainCopy('a', { secret: 'first-secret' });
  });

  it('locks a secret found in plain and takes it out of the address file', () => {
    expect(open().get('a')?.secret).toBe('first-secret');
    expect(onDisk()).not.toContain('first-secret');
    expect(locked()).not.toContain('first-secret');
    expect(open().get('a')?.secret).toBe('first-secret');
    expect(logged).toBe('');
  });

  it('takes a plain copy an older release changed', () => {
    open();
    plainCopy('a', { secret: 'rotated-by-old' });
    open();
    expect(onDisk()).not.toContain('rotated-by-old');
    expect(open().get('a')?.secret).toBe('rotated-by-old');
  });

  it('writes a replaced secret to the locked file only, and forgets a deleted address', () => {
    open().rotate('a', 'second-secret', 100);
    expect(onDisk()).not.toMatch(/first-secret|second-secret/);
    expect(open().get('a')).toMatchObject({
      secret: 'second-secret',
      previousSecret: { secret: 'first-secret', until: 100 },
    });
    open().delete('a');
    expect(open().list()).toEqual([]);
  });

  it('says why when the key is gone, and leaves the locked file alone', () => {
    open();
    const sealed = locked();
    const signed = open(forgetful);
    signed.patch('a', { check: { type: 'hmac' } as never });
    expect(signed.secretProblem('a')).toMatch(/can't be read/);
    expect(() => signed.patch('a', { secret: 'x' })).toThrow(/can't be read/);
    expect(locked()).toBe(sealed);
  });

  it('leaves a plain copy where it is, and says so, when the locked secrets cannot be read', () => {
    open();
    plainCopy('a', { secret: 'first-secret' });
    writeFileSync(join(dir, ADDRESS_SECRETS_FILE), 'damaged');
    const before = onDisk();
    expect(open().get('a')?.secret).toBe('first-secret');
    expect(onDisk()).toBe(before);
    expect(locked()).toBe('damaged');
    expect(logged).toContain("can't be read");
    expect(logged).toContain('stays in plain');
    expect(logged).not.toContain('first-secret');
  });

  it('leaves a plain copy where it is when the key store does not keep the new key', () => {
    const before = onDisk();
    expect(open(forgetful).get('a')?.secret).toBe('first-secret');
    expect(onDisk()).toBe(before);
    expect(logged).toContain('did not keep');
  });

  it('loses nothing when it stops after locking a secret and before rewriting the file', () => {
    // A folder where the temporary file goes makes the rewrite fail, as a stop there would.
    mkdirSync(`${pathOf('a')}.tmp`);
    const before = onDisk();
    open();
    expect(onDisk()).toBe(before);
    expect(logged).toContain('stays in plain');
    rmSync(`${pathOf('a')}.tmp`, { recursive: true });
    open();
    expect(onDisk()).not.toContain('first-secret');
    expect(open().get('a')?.secret).toBe('first-secret');
  });
});

it('after a start no address file holds a secret, and every webhook still takes a signed request', async () => {
  const start = () =>
    buildAll({ logger: false, registry: Registry.load(dir), hostLink: new InProcessHostLink() });
  const check = webhookPreset('github')!.check;
  const old = await start();
  const jobs = old.jobs as JobStore;
  const later = Date.now() + 3_600_000;
  for (const id of ['one', 'two'])
    jobs.createStandaloneAddress({ id, name: id, check, secret: `${id}-first` });
  jobs.rotateSecret('two', 'two-second', later);
  await old.app.close();
  // As the release before this one left them: locked, and in plain beside it.
  plainCopy('one', { secret: 'one-first' });
  plainCopy('two', { secret: 'two-second', previousSecret: { secret: 'two-first', until: later } });
  const taken = { one: ['one-first'], two: ['two-second', 'two-first'] };

  const { app } = await start();
  try {
    for (const [id, secrets] of Object.entries(taken)) {
      expect(onDisk(id)).not.toMatch(/-first|-second/);
      const send = async (secret: string) => {
        const payload = `{"a":"${secret}"}`;
        const signature = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
        const headers = { 'content-type': 'application/json', 'x-hub-signature-256': signature };
        const url = `/api/webhooks/${id}`;
        return (await app.inject({ method: 'POST', url, headers, payload })).statusCode;
      };
      for (const secret of secrets) expect(await send(secret)).toBe(200);
      expect(await send('wrong')).toBe(401);
    }
  } finally {
    await app.close();
  }
});
