// Addresses (spec/08 § Addresses): moving stored webhook jobs onto them, their
// life with the jobs that use them, and the refusal of an unchecked shared one.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { JobStore } from '../src/jobs/store.js';
import { JobValidationError } from '../src/jobs/validate.js';

const jid = (n: string): string => `j_01ARZ3NDEKTSV4RRFFQ69G${n}`;
const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' };
const TODOIST = {
  type: 'signature',
  header: 'x-todoist-hmac-sha256',
  hash: 'sha256',
  encoding: 'base64',
};
const GITHUB = {
  type: 'signature',
  header: 'x-hub-signature-256',
  hash: 'sha256',
  encoding: 'hex',
  prefix: 'sha256=',
};
const HMAC = { type: 'signature', header: 'x-patch-signature', hash: 'sha256', encoding: 'hex' };

describe('addresses', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-addresses-'));
    mkdirSync(join(dir, 'jobs'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const open = () =>
    new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }), watch: false });
  let n = 0;
  const writeStored = (id: string, name: string, trigger: object, extra: object = {}): void => {
    writeFileSync(
      join(dir, 'jobs', `${id}.json`),
      JSON.stringify({
        id,
        name,
        enabled: true,
        trigger,
        filter: null,
        action: ACTION,
        createdAt: 1000 + n++,
        updatedAt: 1000,
        ...extra,
      }),
    );
  };
  const readStored = (id: string) =>
    JSON.parse(readFileSync(join(dir, 'jobs', `${id}.json`), 'utf8')) as { trigger: unknown };

  /** A store shaped like a real account: several Todoist jobs (shared), GitHub, a none job, an hmac job. */
  function accountFixture(): void {
    for (let i = 1; i <= 3; i++) {
      writeStored(jid(`000${i}`), `Todoist ${i}`, {
        type: 'webhook',
        check: TODOIST,
        secret: 'client-secret',
        shared: true,
        preset: 'todoist',
      });
    }
    writeStored(jid('0004'), 'Issues', {
      type: 'webhook',
      check: GITHUB,
      secret: 'gh-1',
      preset: 'github',
    });
    writeStored(jid('0005'), 'Pushes', {
      type: 'webhook',
      check: GITHUB,
      secret: 'gh-2',
      preset: 'github',
    });
    writeStored(jid('0006'), 'Open hook', { type: 'webhook', check: { type: 'none' } });
    writeStored(jid('0007'), 'Custom', { type: 'webhook', check: HMAC, secret: 'hmac-secret' });
    writeStored(jid('0008'), 'Daily', { type: 'cron', expression: '0 9 * * *' });
  }

  describe('moving stored jobs onto addresses', () => {
    it('gives the shared Todoist jobs one address named after the sender, with their secret and check', () => {
      accountFixture();
      const store = open();
      const todoist = store.getAddress('todoist');
      expect(todoist).toMatchObject({
        id: 'todoist',
        name: 'Todoist',
        preset: 'todoist',
        secret: 'client-secret',
        check: TODOIST,
        jobCount: 3,
      });
      for (const i of [1, 2, 3]) {
        expect(store.get(jid(`000${i}`))?.trigger).toMatchObject({
          type: 'webhook',
          address: 'todoist',
        });
      }
    });

    it('gives every other webhook job its own address under its existing URL, with its settings', () => {
      accountFixture();
      const store = open();
      for (const [id, secret, check] of [
        [jid('0004'), 'gh-1', GITHUB],
        [jid('0005'), 'gh-2', GITHUB],
        [jid('0007'), 'hmac-secret', HMAC],
      ] as const) {
        expect(store.get(id)?.trigger).toMatchObject({ address: id });
        expect(store.getAddress(id)).toMatchObject({ secret, check, jobCount: 1 });
      }
      expect(store.getAddress(jid('0006'))).toMatchObject({ check: { type: 'none' }, jobCount: 1 });
      expect(store.getAddress(jid('0004'))?.name).toBe('Issues');
      expect(store.get(jid('0008'))?.trigger.type).toBe('cron');
      expect(store.listAddresses()).toHaveLength(5);
    });

    it('is idempotent: a second load changes no job and creates no address', () => {
      accountFixture();
      open();
      const before = readdirSync(join(dir, 'jobs')).map((f) =>
        readFileSync(join(dir, 'jobs', f), 'utf8'),
      );
      const addrs = readdirSync(join(dir, 'addresses')).sort();
      const again = open();
      expect(readdirSync(join(dir, 'addresses')).sort()).toEqual(addrs);
      expect(
        readdirSync(join(dir, 'jobs')).map((f) => readFileSync(join(dir, 'jobs', f), 'utf8')),
      ).toEqual(before);
      expect(again.getAddress('todoist')?.jobCount).toBe(3);
    });

    it('backs up the jobs as they were before rewriting them, and only once', () => {
      accountFixture();
      const original = readFileSync(join(dir, 'jobs', `${jid('0004')}.json`), 'utf8');
      open();
      const backup = join(dir, 'jobs.backup-before-addresses');
      expect(readFileSync(join(backup, `${jid('0004')}.json`), 'utf8')).toBe(original);
      expect(readdirSync(backup)).toHaveLength(8);
      open();
      expect(readFileSync(join(backup, `${jid('0004')}.json`), 'utf8')).toBe(original);
    });

    it('makes no backup when nothing needs moving', () => {
      writeStored(jid('0008'), 'Daily', { type: 'cron', expression: '0 9 * * *' });
      open();
      expect(existsSync(join(dir, 'jobs.backup-before-addresses'))).toBe(false);
    });

    it('moves an old scheme job and the old todoist scheme the same way', () => {
      writeStored(jid('0009'), 'Old', { type: 'webhook', scheme: 'todoist', secret: 'cs' });
      writeStored(jid('0010'), 'Old 2', { type: 'webhook', scheme: 'hmac-sha256', secret: 'k' });
      const store = open();
      expect(store.get(jid('0009'))?.trigger).toMatchObject({ address: 'todoist' });
      expect(store.getAddress('todoist')).toMatchObject({ secret: 'cs', check: TODOIST });
      expect(store.get(jid('0010'))?.trigger).toMatchObject({ address: jid('0010') });
    });

    it('gives a shared job whose settings differ its own address rather than the sender one', () => {
      writeStored(jid('0011'), 'A', {
        type: 'webhook',
        check: TODOIST,
        secret: 'one',
        shared: true,
        preset: 'todoist',
      });
      writeStored(jid('0012'), 'B', {
        type: 'webhook',
        check: TODOIST,
        secret: 'two',
        shared: true,
        preset: 'todoist',
      });
      const store = open();
      expect(store.get(jid('0011'))?.trigger).toMatchObject({ address: 'todoist' });
      expect(store.get(jid('0012'))?.trigger).toMatchObject({ address: jid('0012') });
      expect(store.getAddress(jid('0012'))?.secret).toBe('two');
    });

    it('survives an interrupted run: addresses made, jobs not yet rewritten', () => {
      accountFixture();
      open();
      // Put a job back as it was, as if its rewrite never landed.
      writeStored(jid('0001'), 'Todoist 1', {
        type: 'webhook',
        check: TODOIST,
        secret: 'client-secret',
        shared: true,
        preset: 'todoist',
      });
      const store = open();
      expect(store.get(jid('0001'))?.trigger).toMatchObject({ address: 'todoist' });
      expect(store.getAddress('todoist')?.jobCount).toBe(3);
      expect(readStored(jid('0001')).trigger).toMatchObject({ address: 'todoist' });
    });
  });

  describe('keeping an address with the jobs that use it', () => {
    const body = (name: string, trigger: object) => ({ name, trigger, action: ACTION }) as never;
    const token = { type: 'token', from: { in: 'header', name: 'x-k' } };

    it('a job that names an address joins it; a job sent settings makes its own', () => {
      const store = open();
      const first = store.create(
        body('first', { type: 'webhook', check: token, secret: 's', addressName: 'Mine' }),
      );
      const address = (first.trigger as { address: string }).address;
      expect(store.getAddress(address)).toMatchObject({ name: 'Mine', jobCount: 1 });
      const second = store.create(body('second', { type: 'webhook', address }));
      expect((second.trigger as { address: string }).address).toBe(address);
      expect(store.getAddress(address)?.jobCount).toBe(2);
      const third = store.create(body('third', { type: 'webhook', check: token, secret: 'x' }));
      expect((third.trigger as { address: string }).address).not.toBe(address);
      expect(store.getAddress((third.trigger as { address: string }).address)?.name).toBe('third');
    });

    it('deleting a job leaves its address while others use it, and removes it with the last job', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const address = (a.trigger as { address: string }).address;
      const b = store.create(body('b', { type: 'webhook', address }));
      store.delete(a.id);
      expect(store.getAddress(address)?.jobCount).toBe(1);
      expect(existsSync(join(dir, 'addresses', `${address}.json`))).toBe(true);
      store.delete(b.id);
      expect(store.getAddress(address)).toBeNull();
      expect(existsSync(join(dir, 'addresses', `${address}.json`))).toBe(false);
    });

    it('moving a job to another address removes the one it leaves if nobody else is on it', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const b = store.create(body('b', { type: 'webhook', check: token, secret: 't' }));
      const first = (a.trigger as { address: string }).address;
      const second = (b.trigger as { address: string }).address;
      store.patch(a.id, { trigger: { type: 'webhook', address: second } } as never);
      expect(store.getAddress(first)).toBeNull();
      expect(store.getAddress(second)?.jobCount).toBe(2);
    });

    it('refuses an unknown address', () => {
      const store = open();
      expect(() => store.create(body('x', { type: 'webhook', address: 'nope' }))).toThrow(
        JobValidationError,
      );
    });

    it('refuses a second job on an address with no check', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: { type: 'none' } }));
      const address = (a.trigger as { address: string }).address;
      expect(() => store.create(body('b', { type: 'webhook', address }))).toThrow(/no check/);
      expect(store.getAddress(address)?.jobCount).toBe(1);
    });

    it('refuses to take the check off an address that several jobs use', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const address = (a.trigger as { address: string }).address;
      store.create(body('b', { type: 'webhook', address }));
      expect(() => store.patchAddress(address, { check: { type: 'none' } })).toThrow(/no check/);
      expect(store.getAddress(address)?.check).toEqual(token);
    });

    it('an edit to an address applies to every job on it', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const address = (a.trigger as { address: string }).address;
      const b = store.create(body('b', { type: 'webhook', address }));
      store.patchAddress(address, { name: 'Renamed', secret: 'new' });
      for (const j of [a, b])
        expect(store.jobsOnAddress((j.trigger as { address: string }).address)).toHaveLength(2);
      expect(store.getAddress(address)).toMatchObject({
        name: 'Renamed',
        secret: 'new',
        jobCount: 2,
      });
      expect(
        JSON.parse(readFileSync(join(dir, 'addresses', `${address}.json`), 'utf8')),
      ).toMatchObject({
        secret: 'new',
      });
    });

    it('a named new address is always new: the job moves to it and leaves the one it had', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const old = (a.trigger as { address: string }).address;
      const moved = store.patch(a.id, {
        trigger: { type: 'webhook', check: token, secret: 'n', addressName: 'Fresh' },
      } as never);
      const fresh = (moved.trigger as { address: string }).address;
      expect(fresh).not.toBe(old);
      expect(store.getAddress(fresh)).toMatchObject({ name: 'Fresh', secret: 'n', jobCount: 1 });
      expect(store.getAddress(old)).toBeNull();
    });

    it('settings sent for a job alone on its address change that address; shared, they are refused', () => {
      const store = open();
      const a = store.create(body('a', { type: 'webhook', check: token, secret: 's' }));
      const address = (a.trigger as { address: string }).address;
      store.patch(a.id, { trigger: { type: 'webhook', check: token, secret: 'changed' } } as never);
      expect(store.getAddress(address)?.secret).toBe('changed');
      store.create(body('b', { type: 'webhook', address }));
      expect(() =>
        store.patch(a.id, { trigger: { type: 'webhook', check: token, secret: 'again' } } as never),
      ).toThrow(/used by 1 other job/);
    });
  });
});
