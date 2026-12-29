// Addresses (spec/08 § Addresses): their life with the jobs that use them, and
// the refusal of an unchecked shared one.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { JobStore } from '../src/jobs/store.js';
import { JobValidationError } from '../src/jobs/validate.js';

const ACTION = { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' };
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

    it('counts what listens on its groups too, whichever way they come together', () => {
      const store = open();
      const none = { type: 'none' } as const;
      const job = (name: string, trigger: object) =>
        store.create(body(name, { type: 'webhook', ...trigger }));
      let n = 0;
      const makeAddress = (check: object, groups: string[] = []) => {
        const id = `a_${++n}`;
        return store.createStandaloneAddress({ id, name: id, check, groups } as never).id;
      };
      const unchecked = makeAddress(none);
      const one = store.createGroup('one', [unchecked]).id;
      const first = job('first', { group: one });
      expect(() => job('second', { group: one })).toThrow(/no check/);
      expect(() => job('direct', { address: unchecked })).toThrow(/no check/);
      // A job already there can still be changed.
      expect(store.patch(first.id, { name: 'renamed' } as never).name).toBe('renamed');

      const checked = makeAddress(token);
      const two = store.createGroup('two', [checked]).id;
      job('b', { group: two });
      job('c', { group: two });
      expect(() => store.addToGroup(two, [makeAddress(none)])).toThrow(/no check/);
      expect(() => store.patchAddress(checked, { check: none })).toThrow(/no check/);
      expect(() => makeAddress(none, [two])).toThrow(/no check/);
      expect(store.getGroup(two)?.addresses).toEqual([checked]);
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
      ).not.toHaveProperty('secret');
      expect(open().getAddress(address)?.secret).toBe('new');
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
