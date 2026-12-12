// A page opened before a deploy keeps asking for the chunks of the release it
// booted from (spec/11 § SPA cache headers). The install keeps the last releases
// on disk, so hashed assets are answered from any of them.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '../src/app.js';
import { retainedWebRoots } from '../src/areas/web.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

let home: string;
let data: string;

function release(name: string, assets: Record<string, string>): string {
  const web = join(home, 'versions', name, 'web');
  mkdirSync(join(web, 'assets'), { recursive: true });
  writeFileSync(join(web, 'index.html'), `<!doctype html><html><body>${name}</body></html>`);
  for (const [file, body] of Object.entries(assets)) writeFileSync(join(web, 'assets', file), body);
  return web;
}

async function serve(webDistDir: string) {
  return build({
    logger: false,
    registry: Registry.load(data),
    hostLink: new InProcessHostLink(),
    webDistDir,
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'patch-retained-'));
  data = mkdtempSync(join(tmpdir(), 'patch-retained-data-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(data, { recursive: true, force: true });
});

describe('older releases still answer for their hashed assets', () => {
  it('serves a chunk only an older kept release has', async () => {
    release('1.1.3544', { 'SettingsRoute-D-9SlCtb.js': 'old settings' });
    const current = release('1.1.3552', { 'SettingsRoute-NEW.js': 'new settings' });
    const app = await serve(current);
    try {
      const old = await app.inject({ method: 'GET', url: '/app/assets/SettingsRoute-D-9SlCtb.js' });
      expect(old.statusCode).toBe(200);
      expect(old.body).toBe('old settings');
      expect(old.headers['cache-control']).toContain('immutable');
      const now = await app.inject({ method: 'GET', url: '/app/assets/SettingsRoute-NEW.js' });
      expect(now.body).toBe('new settings');
    } finally {
      await app.close();
    }
  });

  it('the current release wins when both hold a name', async () => {
    release('1.1.3544', { 'same.js': 'old' });
    const current = release('1.1.3552', { 'same.js': 'current' });
    const app = await serve(current);
    try {
      const res = await app.inject({ method: 'GET', url: '/app/assets/same.js' });
      expect(res.body).toBe('current');
    } finally {
      await app.close();
    }
  });

  it('an asset no kept release has is still a plain 404, never the shell', async () => {
    release('1.1.3544', {});
    const current = release('1.1.3552', {});
    const app = await serve(current);
    try {
      const res = await app.inject({ method: 'GET', url: '/app/assets/nowhere-abc.js' });
      expect(res.statusCode).toBe(404);
      expect(res.headers['content-type']).toContain('text/plain');
    } finally {
      await app.close();
    }
  });

  it('refuses a path that climbs out of an older release', async () => {
    release('1.1.3544', {});
    writeFileSync(join(home, 'versions', 'secret.txt'), 'nope');
    const current = release('1.1.3552', {});
    const app = await serve(current);
    try {
      const res = await app.inject({ method: 'GET', url: '/app/assets/..%2f..%2f..%2fsecret.txt' });
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toContain('nope');
    } finally {
      await app.close();
    }
  });

  it('retainedWebRoots is empty for a web folder outside an install layout', () => {
    const lone = mkdtempSync(join(tmpdir(), 'patch-lone-'));
    try {
      mkdirSync(join(lone, 'web', 'assets'), { recursive: true });
      expect(retainedWebRoots(join(lone, 'web'))).toEqual([]);
    } finally {
      rmSync(lone, { recursive: true, force: true });
    }
  });
});
