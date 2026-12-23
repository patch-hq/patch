// The routes that take tens of megabytes answer someone who is not signed in
// before reading any of it.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { PAD_BODY_LIMIT } from '../src/pads/routes.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

describe('a large body from someone not signed in', () => {
  let dir: string;
  let built: Awaited<ReturnType<typeof buildAll>>;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-body-before-auth-'));
    built = await buildAll({
      logger: false,
      registry: Registry.load(dir),
      hostLink: new InProcessHostLink(),
    });
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (url: string, payload: string) =>
    built.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload,
    });

  // Neither parses: a 401 rather than a 400 says the body was never read.
  it.each(['/api/pads', '/api/pads/any/screens', '/api/captures'])(
    '%s answers 401 without reading it',
    async (url) => {
      expect((await post(url, '{'.repeat(1024 * 1024))).statusCode).toBe(401);
    },
  );

  it('is not measured against the pad limit either', async () => {
    expect((await post('/api/pads', ' '.repeat(PAD_BODY_LIMIT + 1))).statusCode).toBe(401);
  });
});
