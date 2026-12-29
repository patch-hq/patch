// How the desktop app tells its own server from another program on the port (spec/11 § Server on a Mac).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { localServerProof } from '@patch/auth';
import { build } from '../src/app.js';
import { readLocalAdminToken } from '../src/local-admin.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

it('proves to a challenge that it holds the local secret, which it never sends', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'patch-healthz-'));
  const app = await build({ logger: false, dataDir, hostLink: new InProcessHostLink() });
  onTestFinished(async () => {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const secret = readLocalAdminToken(dataDir);
  const ask = (query: string) => app.inject({ method: 'GET', url: `/api/healthz${query}` });

  const answer = await ask('?challenge=abc');
  expect(answer.json()).toMatchObject({ ok: true, proof: localServerProof(secret, 'abc') });
  expect(localServerProof(secret, 'abd')).not.toBe(localServerProof(secret, 'abc'));
  expect(answer.body).not.toContain(secret);
  expect((await ask('')).json()).not.toHaveProperty('proof');
});
