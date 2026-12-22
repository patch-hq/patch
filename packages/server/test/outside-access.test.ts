import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { readableByHost } from '../src/host-protocol-19.js';
import { needsRestrictingHost, withGrant } from '../src/jobs/outside-access.js';
import { JobStore } from '../src/jobs/store.js';

const fire: WireEvent = {
  type: 'chat.input',
  chatId: 'c1',
  message: 'm',
  localId: 'l1',
  source: { kind: 'job', jobId: 'j1', mark: 'abc' },
};

describe('what a host is told', () => {
  it('grants only marked fires, and takes a grant back', () => {
    expect(needsRestrictingHost(fire)).toBe(true);
    const granted = withGrant(fire, true);
    expect(granted).toHaveProperty('source.access', 'full');
    expect(needsRestrictingHost(granted)).toBe(false);
    expect(withGrant(granted, false)).toEqual(fire);
  });

  it('keeps the new field from a host that would refuse it', () => {
    expect(readableByHost(withGrant(fire, true), 20)).toEqual(fire);
    expect(readableByHost(withGrant(fire, true), 21)).toHaveProperty('source.access', 'full');
  });
});

describe('the stored grant', () => {
  let dir: string;
  let store: JobStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-outside-access-'));
    store = new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }) });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const hook = () =>
    store.create({
      name: 'hook',
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });

  it('is given once, to what existed at the upgrade', () => {
    const before = hook();
    store.grantAtUpgrade(dir);
    const after = hook();
    store.grantAtUpgrade(dir);
    expect(store.get(before.id)?.outsideAccess).toBe('upgrade');
    expect(store.get(after.id)?.outsideAccess).toBeUndefined();
  });

  it('survives a person and is dropped by anyone else changing what runs', () => {
    const { id } = hook();
    store.setOutsideAccess(id, 'granted');
    const action = { type: 'spawn' as const, hostId: 'd1', folder: '/x', prompt: 'other' };
    expect(store.patch(id, { name: 'renamed' }).outsideAccess).toBe('granted');
    expect(store.patch(id, { action }, { person: true }).outsideAccess).toBe('granted');
    expect(store.patch(id, { filter: 'true' }).outsideAccess).toBeUndefined();
  });
});
